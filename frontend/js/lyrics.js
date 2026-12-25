export class LyricsView {
  constructor(scrollEl, badgeEl, resyncBtn, callbacks = {}) {
    this.scrollEl = scrollEl;
    this.badgeEl = badgeEl;
    this.resyncBtn = resyncBtn;
    this.callbacks = callbacks;

    this.mode = "idle"; // idle | loading | karaoke | synced | plain | instrumental | empty
    this.lines = [];
    this.lineEls = [];
    this.wordSpanGroups = []; // parallel array of [{ el, start, end }] per line
    this.activeIndex = -1;

    this.manualScrollUntil = 0;
    this.isVisible = false;
    this._scrollRafId = null;
    this._scrollTargetTop = 0;
    this._scrollVelocity = 0;
    this._lastScrollTime = 0;

    this._bindEvents();
  }

  _cancelScrollAnim() {
    if (this._scrollRafId !== null) {
      cancelAnimationFrame(this._scrollRafId);
      this._scrollRafId = null;
    }
    this._scrollVelocity = 0;
  }

  _bindEvents() {
    const markManualScroll = () => {
      if ((this.mode !== "synced" && this.mode !== "karaoke") || !this.isVisible) return;
      this._cancelScrollAnim();
      this.manualScrollUntil = performance.now() + 4500;
      this.resyncBtn.hidden = false;
    };

    this.scrollEl.addEventListener("wheel", markManualScroll, { passive: true });
    this.scrollEl.addEventListener("touchmove", markManualScroll, { passive: true });
    this.scrollEl.addEventListener("pointerdown", (e) => {
      // Catch scrollbar dragging without interfering with line clicks
      if (e.target === this.scrollEl) markManualScroll();
    });

    this.resyncBtn.addEventListener("click", () => {
      this.manualScrollUntil = 0;
      this.resyncBtn.hidden = true;
      this._cancelScrollAnim();
      if (this.activeIndex >= 0) {
        this._scrollToActive(true);
      } else {
        this.scrollEl.scrollTo({ top: 0, behavior: "smooth" });
      }
    });
  }

  setVisible(visible) {
    this.isVisible = visible;
    if (visible && (this.mode === "synced" || this.mode === "karaoke")) {
      this.manualScrollUntil = 0;
      this.resyncBtn.hidden = true;
      requestAnimationFrame(() => this._scrollToActive(false));
    }
  }

  setIdle() {
    this._cancelScrollAnim();
    this.mode = "idle";
    this.lines = [];
    this.lineEls = [];
    this.wordSpanGroups = [];
    this.activeIndex = -1;
    this.resyncBtn.hidden = true;
    this.badgeEl.classList.remove("is-karaoke");
    this.badgeEl.textContent = "";
    this.badgeEl.hidden = true;
    this.scrollEl.innerHTML = `
      <div class="lyrics-state">
        Ready for lyrics
        <div class="lyrics-state-sub">Play any song to view live lyrics.</div>
      </div>
    `;
  }

  setLoading() {
    this.mode = "loading";
    this.lines = [];
    this.lineEls = [];
    this.wordSpanGroups = [];
    this.activeIndex = -1;
    this.resyncBtn.hidden = true;
    this.badgeEl.classList.remove("is-karaoke");
    this.badgeEl.textContent = "";
    this.badgeEl.hidden = true;
    this.scrollEl.innerHTML = `
      <div class="lyrics-state">
        <div class="shimmer-box" style="height:28px;width:72%;margin-bottom:16px"></div>
        <div class="shimmer-box" style="height:28px;width:58%;margin-bottom:16px"></div>
        <div class="shimmer-box" style="height:28px;width:84%;margin-bottom:16px"></div>
        <div class="shimmer-box" style="height:28px;width:62%;"></div>
      </div>
    `;
  }

  setData(data) {
    this.lines = [];
    this.lineEls = [];
    this.wordSpanGroups = [];
    this.activeIndex = -1;
    this.manualScrollUntil = 0;
    this.resyncBtn.hidden = true;
    this.badgeEl.classList.remove("is-karaoke");
    this.badgeEl.textContent = "";
    this.badgeEl.hidden = true;

    if (!data || !data.found) {
      this.mode = "empty";
      this.scrollEl.innerHTML = `
        <div class="lyrics-state">
          No lyrics found for this track.
          <div class="lyrics-state-sub">Click "Edit match" above to adjust the song title or artist.</div>
        </div>
      `;
      return;
    }

    if (data.instrumental) {
      this.mode = "instrumental";
      this.scrollEl.innerHTML = `
        <div class="lyrics-state">
          <div class="lyric-interlude"><span></span><span></span><span></span></div>
          Instrumental track
        </div>
      `;
      return;
    }

    const hasKaraokeWords =
      Boolean(data.karaoke) &&
      Array.isArray(data.lines) &&
      data.lines.some((l) => Array.isArray(l.words) && l.words.length > 0);

    if (hasKaraokeWords) {
      this.mode = "karaoke";
      this.lines = data.lines;
      this._renderTimedLines(true);
      return;
    }

    if (data.synced && Array.isArray(data.lines) && data.lines.length > 0) {
      this.mode = "synced";
      this.lines = data.lines;
      this._renderTimedLines(false);
      return;
    }

    if (data.plainLyrics) {
      this.mode = "plain";
      const div = document.createElement("div");
      div.className = "lyrics-plain";
      div.textContent = data.plainLyrics;
      this.scrollEl.innerHTML = "";
      this.scrollEl.appendChild(div);
      this.scrollEl.scrollTop = 0;
      return;
    }

    this.mode = "empty";
    this.badgeEl.textContent = "Lyrics";
    this.scrollEl.innerHTML = `<div class="lyrics-state">No lyrics available.</div>`;
  }

  _renderTimedLines(isKaraoke) {
    this._cancelScrollAnim();
    this.scrollEl.innerHTML = "";
    const frag = document.createDocumentFragment();

    if (this.lines[0] && this.lines[0].time >= 4) {
      const intro = document.createElement("div");
      intro.className = "lyric-interlude";
      intro.id = "lyric-intro-dots";
      intro.innerHTML = "<span></span><span></span><span></span>";
      frag.appendChild(intro);
    }

    this.wordSpanGroups = [];
    this.lineEls = this.lines.map((line, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const lineHasWords = isKaraoke && Array.isArray(line.words) && line.words.length > 0;
      btn.className = `lyric-line dist-far${lineHasWords ? " is-karaoke-line" : ""}`;
      btn.dataset.index = String(idx);

      const wordGroup = [];
      if (lineHasWords) {
        line.words.forEach((w, wIdx) => {
          const span = document.createElement("span");
          span.className = "k-word";
          span.textContent = w.text;
          btn.appendChild(span);
          if (w.spaceAfter && wIdx + 1 < line.words.length) {
            btn.appendChild(document.createTextNode(" "));
          }
          wordGroup.push({ el: span, start: w.start, end: w.end });
        });
      } else {
        btn.textContent = line.text;
      }
      this.wordSpanGroups.push(wordGroup);

      btn.addEventListener("click", () => {
        this.manualScrollUntil = 0;
        this.resyncBtn.hidden = true;
        this.callbacks.onSeek?.(line.time);
        this.syncTime(line.time, true);
      });
      frag.appendChild(btn);
      return btn;
    });

    this.scrollEl.appendChild(frag);
    this.scrollEl.scrollTop = 0;
    this._applyDepthStyles(-1);
  }

  syncTime(currentTime, forceScroll = false) {
    if ((this.mode !== "synced" && this.mode !== "karaoke") || !this.lines.length) return;

    const now = performance.now();
    let resyncedFromTimer = false;
    if (this.manualScrollUntil > 0 && now >= this.manualScrollUntil) {
      this.manualScrollUntil = 0;
      this.resyncBtn.hidden = true;
      resyncedFromTimer = true;
    }

    // Small lead for crisp human rhythm feel
    const t = currentTime + (this.mode === "karaoke" ? 0.08 : 0.18);
    let lo = 0;
    let hi = this.lines.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.lines[mid].time <= t) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    const introDots = this.scrollEl.querySelector("#lyric-intro-dots");
    if (introDots) {
      introDots.style.opacity = found === -1 ? "0.75" : "0.12";
    }

    const prevActive = this.activeIndex;
    if (found !== this.activeIndex || forceScroll || resyncedFromTimer) {
      this.activeIndex = found;
      this._applyDepthStyles(found);

      // Cleanly finalize/reset word sweep on lines we just left
      if (this.mode === "karaoke") {
        this._syncWordGroupRange(prevActive, found, t);
      }

      if (this.isVisible && (forceScroll || resyncedFromTimer || now >= this.manualScrollUntil)) {
        this._scrollToActive(true);
      }
    }

    // 60fps word/syllable sweep on active line
    if (this.mode === "karaoke" && found >= 0) {
      this._updateKaraokeWordsForLine(found, t);
    }
  }

  _syncWordGroupRange(prevIdx, nextIdx, t) {
    for (let i = 0; i < this.wordSpanGroups.length; i++) {
      const group = this.wordSpanGroups[i];
      if (!group.length) continue;
      if (i === nextIdx) {
        this._updateKaraokeWordsForLine(i, t);
      } else if (i < nextIdx) {
        for (const w of group) {
          w.el.style.setProperty("--p", "100%");
          w.el.style.setProperty("--lift", "0px");
        }
      } else if (i === prevIdx || i > nextIdx) {
        for (const w of group) {
          w.el.style.setProperty("--p", "0%");
          w.el.style.setProperty("--lift", "0px");
        }
      }
    }
  }

  _updateKaraokeWordsForLine(lineIdx, t) {
    const group = this.wordSpanGroups[lineIdx];
    if (!group || !group.length) return;

    for (let i = 0; i < group.length; i++) {
      const w = group[i];
      let frac = 0;
      if (t >= w.end) {
        frac = 1;
      } else if (t > w.start) {
        const dur = Math.max(0.05, w.end - w.start);
        frac = Math.max(0, Math.min(1, (t - w.start) / dur));
      }
      const pct = (frac * 100).toFixed(1);
      const lift = frac > 0.02 && frac < 0.98 ? (-1.8 * Math.sin(frac * Math.PI)).toFixed(2) : "0";
      w.el.style.setProperty("--p", `${pct}%`);
      w.el.style.setProperty("--lift", `${lift}px`);
    }
  }

  _applyDepthStyles(activeIdx) {
    for (let i = 0; i < this.lineEls.length; i++) {
      const el = this.lineEls[i];
      el.classList.remove("is-active", "dist-1", "dist-2", "dist-far");
      if (activeIdx === -1) {
        el.classList.add(i <= 1 ? "dist-1" : i === 2 ? "dist-2" : "dist-far");
        continue;
      }
      const dist = Math.abs(i - activeIdx);
      if (dist === 0) el.classList.add("is-active");
      else if (dist === 1) el.classList.add("dist-1");
      else if (dist === 2) el.classList.add("dist-2");
      else el.classList.add("dist-far");
    }
  }

  _scrollToActive(smooth = true) {
    if (this.activeIndex < 0 || !this.lineEls[this.activeIndex]) return;
    const activeEl = this.lineEls[this.activeIndex];
    const scrollRect = this.scrollEl.getBoundingClientRect();
    const elRect = activeEl.getBoundingClientRect();
    const elTopInScroll = elRect.top - scrollRect.top + this.scrollEl.scrollTop;
    const maxScroll = Math.max(0, this.scrollEl.scrollHeight - this.scrollEl.clientHeight);
    const rawTarget = elTopInScroll - this.scrollEl.clientHeight * 0.44 + elRect.height * 0.5;
    const targetTop = Math.max(0, Math.min(maxScroll, rawTarget));

    if (!smooth || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      this._cancelScrollAnim();
      this.scrollEl.scrollTop = targetTop;
      return;
    }

    // Critically-damped spring glide (smooth, zero WKWebView native scroll stutter)
    this._scrollTargetTop = targetTop;
    if (this._scrollRafId !== null) return;

    let pos = this.scrollEl.scrollTop;
    this._lastScrollTime = performance.now();
    const stiffness = 36;
    const damping = 12.2;

    const tick = (now) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - this._lastScrollTime) / 1000));
      this._lastScrollTime = now;
      const disp = pos - this._scrollTargetTop;
      const force = -stiffness * disp - damping * this._scrollVelocity;
      this._scrollVelocity += force * dt;
      pos += this._scrollVelocity * dt;

      if (Math.abs(disp) < 0.45 && Math.abs(this._scrollVelocity) < 0.45) {
        this.scrollEl.scrollTop = this._scrollTargetTop;
        this._scrollVelocity = 0;
        this._scrollRafId = null;
        return;
      }

      this.scrollEl.scrollTop = pos;
      this._scrollRafId = requestAnimationFrame(tick);
    };

    this._scrollRafId = requestAnimationFrame(tick);
  }

  setTranslations(translatedLines) {
    this.scrollEl.querySelectorAll(".lyric-translation").forEach((el) => el.remove());
    if (!Array.isArray(translatedLines) || !translatedLines.length) return;
    if ((this.mode === "synced" || this.mode === "karaoke") && this.lineEls.length) {
      this.lineEls.forEach((btn, idx) => {
        const tr = (translatedLines[idx] || "").trim();
        const orig = (this.lines[idx]?.text || "").trim();
        if (!tr || tr.toLowerCase() === orig.toLowerCase()) return;
        const sub = document.createElement("span");
        sub.className = "lyric-translation";
        sub.textContent = tr;
        btn.appendChild(sub);
      });
      if (this.isVisible && performance.now() >= this.manualScrollUntil) {
        requestAnimationFrame(() => this._scrollToActive(false));
      }
    } else if (this.mode === "plain") {
      const plainEl = this.scrollEl.querySelector(".lyrics-plain");
      if (!plainEl) return;
      const origLines = plainEl.dataset.origLines
        ? JSON.parse(plainEl.dataset.origLines)
        : plainEl.textContent.split("\n");
      plainEl.dataset.origLines = JSON.stringify(origLines);
      plainEl.innerHTML = "";
      origLines.forEach((orig, idx) => {
        const o = orig.trim();
        if (!o) {
          plainEl.appendChild(document.createElement("br"));
          return;
        }
        const wrap = document.createElement("div");
        wrap.className = "lyrics-plain-pair";
        const origSpan = document.createElement("span");
        origSpan.className = "lyrics-plain-orig";
        origSpan.textContent = o;
        wrap.appendChild(origSpan);
        const tr = (translatedLines[idx] || "").trim();
        if (tr && tr.toLowerCase() !== o.toLowerCase()) {
          const trSpan = document.createElement("span");
          trSpan.className = "lyric-translation";
          trSpan.textContent = tr;
          wrap.appendChild(trSpan);
        }
        plainEl.appendChild(wrap);
      });
    }
  }
}
