#!/usr/bin/env python3
"""
Apply Glass Flow's standalone Android + Fire TV Stick overlay onto a generated
Tauri v2 Android project (`src-tauri/gen/android`).

Idempotent: safe to run multiple times.
"""

import argparse
import re
import shutil
import xml.etree.ElementTree as ET
from pathlib import Path

ANDROID_NS = "http://schemas.android.com/apk/res/android"
ET.register_namespace("android", ANDROID_NS)


def a(name: str) -> str:
    return f"{{{ANDROID_NS}}}{name}"


def detect_target_sdk(gradle_path: Path) -> int | None:
    text = gradle_path.read_text(encoding="utf-8")
    m = re.search(r"targetSdk(?:\.set)?\s*[=(]?\s*(\d+)", text)
    return int(m.group(1)) if m else None


def patch_manifest(manifest_path: Path, include_local_network: bool = True) -> None:
    tree = ET.parse(manifest_path)
    root = tree.getroot()

    existing_perms = {
        el.get(a("name")) for el in root.findall("uses-permission")
    }
    perms = [
        "android.permission.INTERNET",
        "android.permission.WAKE_LOCK",
        "android.permission.ACCESS_WIFI_STATE",
        "android.permission.ACCESS_NETWORK_STATE",
        "android.permission.CHANGE_WIFI_MULTICAST_STATE",
        "android.permission.FOREGROUND_SERVICE",
        "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
        "android.permission.POST_NOTIFICATIONS",
        "android.permission.NEARBY_WIFI_DEVICES",
    ]
    if include_local_network:
        perms.append("android.permission.ACCESS_LOCAL_NETWORK")

    for perm in perms:
        if perm not in existing_perms:
            el = ET.Element("uses-permission")
            el.set(a("name"), perm)
            if perm == "android.permission.NEARBY_WIFI_DEVICES":
                el.set(a("usesPermissionFlags"), "neverForLocation")
            root.insert(0, el)

    existing_features = {
        el.get(a("name")): el for el in root.findall("uses-feature")
    }
    for feat in ("android.software.leanback", "android.hardware.touchscreen"):
        if feat in existing_features:
            existing_features[feat].set(a("required"), "false")
        else:
            el = ET.Element("uses-feature")
            el.set(a("name"), feat)
            el.set(a("required"), "false")
            root.insert(0, el)

    app_el = root.find("application")
    if app_el is None:
        raise RuntimeError("No <application> element in AndroidManifest.xml")

    app_el.set(a("usesCleartextTraffic"), "true")
    app_el.set(a("banner"), "@drawable/tv_banner")

    # Add LEANBACK_LAUNCHER category to main activity so app appears on Fire TV & Android TV home screens
    for act in app_el.findall("activity"):
        for intent in act.findall("intent-filter"):
            has_main = any(
                act_el.get(a("name")) == "android.intent.action.MAIN"
                for act_el in intent.findall("action")
            )
            if has_main:
                cats = {c.get(a("name")) for c in intent.findall("category")}
                if "android.intent.category.LEANBACK_LAUNCHER" not in cats:
                    cat = ET.SubElement(intent, "category")
                    cat.set(a("name"), "android.intent.category.LEANBACK_LAUNCHER")

    # Register MediaPlaybackService for native Android Lock Screen & Quick Settings Now Playing
    existing_services = {
        el.get(a("name")) for el in app_el.findall("service")
    }
    if ".MediaPlaybackService" not in existing_services:
        svc = ET.SubElement(app_el, "service")
        svc.set(a("name"), ".MediaPlaybackService")
        svc.set(a("exported"), "false")
        svc.set(a("foregroundServiceType"), "mediaPlayback")

    tree.write(manifest_path, encoding="utf-8", xml_declaration=True)


def patch_settings_or_root_gradle(android_dir: Path) -> None:
    jitpack_line = '        maven { url = uri("https://jitpack.io") }'
    for rel in ("settings.gradle.kts", "build.gradle.kts"):
        p = android_dir / rel
        if not p.exists():
            continue
        text = p.read_text(encoding="utf-8")
        if "jitpack.io" in text:
            continue
        if "mavenCentral()" in text:
            text = text.replace("mavenCentral()", f"mavenCentral()\n{jitpack_line}")
            p.write_text(text, encoding="utf-8")


