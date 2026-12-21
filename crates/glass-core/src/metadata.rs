use regex::Regex;
use std::sync::LazyLock;

static TOPIC_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*[-–—]\s*Topic$").unwrap());
static OFFICIAL_END_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*Official\s*$").unwrap());
static TRAILING_PIPE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s*(?:\||//)\s*.*$").unwrap());
static HASHTAG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s*#\S+").unwrap());
static MULTI_SPACE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s{2,}").unwrap());
static SPLIT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+(?:-|–|—)\s+").unwrap());
static NON_ALNUM_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^a-z0-9]").unwrap());

static PARTIAL_BRACKET_NOISE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\s*[\(\[]([^)\]]*\b(?:official|music\s*video|lyric|lyrics|audio|visuali[sz]er|remaster|4k|hd|hq|explicit|full\s*video|full\s*song|video\s*song|m/?v|color\s*coded|prod\.|animated\s*video|performance)[^)\]]*)[\)\]]",
    )
    .unwrap()
});

static TRAILING_NOISE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\s+(?:official\s+(?:music\s+)?video|official\s+audio|official\s+lyric\s+video|lyric\s+video)\s*$",
    )
    .unwrap()
});

static LIVE_BRACKET_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s*[\(\[][^)\]]*\blive\b[^)\]]*[\)\]]").unwrap());
static FEAT_BRACKET_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring|with)\s+[^)\]]+[\)\]]").unwrap()
});
static FEAT_TRAILING_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\s+(?:feat\.?|ft\.?|featuring)\s+.+$").unwrap());

fn normalize_compare(text: &str) -> String {
    NON_ALNUM_RE.replace_all(&text.to_lowercase(), "").into_owned()
}

pub fn clean_channel_name(channel: &str) -> String {
    if channel.trim().is_empty() {
        return String::new();
    }
    let s = TOPIC_RE.replace(channel.trim(), "");
    let mut cleaned = OFFICIAL_END_RE.replace(&s, "").trim().to_string();

    if cleaned.to_lowercase().ends_with("vevo") && cleaned.len() > 4 {
        let base = cleaned[..cleaned.len() - 4].trim();
        if !base.contains(' ') && base.chars().skip(1).any(|c| c.is_uppercase()) {
            let mut spaced = String::with_capacity(base.len() + 4);
            for (i, ch) in base.chars().enumerate() {
                if i > 0 && ch.is_uppercase() {
                    spaced.push(' ');
                }
                spaced.push(ch);
            }
            cleaned = spaced;
        } else {
            cleaned = base.to_string();
        }
    }

    MULTI_SPACE_RE.replace_all(&cleaned, " ").trim().to_string()
}

pub fn strip_title_noise(text: &str) -> String {
    if text.trim().is_empty() {
        return String::new();
    }
    let s = TRAILING_PIPE_RE.replace(text.trim(), "");
    let mut current = HASHTAG_RE.replace_all(&s, "").into_owned();

    loop {
        let next = PARTIAL_BRACKET_NOISE_RE.replace_all(&current, "").into_owned();
        if next == current {
            break;
        }
        current = next;
    }

    let current = TRAILING_NOISE_RE.replace(&current, "").into_owned();
    MULTI_SPACE_RE
        .replace_all(&current, " ")
        .trim_matches(|c: char| c.is_whitespace() || c == '-' || c == '–' || c == '—')
        .to_string()
}

/// Returns (clean_title, clean_artist) from a YouTube title and channel name.
pub fn clean_track_metadata(raw_title: &str, channel: &str) -> (String, String) {
    let cleaned_channel = clean_channel_name(channel);
    let cleaned = strip_title_noise(raw_title);

    if cleaned.is_empty() {
        let t = if raw_title.trim().is_empty() {
            "Unknown Title".to_string()
        } else {
            raw_title.trim().to_string()
        };
        let a = if cleaned_channel.is_empty() {
            "Unknown Artist".to_string()
        } else {
            cleaned_channel
        };
        return (t, a);
    }

    let parts: Vec<&str> = SPLIT_RE.splitn(&cleaned, 2).collect();
    if parts.len() == 2 {
        let left = parts[0].trim();
        let right = parts[1].trim();
        if !left.is_empty() && !right.is_empty() {
            let norm_ch = normalize_compare(&cleaned_channel);
            let norm_l = normalize_compare(left);
            let norm_r = normalize_compare(right);
            if !norm_ch.is_empty()
                && !norm_r.is_empty()
                && (norm_r.contains(&norm_ch) || norm_ch.contains(&norm_r))
                && !(norm_l.contains(&norm_ch) || norm_ch.contains(&norm_l))
            {
                return (left.to_string(), right.to_string());
            }
            return (right.to_string(), left.to_string());
        }
    }

    let artist = if cleaned_channel.is_empty() {
        "Unknown Artist".to_string()
    } else {
        cleaned_channel
    };
    (cleaned, artist)
}

/// Aggressively cleans title and artist for LRCLIB matching.
pub fn clean_for_lyrics(title: &str, artist: &str) -> (String, String) {
    let t = strip_title_noise(title);
    let t = LIVE_BRACKET_RE.replace_all(&t, "");
    let t = FEAT_BRACKET_RE.replace_all(&t, "");
    let t = FEAT_TRAILING_RE.replace_all(&t, "");
    let t = t.trim().trim_matches('"').trim_matches('\'').trim();
    let t = MULTI_SPACE_RE.replace_all(t, " ").trim().to_string();

    let a = clean_channel_name(artist);
    let a = FEAT_BRACKET_RE.replace_all(&a, "");
    let a = FEAT_TRAILING_RE.replace_all(&a, "").into_owned();
    let a = if a.matches(',').count() >= 2 {
        a.split(',').next().unwrap_or(&a).trim().to_string()
    } else {
        a
    };
    let a = MULTI_SPACE_RE.replace_all(&a, " ").trim().to_string();
    (t, a)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_youtube_titles() {
        assert_eq!(
            clean_track_metadata("The Weeknd - Blinding Lights (Official Video)", "TheWeekndVEVO"),
            ("Blinding Lights".into(), "The Weeknd".into())
        );
        assert_eq!(
            clean_track_metadata("Rihanna - Diamonds [4K Remaster] (Lyrics)", "Rihanna"),
            ("Diamonds".into(), "Rihanna".into())
        );
        assert_eq!(
            clean_track_metadata("Blinding Lights", "The Weeknd - Topic"),
            ("Blinding Lights".into(), "The Weeknd".into())
        );
        assert_eq!(
            clean_for_lyrics("Get Lucky (Official Audio) ft. Pharrell Williams", "Daft Punk"),
            ("Get Lucky".into(), "Daft Punk".into())
        );
        assert_eq!(
            clean_for_lyrics("Blinding Lights (Live at SoFi)", "The Weeknd - Topic"),
            ("Blinding Lights".into(), "The Weeknd".into())
        );
    }
}
