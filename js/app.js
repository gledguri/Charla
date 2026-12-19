/* Charla — watch a Spanish conversation, tap any word, learn it.
   Plain JavaScript, no build step. Data comes from data/*.json (made by tools/build.py)
   and from the raw materials in audio/, video/ and data/translations/. */
(() => {
  "use strict";

  // ------------------------------------------------------------ constants
  const WORD_SPLIT = /([A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+)/;
  const IS_WORD = /^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+$/;
  const PERSONS = ["yo", "tú", "él / ella", "nosotros", "vosotros", "ellos / ellas"];
  const PERSON_SHORT = ["yo", "tú", "él", "nos.", "vos.", "ellos"];
  const TENSES = [
    { key: "present", name: "Present", label: "present", desc: "Now, habits and general truths." },
    { key: "preterite", name: "Preterite", label: "preterite (past)", desc: "Finished past actions: what happened (I decided)." },
    { key: "imperfect", name: "Imperfect", label: "imperfect (past)", desc: "Ongoing or habitual past: was doing, used to do." },
    { key: "future", name: "Future", label: "future", desc: "What will happen (I will decide)." },
    { key: "conditional", name: "Conditional", label: "conditional", desc: "What would happen (I would decide)." },
    { key: "present_perfect", name: "Present perfect", label: "present perfect", desc: "Has / have done (I have decided)." },
    { key: "pluperfect", name: "Pluperfect", label: "pluperfect", desc: "Had done, before another past moment." },
    { key: "subjunctive", name: "Subjunctive", label: "present subjunctive", desc: "Wishes, doubts, after “que…” (that I decide)." },
    { key: "past_subjunctive", name: "Past subjunctive", label: "past subjunctive", desc: "After “si…” or past wishes (if I decided)." },
  ];
  const IMPERATIVE_PERSONS = [["tú", "tú"], ["usted", "usted"], ["nosotros", "nosotros"], ["vosotros", "vosotros"], ["ustedes", "ustedes"]];
  const POS_NAME = {
    verb: "verb", noun: "noun", adj: "adjective", adv: "adverb", prep: "preposition", conj: "conjunction",
    pron: "pronoun", det: "determiner", num: "number", interj: "interjection", name: "name", contr: "contraction",
  };
  const SPEAKER_COLORS = { "Lucía": "#ea580c", "Mateo": "#2563eb", "Sofía": "#9333ea", "Narrador": "#64748b" };
  const SPEEDS = [1, 0.85, 0.7];
  const ICON = {
    play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
    prev: '<svg viewBox="0 0 24 24"><path d="M6 6h2v12H6zM9.5 12 18 18V6z"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>',
    replay: '<svg viewBox="0 0 24 24"><path d="M12 5V2L7 6l5 4V7a5 5 0 1 1-5 5H5a7 7 0 1 0 7-7z"/></svg>',
    speak: '<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>',
  };

  // ------------------------------------------------------------ state
  const S = {
    convs: [],
    lexicon: null,
    verbs: null,
    convData: {},       // id -> {lines, tr}
    conv: null,         // the open conversation
    media: null,
    lineIdx: -1,
    showEn: localStorage.getItem("charla.showEn") === "1",
    speed: 0,
    sel: null,          // {word, line, tab, tense, person}
    wasPlaying: false,
    seeking: false,
    lastUserScroll: 0,
    raf: 0,
  };

  const $ = (sel, el = document) => el.querySelector(sel);
  const app = $("#app");
  const panel = $("#word-panel");
  const backdrop = $("#sheet-backdrop");
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (t) => {
    t = Math.max(0, Math.floor(t || 0));
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
  };
  const isPhone = () => window.matchMedia("(max-width: 720px)").matches;

  async function getJSON(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    return r.json();
  }

  let dictPromise = null;
  function loadDictionary() {
    dictPromise ||= Promise.all([getJSON("data/lexicon.json"), getJSON("data/verbs.json")]).then(([l, v]) => {
      S.lexicon = l;
      S.verbs = v;
    });
    return dictPromise;
  }

  async function loadConv(c) {
    if (!S.convData[c.id]) {
      const [timing, tr] = await Promise.all([
        getJSON(c.timing),
        getJSON(c.translation).catch(() => ({ lines: {} })),
      ]);
      S.convData[c.id] = { lines: timing.lines, tr: tr.lines || {} };
    }
    return S.convData[c.id];
  }

  // ------------------------------------------------------------ saved words + progress
  const saved = {
    all() {
      try { return JSON.parse(localStorage.getItem("charla.saved") || "[]"); } catch { return []; }
    },
    has(w) { return this.all().some((x) => x.w === w); },
    toggle(item) {
      let list = this.all();
      if (list.some((x) => x.w === item.w)) list = list.filter((x) => x.w !== item.w);
      else list.unshift({ ...item, t: Date.now() });
      localStorage.setItem("charla.saved", JSON.stringify(list));
      updateSavedCount();
    },
    remove(w) {
      localStorage.setItem("charla.saved", JSON.stringify(this.all().filter((x) => x.w !== w)));
      updateSavedCount();
    },
  };
  function updateSavedCount() { $("#saved-count").textContent = saved.all().length; }
  const progress = {
    get(id) { return parseFloat(localStorage.getItem("charla.pos." + id)) || 0; },
    set(id, t) { localStorage.setItem("charla.pos." + id, String(Math.round(t))); },
  };

  // ------------------------------------------------------------ text helpers
  function wordsHTML(text, line) {
    return text.split(WORD_SPLIT).map((part, i) =>
      i % 2 ? `<span class="w" data-w="${esc(part.toLowerCase())}" data-l="${line}">${esc(part)}</span>` : esc(part)
    ).join("");
  }
  function markWord(text, word) {
    return text.split(WORD_SPLIT).map((part, i) =>
      i % 2 && part.toLowerCase() === word ? `<mark>${esc(part)}</mark>` : esc(part)
    ).join("");
  }
  function speakerChip(name) {
    const color = SPEAKER_COLORS[name] || "#0d9488";
    return `<span class="speaker" style="background:${color}">${esc(name)}</span>`;
  }
  function speak(text) {
    if (!("speechSynthesis" in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "es-ES";
    const v = speechSynthesis.getVoices().find((x) => x.lang === "es-ES") || speechSynthesis.getVoices().find((x) => x.lang.startsWith("es"));
    if (v) u.voice = v;
    u.rate = 0.9;
    speechSynthesis.speak(u);
  }

  // ------------------------------------------------------------ routing
  function route() {
    leavePlayer();
    closePanel(false);
    const parts = (location.hash.replace(/^#\/?/, "") || "").split("/").filter(Boolean);
    document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("on",
      (a.dataset.nav === "saved" && parts[0] === "saved") || (a.dataset.nav === "home" && parts[0] !== "saved")));
    if (parts[0] === "c" && parts[1]) return renderPlayer(decodeURIComponent(parts[1]), parseInt(parts[2], 10));
    if (parts[0] === "saved") return renderSaved();
    renderHome();
  }

  // ------------------------------------------------------------ home
  function renderHome() {
    document.title = "Charla — learn Spanish one word at a time";
    app.innerHTML = `
      <section class="home-intro">
        <h1>¡Hola! Pick a conversation.</h1>
        <p>Watch, and tap any word you don't know. The video pauses and you get the English meaning first,
        and for verbs the full conjugation and how the verb changes in the past and future.</p>
      </section>
      <section class="cards">
        ${S.convs.map((c) => {
          const p = c.duration ? Math.min(100, (progress.get(c.id) / (c.duration + (c.video_offset || 0))) * 100) : 0;
          return `
          <a class="card" href="#/c/${encodeURIComponent(c.id)}">
            <div class="thumb">
              ${c.video ? `<video src="${esc(c.video)}#t=14" preload="metadata" muted playsinline tabindex="-1"></video>` : ""}
              <span class="num">${esc(c.number || "")}</span>
            </div>
            <div class="card-body">
              <h2>${esc(c.title)}</h2>
              ${c.title_en ? `<div class="en">${esc(c.title_en)}</div>` : ""}
              <div class="meta">${esc(c.speakers.filter((s) => s !== "Narrador").join(" & "))} · ${fmt(c.duration)} min · ${c.lines} lines</div>
              ${p > 1 ? `<div class="progress-mini"><span style="width:${p.toFixed(1)}%"></span></div>` : ""}
            </div>
          </a>`;
        }).join("")}
      </section>`;
  }

  // ------------------------------------------------------------ player
  function renderPlayer(id, startLine) {
    const c = S.convs.find((x) => x.id === id);
    if (!c) { app.innerHTML = `<p class="empty">That conversation doesn't exist. <a href="#/">See all conversations</a>.</p>`; return; }
    S.conv = c;
    S.lineIdx = -1;
    document.title = `${c.title} — Charla`;
    const useVideo = !!c.video;
    app.innerHTML = `
      <section class="player">
        <div class="player-main">
          <div class="player-title">
            <a class="back" href="#/">← All</a>
            <h1>${esc(c.title)}</h1>
            ${c.title_en ? `<span class="en">${esc(c.title_en)}</span>` : ""}
          </div>
          ${useVideo ? `
          <div class="stage" id="stage">
            <div class="crop"><video id="media" src="${esc(c.video)}" preload="metadata" playsinline></video></div>
            <button class="stage-click" id="stage-click" aria-label="Play or pause"></button>
            <div class="big-play">${ICON.play}</div>
          </div>` : `<audio id="media" src="${esc(c.audio)}" preload="metadata"></audio>`}
          <div class="caption" id="caption"><div class="cap-hint">Loading the conversation…</div></div>
          <input class="seek" id="seek" type="range" min="0" max="1000" value="0" aria-label="Seek">
          <div class="controls">
            <button class="ctrl" id="btn-prev" title="Previous line (←)" aria-label="Previous line">${ICON.prev}</button>
            <button class="ctrl play" id="btn-play" title="Play / pause (space)" aria-label="Play">${ICON.play}</button>
            <button class="ctrl" id="btn-next" title="Next line (→)" aria-label="Next line">${ICON.next}</button>
            <button class="ctrl" id="btn-replay" title="Replay this line (R)" aria-label="Replay line">${ICON.replay}<span class="lbl">Line</span></button>
            <button class="ctrl" id="btn-speed" title="Playback speed" aria-label="Playback speed">1×</button>
            <button class="ctrl ${S.showEn ? "on" : ""}" id="btn-en" title="Show English under the line (E)" aria-pressed="${S.showEn}">EN</button>
            <span class="time" id="time">0:00 / 0:00</span>
          </div>
          <div class="kbd-hint">Space play/pause · ← → previous / next line · R replay line · E English · Esc close word</div>
        </div>
        <div class="side">
          <div class="transcript">
            <h2>Transcript <span>${c.lines} lines</span></h2>
            <div class="lines" id="lines"><p class="empty" style="padding:10px">Loading…</p></div>
          </div>
        </div>
      </section>`;

    const media = $("#media");
    S.media = media;
    media.playbackRate = SPEEDS[S.speed];
    $("#btn-speed").textContent = SPEEDS[S.speed] + "×";

    loadConv(c).then((d) => {
      if (S.conv !== c) return;
      renderTranscript(d);
      renderCaption();
      const startAt = startLine > 0 && d.lines[startLine - 1]
        ? d.lines[startLine - 1].start + offset()
        : progress.get(c.id);
      const seekTo = () => { if (startAt > 1 && startAt < media.duration - 5) media.currentTime = startAt; tick(); };
      if (media.readyState >= 1) seekTo(); else media.addEventListener("loadedmetadata", seekTo, { once: true });
    }).catch((e) => { $("#caption").innerHTML = `<div class="cap-hint">Couldn't load this conversation (${esc(e.message)}).</div>`; });
    loadDictionary();

    // media events
    media.addEventListener("play", () => { setPlaying(true); loop(); });
    media.addEventListener("pause", () => { setPlaying(false); tick(); progress.set(c.id, media.currentTime); });
    media.addEventListener("ended", () => { setPlaying(false); progress.set(c.id, 0); });
    media.addEventListener("timeupdate", () => { if (media.paused) tick(); if (Math.round(media.currentTime) % 5 === 0) progress.set(c.id, media.currentTime); });
    media.addEventListener("loadedmetadata", tick);

    $("#btn-play").onclick = togglePlay;
    if ($("#stage-click")) $("#stage-click").onclick = togglePlay;
    $("#btn-prev").onclick = prevLine;
    $("#btn-next").onclick = nextLine;
    $("#btn-replay").onclick = () => replayLine();
    $("#btn-speed").onclick = () => {
      S.speed = (S.speed + 1) % SPEEDS.length;
      media.playbackRate = SPEEDS[S.speed];
      $("#btn-speed").textContent = SPEEDS[S.speed] + "×";
    };
    $("#btn-en").onclick = toggleEnglish;
    const seek = $("#seek");
    seek.addEventListener("input", () => {
      S.seeking = true;
      if (media.duration) media.currentTime = (seek.value / 1000) * media.duration;
      tick();
    });
    seek.addEventListener("change", () => { S.seeking = false; });
    $("#lines").addEventListener("scroll", () => { S.lastUserScroll = Date.now(); }, { passive: true });
    $("#lines").addEventListener("click", (e) => {
      const idx = e.target.closest(".idx");
      if (idx) { seekToLine(parseInt(idx.dataset.l, 10), true); }
    });
  }

  function leavePlayer() {
    cancelAnimationFrame(S.raf);
    if (S.media) {
      if (S.conv) progress.set(S.conv.id, S.media.currentTime);
      S.media.pause();
      S.media.removeAttribute("src");
      S.media.load();
    }
    S.media = null;
    S.conv = null;
  }

  const offset = () => (S.conv && S.conv.video ? S.conv.video_offset || 0 : 0);
  const lines = () => (S.conv && S.convData[S.conv.id] ? S.convData[S.conv.id].lines : []);

  function currentLineIndex(t) {
    const L = lines();
    let lo = 0, hi = L.length - 1, ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (L[mid].start - 0.05 <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function loop() {
    cancelAnimationFrame(S.raf);
    const step = () => {
      tick();
      if (S.media && !S.media.paused) S.raf = requestAnimationFrame(step);
    };
    S.raf = requestAnimationFrame(step);
  }

  function tick() {
    const m = S.media;
    if (!m) return;
    const t = m.currentTime - offset();
    const idx = currentLineIndex(t);
    if (idx !== S.lineIdx) {
      S.lineIdx = idx;
      renderCaption();
      highlightTranscript();
    }
    const dur = m.duration || 0;
    if (!S.seeking && dur) $("#seek").value = Math.round((m.currentTime / dur) * 1000);
    $("#time").textContent = `${fmt(m.currentTime)} / ${fmt(dur)}`;
  }

  function setPlaying(on) {
    const b = $("#btn-play");
    if (!b) return;
    b.innerHTML = on ? ICON.pause : ICON.play;
    b.setAttribute("aria-label", on ? "Pause" : "Play");
    const st = $("#stage");
    if (st) st.classList.toggle("playing", on);
  }

  function togglePlay() {
    const m = S.media;
    if (!m) return;
    if (m.paused) { closePanel(false); m.play(); } else m.pause();
  }

  function seekToLine(i, play) {
    const L = lines();
    if (!S.media || !L.length) return;
    i = Math.max(0, Math.min(L.length - 1, i));
    S.media.currentTime = L[i].start + offset() + 0.01;
    S.lastUserScroll = 0;
    tick();
    if (play) { closePanel(false); S.media.play(); }
  }
  function replayLine(i = S.lineIdx) { seekToLine(i < 0 ? 0 : i, true); }
  function prevLine() {
    const L = lines();
    if (S.lineIdx < 0) return seekToLine(0, !S.media.paused);
    const into = S.media.currentTime - offset() - L[S.lineIdx].start;
    seekToLine(into > 1.5 ? S.lineIdx : S.lineIdx - 1, !S.media.paused);
  }
  function nextLine() { seekToLine(S.lineIdx + 1, !S.media.paused); }

  function toggleEnglish() {
    S.showEn = !S.showEn;
    localStorage.setItem("charla.showEn", S.showEn ? "1" : "0");
    const b = $("#btn-en");
    if (b) { b.classList.toggle("on", S.showEn); b.setAttribute("aria-pressed", S.showEn); }
    renderCaption();
    document.querySelectorAll(".tline .tr").forEach((el) => { el.hidden = !S.showEn; });
  }

  function renderCaption() {
    const cap = $("#caption");
    if (!cap || !S.conv) return;
    const L = lines();
    const d = S.convData[S.conv.id];
    if (!L.length) return;
    if (S.lineIdx < 0) {
      cap.innerHTML = `<div class="cap-top"><span class="cap-count">${L.length} lines</span></div>
        <div class="cap-hint">Press play. Whenever you see a word you don't know, tap it.</div>`;
      return;
    }
    const line = L[S.lineIdx];
    const en = d.tr[String(line.index)];
    cap.innerHTML = `
      <div class="cap-top">${speakerChip(line.speaker)}<span class="cap-count">${S.lineIdx + 1} / ${L.length}</span></div>
      <div class="cap-text" lang="es">${wordsHTML(line.text, S.lineIdx)}</div>
      ${S.showEn && en ? `<div class="cap-en">${esc(en)}</div>` : ""}`;
    markSelected();
  }

  function renderTranscript(d) {
    const box = $("#lines");
    box.innerHTML = d.lines.map((l, i) => `
      <div class="tline" id="tl-${i}">
        <button class="idx" data-l="${i}" title="Play from here">${i + 1}</button>
        <div>
          <div class="who">${esc(l.speaker)}</div>
          <div class="es" lang="es">${wordsHTML(l.text, i)}</div>
          <div class="tr" ${S.showEn ? "" : "hidden"}>${esc(d.tr[String(l.index)] || "")}</div>
        </div>
      </div>`).join("");
  }

  function highlightTranscript() {
    const box = $("#lines");
    if (!box) return;
    box.querySelectorAll(".tline.on").forEach((el) => el.classList.remove("on"));
    const el = $("#tl-" + S.lineIdx);
    if (!el) return;
    el.classList.add("on");
    if (Date.now() - S.lastUserScroll > 4000) {
      const top = el.offsetTop - box.offsetTop - box.clientHeight / 3;
      box.scrollTo({ top, behavior: "smooth" });
      setTimeout(() => { S.lastUserScroll = 0; }, 0);
    }
  }

  function markSelected() {
    document.querySelectorAll(".w.sel").forEach((el) => el.classList.remove("sel"));
    if (!S.sel) return;
    document.querySelectorAll(`.w[data-l="${S.sel.line}"]`).forEach((el) => {
      if (el.dataset.w === S.sel.word) el.classList.add("sel");
    });
  }

  // ------------------------------------------------------------ word lookup
  function openWord(word, line) {
    word = word.toLowerCase();
    if (!panel.hidden && S.sel && S.sel.word === word && S.sel.line === line) return;
    if (S.media && panel.hidden) S.wasPlaying = !S.media.paused;
    if (S.media) S.media.pause();
    S.sel = { word, line, tab: "tr", tense: null, person: null };
    markSelected();
    panel.hidden = false;
    backdrop.hidden = !isPhone();
    loadDictionary().then(renderPanel);
  }

  function closePanel(resume = true) {
    if (panel.hidden) return;
    panel.hidden = true;
    backdrop.hidden = true;
    S.sel = null;
    markSelected();
    if (resume && S.wasPlaying && S.media) S.media.play();
    S.wasPlaying = false;
  }

  function parseForms(entry) {
    // "preterite (past) · yo" -> {tense: "preterite", person: 0}
    return (entry.f || []).map((label) => {
      const [t, p] = label.split(" · ");
      const tense = TENSES.find((x) => x.label === t);
      return { label, tense: tense ? tense.key : t === "imperative" ? "imperative" : null, person: PERSONS.indexOf((p || "").split(" + ")[0]) };
    });
  }

  function renderPanel() {
    if (!S.sel || panel.hidden) return;
    const { word, line } = S.sel;
    const entry = S.lexicon[word];
    const verb = entry && entry.p === "verb" ? S.verbs[entry.l] : null;
    const tabs = [["tr", "Translation"]];
    if (verb) tabs.push(["conj", "Conjugation"], ["tenses", "Tenses"]);
    if (!tabs.some((t) => t[0] === S.sel.tab)) S.sel.tab = "tr";
    $("#wp-tabs").innerHTML = tabs.map(([k, n]) =>
      `<button class="tab ${S.sel.tab === k ? "on" : ""}" role="tab" aria-selected="${S.sel.tab === k}" data-tab="${k}">${n}</button>`).join("");
    const body = $("#wp-body");
    if (!entry) body.innerHTML = notFoundHTML(word, line);
    else if (S.sel.tab === "conj") body.innerHTML = conjugationHTML(word, entry, verb);
    else if (S.sel.tab === "tenses") body.innerHTML = tensesHTML(word, entry, verb);
    else body.innerHTML = translationHTML(word, line, entry, verb);
    body.scrollTop = 0;
  }

  function lineContext(line) {
    const L = lines();
    if (!S.conv || !L[line]) return null;
    const l = L[line];
    return { es: l.text, en: S.convData[S.conv.id].tr[String(l.index)] || "", speaker: l.speaker };
  }

  function wordHeader(word) {
    return `<div class="wp-word"><h2 lang="es">${esc(word)}</h2>
      <button class="speak" data-act="speak" aria-label="Hear it">${ICON.speak}</button></div>`;
  }

  function translationHTML(word, line, entry, verb) {
    const ctx = lineContext(line);
    const forms = parseForms(entry);
    const lemmaEn = verb ? verb.en : "";
    const from = entry.l && entry.l.toLowerCase() !== word
      ? `<p class="wp-from">from <b lang="es">${esc(entry.l)}</b>${lemmaEn ? ` — ${esc(lemmaEn)}` : ""}</p>`
      : verb && lemmaEn ? `<p class="wp-from">${esc(lemmaEn)}</p>` : "";
    const chips = [`<span class="chip">${esc(POS_NAME[entry.p] || entry.p)}</span>`];
    if (entry.g) chips.push(`<span class="chip">${entry.g === "f" ? "feminine" : "masculine"}</span>`);
    forms.forEach((f) => chips.push(`<span class="chip form">${esc(f.label)}</span>`));
    const isSaved = saved.has(word);
    return `
      ${wordHeader(word)}
      <div class="wp-en">${esc(entry.en)}</div>
      ${from}
      <div class="chips">${chips.join("")}</div>
      ${ctx ? `
        <div class="section-label">In this line · ${esc(ctx.speaker)}</div>
        <div class="ctx-es" lang="es">${markWord(ctx.es, word)}</div>
        ${ctx.en ? `<div class="ctx-en">${esc(ctx.en)}</div>` : ""}` : ""}
      <div class="wp-actions">
        ${ctx ? `<button class="btn primary" data-act="replay">▶ Replay line</button>` : ""}
        <button class="btn ${isSaved ? "saved" : ""}" data-act="save">${isSaved ? "★ Saved" : "☆ Save word"}</button>
        ${verb ? `<button class="btn" data-act="tab" data-tab="conj">Conjugation →</button>` : ""}
      </div>`;
  }

  function cellHit(form, word) {
    const f = form.toLowerCase();
    return f === word || f.split(" ").pop() === word;
  }

  function conjugationHTML(word, entry, verb) {
    const forms = parseForms(entry);
    const wordTenses = new Set(forms.map((f) => f.tense).filter(Boolean));
    if (!S.sel.tense) S.sel.tense = (forms.find((f) => f.tense) || {}).tense || "present";
    const key = S.sel.tense;
    const pills = TENSES.map((t) =>
      `<button class="pill ${t.key === key ? "on" : ""} ${wordTenses.has(t.key) ? "mark" : ""}" data-act="tense" data-tense="${t.key}">${t.name}</button>`).join("")
      + `<button class="pill ${key === "imperative" ? "on" : ""} ${wordTenses.has("imperative") ? "mark" : ""}" data-act="tense" data-tense="imperative">Commands</button>`;
    let table, desc;
    if (key === "imperative") {
      desc = "Telling someone to do something." + (verb.reflexive ? " With this verb the pronoun goes on the end: cuida + te = cuídate." : "");
      table = IMPERATIVE_PERSONS.filter(([k]) => verb.imperative[k]).map(([k, label]) =>
        `<tr class="${cellHit(verb.imperative[k], word) ? "hit" : ""}"><td>${label}</td><td class="form" lang="es">${esc(verb.imperative[k])}</td></tr>`).join("");
    } else {
      const t = TENSES.find((x) => x.key === key);
      desc = t.desc;
      table = verb.tenses[key].map((form, i) =>
        `<tr class="${cellHit(form, word) ? "hit" : ""}"><td>${PERSONS[i]}</td><td class="form" lang="es">${esc(form)}</td></tr>`).join("");
    }
    return `
      <p class="verb-head" lang="es">${esc(entry.l)} <span>— ${esc(verb.en)}</span></p>
      <div class="pills">${pills}</div>
      <p class="tense-desc">${esc(desc)}</p>
      <table class="conj">${table}</table>
      <p class="note">-ing form: <b lang="es">${esc(verb.gerund)}</b> · past participle: <b lang="es">${esc(verb.participle)}</b>
      ${verb.reflexive ? "<br>Reflexive verb: me, te, se, nos, os go before the verb (me levanto = I get up)." : ""}
      ${verb.note ? "<br>" + esc(verb.note) : ""}
      ${wordTenses.size ? "<br>An orange outline marks the tense of the word you tapped." : ""}</p>`;
  }

  function tensesHTML(word, entry, verb) {
    const forms = parseForms(entry);
    if (S.sel.person === null) {
      const f = forms.find((x) => x.person >= 0);
      S.sel.person = f ? f.person : 0;
    }
    const p = S.sel.person;
    const pills = PERSON_SHORT.map((n, i) =>
      `<button class="pill ${i === p ? "on" : ""}" data-act="person" data-person="${i}" title="${PERSONS[i]}">${n}</button>`).join("");
    const rows = TENSES.map((t) => {
      const form = verb.tenses[t.key][p];
      return `<tr class="${cellHit(form, word) ? "hit" : ""}">
        <td><span class="tname">${t.name}</span><span class="tsub">${esc(t.desc)}</span></td>
        <td class="form" lang="es">${esc(form)}</td></tr>`;
    }).join("");
    return `
      <p class="verb-head" lang="es">How <i>${esc(entry.l)}</i> changes <span>— ${esc(verb.en)}</span></p>
      <div class="pills">${pills}</div>
      <p class="tense-desc">Showing <b>${PERSONS[p]}</b>. Pick another person above.</p>
      <table class="conj">${rows}</table>`;
  }

  function notFoundHTML(word, line) {
    const ctx = lineContext(line);
    return `
      ${wordHeader(word)}
      <p class="not-found">This word isn't in Charla's dictionary yet. Run <code>python3 tools/build.py --translate</code> to add new words.</p>
      <p><a href="https://www.wordreference.com/es/en/translation.asp?spen=${encodeURIComponent(word)}" target="_blank" rel="noopener">Look it up on WordReference ↗</a></p>
      ${ctx ? `<div class="section-label">In this line</div><div class="ctx-es">${markWord(ctx.es, word)}</div>
        ${ctx.en ? `<div class="ctx-en">${esc(ctx.en)}</div>` : ""}` : ""}`;
  }

  // panel clicks
  panel.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || !S.sel) return;
    if (b.dataset.tab) { S.sel.tab = b.dataset.tab; renderPanel(); return; }
    switch (b.dataset.act) {
      case "speak": speak(S.sel.word); break;
      case "replay": { const l = S.sel.line; closePanel(false); replayLine(l); break; }
      case "save": {
        const entry = S.lexicon[S.sel.word] || {};
        const ctx = lineContext(S.sel.line) || {};
        saved.toggle({ w: S.sel.word, l: entry.l || "", en: entry.en || "", es: ctx.es || "", conv: S.conv ? S.conv.id : "", line: S.sel.line + 1 });
        renderPanel();
        break;
      }
      case "tense": S.sel.tense = b.dataset.tense; renderPanel(); break;
      case "person": S.sel.person = parseInt(b.dataset.person, 10); renderPanel(); break;
    }
  });
  $("#wp-close").addEventListener("click", () => closePanel(true));
  backdrop.addEventListener("click", () => closePanel(true));

  // swipe the bottom sheet down to close it
  (() => {
    let y0 = null, dy = 0;
    const start = (e) => {
      if (!isPhone()) return;
      const body = $("#wp-body");
      if (e.target.closest("#wp-body") && body.scrollTop > 0) return;
      y0 = e.touches[0].clientY; dy = 0; panel.style.transition = "none";
    };
    const move = (e) => {
      if (y0 === null) return;
      dy = Math.max(0, e.touches[0].clientY - y0);
      if (dy > 0) panel.style.transform = `translateY(${dy}px)`;
    };
    const end = () => {
      if (y0 === null) return;
      panel.style.transition = "transform .18s";
      panel.style.transform = "";
      if (dy > 90) closePanel(true);
      y0 = null;
    };
    panel.addEventListener("touchstart", start, { passive: true });
    panel.addEventListener("touchmove", move, { passive: true });
    panel.addEventListener("touchend", end);
  })();

  // tap a word anywhere (caption or transcript)
  document.addEventListener("click", (e) => {
    const w = e.target.closest(".w");
    if (!w) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > w.textContent.length) return; // a drag-selection: handled below
    openWord(w.dataset.w, parseInt(w.dataset.l, 10));
  });
  // or highlight (select) text with the mouse / finger: look up the first word of the selection
  const onSelect = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const text = sel.toString().trim();
    const first = text.split(WORD_SPLIT).find((p) => IS_WORD.test(p));
    const anchor = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
    const host = anchor && anchor.closest("[data-l], .cap-text, .es");
    if (!first || !host) return;
    const lineEl = host.matches("[data-l]") ? host : host.querySelector("[data-l]");
    if (!lineEl) return;
    openWord(first, parseInt(lineEl.dataset.l, 10));
  };
  document.addEventListener("mouseup", () => setTimeout(onSelect, 0));
  document.addEventListener("touchend", () => setTimeout(onSelect, 350));

  // keyboard
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("input[type=text], textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") { closePanel(true); return; }
    if (!S.media) return;
    if (e.key === " " || e.key === "k") {
      if (e.target.matches("button") && e.key === " ") return;
      e.preventDefault(); togglePlay();
    } else if (e.key === "ArrowLeft") { e.preventDefault(); prevLine(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); nextLine(); }
    else if (e.key === "r") replayLine();
    else if (e.key === "e") toggleEnglish();
  });

  // ------------------------------------------------------------ saved words
  function renderSaved() {
    document.title = "Saved words — Charla";
    const list = saved.all();
    app.innerHTML = `
      <div class="saved-head">
        <h1>Saved words</h1>
        ${list.length ? `<button class="btn" id="copy-csv">Copy as CSV</button>` : ""}
      </div>
      ${list.length ? `<div class="saved-list">${list.map((x) => `
        <div class="saved-item">
          <div>
            <span class="sw" lang="es">${esc(x.w)}</span>
            ${x.l && x.l !== x.w ? `<span class="sl"> · from ${esc(x.l)}</span>` : ""}
            <div class="se">${esc(x.en)}</div>
            ${x.es ? `<div class="sl" lang="es">${markWord(x.es, x.w)}</div>` : ""}
          </div>
          <div class="sa">
            ${x.conv ? `<a class="btn" href="#/c/${encodeURIComponent(x.conv)}/${x.line}" title="Open the video at this line">▶</a>` : ""}
            <button class="btn" data-remove="${esc(x.w)}" title="Remove">✕</button>
          </div>
        </div>`).join("")}</div>`
        : `<p class="empty">No saved words yet. While watching, tap a word and press “Save word”.</p>`}`;
    app.querySelectorAll("[data-remove]").forEach((b) => { b.onclick = () => { saved.remove(b.dataset.remove); renderSaved(); }; });
    const copy = $("#copy-csv");
    if (copy) copy.onclick = async () => {
      const q = (s) => `"${String(s || "").replace(/"/g, '""')}"`;
      const csv = ["word,lemma,english,sentence"].concat(list.map((x) => [x.w, x.l, x.en, x.es].map(q).join(","))).join("\n");
      try { await navigator.clipboard.writeText(csv); copy.textContent = "Copied ✓"; } catch { copy.textContent = "Couldn't copy"; }
    };
  }

  // ------------------------------------------------------------ start
  async function start() {
    updateSavedCount();
    try {
      S.convs = await getJSON("data/conversations.json");
    } catch (e) {
      app.innerHTML = `<p class="empty">Couldn't load data/conversations.json. Run <code>python3 tools/build.py</code>, and open the site through a web server (see README).</p>`;
      return;
    }
    window.addEventListener("hashchange", route);
    window.addEventListener("pagehide", () => { if (S.media && S.conv) progress.set(S.conv.id, S.media.currentTime); });
    route();
    if ("speechSynthesis" in window) speechSynthesis.getVoices();
  }
  start();
})();