def patch_app_build_gradle(gradle_path: Path) -> None:
    text = gradle_path.read_text(encoding="utf-8")

    # Ensure coreLibraryDesugaringEnabled for NewPipeExtractor on Android 7-10 / Fire OS 7
    if "isCoreLibraryDesugaringEnabled" not in text:
        if "compileOptions {" in text:
            text = text.replace(
                "compileOptions {",
                "compileOptions {\n        isCoreLibraryDesugaringEnabled = true",
                1,
            )
        else:
            text = text.replace(
                "android {",
                "android {\n    compileOptions {\n        isCoreLibraryDesugaringEnabled = true\n        sourceCompatibility = JavaVersion.VERSION_17\n        targetCompatibility = JavaVersion.VERSION_17\n    }",
                1,
            )

    # Ensure universal arm64-v8a + armeabi-v7a ABI filters for both 64-bit and 32-bit Fire TV Sticks & Android phones
    if "armeabi-v7a" not in text and "defaultConfig {" in text:
        text = text.replace(
            "defaultConfig {",
            'defaultConfig {\n        ndk {\n            abiFilters += listOf("arm64-v8a", "armeabi-v7a")\n        }',
            1,
        )

    # Add NewPipeExtractor, OkHttp, AndroidX MediaSession, and desugar_jdk_libs_nio dependencies
    deps_to_add = [
        '    implementation("com.github.TeamNewPipe:NewPipeExtractor:v0.26.5")',
        '    implementation("com.squareup.okhttp3:okhttp:4.12.0")',
        '    implementation("androidx.media:media:1.7.0")',
        '    implementation("androidx.core:core-ktx:1.13.1")',
        '    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs_nio:2.1.4")',
    ]
    missing = [
        d for d in deps_to_add
        if d.strip() not in text and not ("androidx.core:core-ktx" in d and "androidx.core:core-ktx" in text)
    ]
    if missing:
        m = re.search(r"dependencies\s*\{", text)
        if m:
            idx = m.end()
            text = text[:idx] + "\n" + "\n".join(missing) + "\n" + text[idx:]
        else:
            text += "\ndependencies {\n" + "\n".join(missing) + "\n}\n"

    gradle_path.write_text(text, encoding="utf-8")


def patch_proguard_rules(proguard_path: Path) -> None:
    rules = (
        "\n# Keep Glass Flow Android classes & Mozilla Rhino / NewPipeExtractor for YouTube decryption\n"
        "-keep class com.jayant.glassflow.** { *; }\n"
        "-keep class org.mozilla.javascript.** { *; }\n"
        "-keep class org.mozilla.classfile.ClassFileWriter\n"
        "-keep class org.schabi.newpipe.** { *; }\n"
        "-dontwarn org.mozilla.javascript.**\n"
        "-dontwarn java.beans.**\n"
        "-dontwarn javax.script.**\n"
        "-dontwarn jdk.dynalink.**\n"
    )
    existing = proguard_path.read_text(encoding="utf-8") if proguard_path.exists() else ""
    if "com.jayant.glassflow" not in existing:
        proguard_path.write_text(existing + rules, encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description="Apply Glass Flow Android/Fire TV overlay")
    parser.add_argument(
        "--android-dir",
        default="src-tauri/gen/android",
        help="Path to Tauri generated Android directory",
    )
    args = parser.parse_args()

    repo_root = Path(__file__).resolve().parent.parent
    android_dir = Path(args.android_dir)
    if not android_dir.is_absolute():
        android_dir = repo_root / android_dir

    manifest = android_dir / "app/src/main/AndroidManifest.xml"
    app_gradle = android_dir / "app/build.gradle.kts"
    if not manifest.exists() or not app_gradle.exists():
        raise FileNotFoundError(
            f"Expected Tauri Android project at {android_dir}. Run `npx tauri android init` first."
        )

    target_sdk = detect_target_sdk(app_gradle)
    # Tauri v2 Android templates target SDK 37+, where ACCESS_LOCAL_NETWORK is required for LAN sockets.
    include_local_network = target_sdk is None or target_sdk >= 37
    patch_manifest(manifest, include_local_network=include_local_network)
    patch_settings_or_root_gradle(android_dir)
    patch_app_build_gradle(app_gradle)
    patch_proguard_rules(android_dir / "app/proguard-rules.pro")

    # Copy Kotlin NewPipeBridge, MediaPlaybackService & MainActivity into package com.jayant.glassflow
    pkg_dir = android_dir / "app/src/main/java/com/jayant/glassflow"
    pkg_dir.mkdir(parents=True, exist_ok=True)
    for fname in ("NewPipeBridge.kt", "MediaPlaybackService.kt", "MainActivity.kt"):
        shutil.copy2(repo_root / "platforms/android" / fname, pkg_dir / fname)

    # Copy Fire TV / Android TV 320x180 banner
    drawable_dir = android_dir / "app/src/main/res/drawable"
    drawable_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(repo_root / "src-tauri/icons/tv_banner.png", drawable_dir / "tv_banner.png")

    print(f"Applied Glass Flow Android + Fire TV overlay to {android_dir}")


if __name__ == "__main__":
    main()
