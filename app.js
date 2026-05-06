// fast-reader - RSVP speed reader (deadman-switch hold-to-play)

// ---------- Config ----------
const WPM_MIN = 100;
const WPM_MAX = 1200;
const WPM_STEP = 25;
const JUMP_AMOUNT = 5;
const FONTS = ['dyslexic', 'serif', 'mono'];
// Per-attempt timeouts; the chain stops at the first one that returns a usable body.
// Direct usually fails fast with a CORS error; we cap it short so we move on quickly.
// allorigins.win was removed - it's been hanging since 2025.
const URL_ATTEMPTS = [
  { kind: 'direct', label: 'direct',         build: u => u,                                                  timeoutMs: 6000 },
  { kind: 'jina',   label: 'jina-reader',    build: u => 'https://r.jina.ai/' + u,                           timeoutMs: 20000 },
  { kind: 'html',   label: 'corsproxy.org',  build: u => 'https://corsproxy.org/?url=' + encodeURIComponent(u), timeoutMs: 15000 },
];
const SIZE_MIN = 32;
const SIZE_MAX = 240;
const SIZE_STEP = 8;

// ORP (Optimal Recognition Point) lookup by word length.
//
// Source: Spritz Technology patent US 20140016867 A1, "Serial text display for
// optimal recognition apparatus and method", TABLE I. The Spritz table extends
// Brysbaert & Nazir, "Visual constraints in written word recognition: evidence
// from the optimal viewing-position effect" (which only covered odd lengths
// 3, 5, 7, 9) by interpolating to keep the position ratio (orp-1)/L between
// 0.20 and 0.33. Empirically validated by the Spritz inventors with 20 readers.
//
//   Word length L → ORP character position (1-indexed) in the patent
//        L = 1   → 1
//        L = 2   → 2
//        L = 3-5 → 2
//        L = 6-9 → 3
//        L = 10-13 → 4
//        L = 14+  → 5  (the patent splits 14+ into hyphenated halves; we just cap)
//
// Returned here as 0-indexed.
function orpIndex(wordLen) {
  if (wordLen <= 1)  return 0;
  if (wordLen <= 5)  return 1;
  if (wordLen <= 9)  return 2;
  if (wordLen <= 13) return 3;
  return 4;
}

// Split a single token "(hello,)" into [lead, alpha, trail].
function splitWord(word) {
  const m = word.match(/^([^\p{L}\p{N}]*)([\s\S]*?)([^\p{L}\p{N}]*)$/u);
  if (!m) return ['', word, ''];
  return [m[1], m[2], m[3]];
}

// Given a raw token, compute the index of its ORP character within the original string.
function orpInWord(word) {
  const [lead, alpha] = splitWord(word);
  const idx = orpIndex(alpha.length || 1);
  return Math.min(lead.length + idx, word.length - 1);
}

// ---------- State ----------
const state = {
  words: [],            // [{ word, durationMul, pauseMul }]
  pos: 0,
  wpm: 350,
  font: 'dyslexic',
  fontSize: 96,
  fileId: null,         // unique key for localStorage
  fileName: '',
  chapters: null,       // [{ title, startWord }] or null
  playing: false,
  timer: null,
};

// ---------- DOM refs ----------
const $ = (id) => document.getElementById(id);
const els = {
  status: $('status'),
  wpmDisplay: $('wpm-display'),
  wpmInput: $('wpm-input'),
  hint: $('hint'),
  before: $('word-before'),
  orp: $('word-orp'),
  after: $('word-after'),
  fileInput: $('file-input'),
  pasteDialog: $('paste-dialog'),
  pasteArea: $('paste-area'),
  urlDialog: $('url-dialog'),
  urlInput: $('url-input'),
  helpDialog: $('help-dialog'),
  chapterPanel: $('chapter-panel'),
  chapterList: $('chapter-list'),
  btnChapters: $('btn-chapters'),
};

// ---------- Tokenizer ----------
//
// Word duration and inter-sentence pause follow the Spritz patent
// (US 20140016867 A1) Tables / FIG. 7-9:
//
//   Word display-time multiplier (alpha-char count, punctuation excluded):
//     length < 8       -> 1.0x base
//     length 8-13      -> 1.3x base
//     length > 13      -> 1.6x base
//
//   Inter-sentence pause multiplier (length of the sentence just ended,
//   counted in words; rendered as a blank "word" of this duration):
//     <= 7 words       -> 1.0x base
//     8-22 words       -> 2.2x base
//     >= 23 words      -> 3.3x base
//
// where base = 60000 / WPM milliseconds.
//
// The patent does NOT define a separate comma/semicolon pause. We add a
// modest 0.5x soft-break multiplier for `,;:` because most prose readers
// expect *some* breath at those marks; this matches common practice in
// pasky/speedread and tspreed (both Spritz-alikes).
const SENT_END   = /[.!?][\'"\u201D\u2019)\]]?$/;
const SOFT_BREAK = /[,;:][\'"\u201D\u2019)\]]?$/;

function alphaLen(token) {
  // letters/digits only - matches patent's char-count rule that excludes punctuation.
  const m = token.match(/[\p{L}\p{N}]/gu);
  return m ? m.length : 0;
}

function tokenize(text) {
  text = text.replace(/\r\n/g, '\n').replace(/ /g, ' ').trim();
  if (!text) return [];

  const paragraphs = text.split(/\n\s*\n+/);
  const out = [];

  for (let pi = 0; pi < paragraphs.length; pi++) {
    const para = paragraphs[pi].replace(/\s+/g, ' ').trim();
    if (!para) continue;
    const tokens = para.split(' ').filter(Boolean);

    let sentStart = 0;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];

      const L = alphaLen(t);
      let durationMul = 1.0;
      if (L > 13)      durationMul = 1.6;
      else if (L >= 8) durationMul = 1.3;

      let pauseMul = 0;
      if (SENT_END.test(t)) {
        const sentWords = i - sentStart + 1;
        if (sentWords >= 23)     pauseMul = 3.3;
        else if (sentWords >= 8) pauseMul = 2.2;
        else                     pauseMul = 1.0;
        sentStart = i + 1;
      } else if (SOFT_BREAK.test(t)) {
        pauseMul = 0.5;
      }

      out.push({ word: t, durationMul, pauseMul });
    }

    // Paragraph break: at least a long-sentence-equivalent pause after the last word.
    if (pi < paragraphs.length - 1 && out.length > 0) {
      out[out.length - 1].pauseMul = Math.max(out[out.length - 1].pauseMul, 2.5);
    }
  }

  return out;
}

// ---------- Markdown stripper ----------
function stripMarkdown(md) {
  let t = md;
  // frontmatter
  t = t.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  // fenced code blocks: keep contents, drop fences
  t = t.replace(/```[\w-]*\r?\n([\s\S]*?)```/g, '$1');
  // inline images -> drop
  t = t.replace(/!\[[^\]]*\]\([^)]+\)/g, '');
  // links -> keep label
  t = t.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  // reference-style links -> keep label
  t = t.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');
  // headings
  t = t.replace(/^#{1,6}\s+/gm, '');
  // blockquotes
  t = t.replace(/^\s*>\s?/gm, '');
  // list markers
  t = t.replace(/^\s*[-*+]\s+/gm, '');
  t = t.replace(/^\s*\d+\.\s+/gm, '');
  // bold / italic / strikethrough
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1');
  t = t.replace(/__([^_]+)__/g, '$1');
  t = t.replace(/\*([^*\n]+)\*/g, '$1');
  t = t.replace(/_([^_\n]+)_/g, '$1');
  t = t.replace(/~~([^~]+)~~/g, '$1');
  // inline code
  t = t.replace(/`([^`]+)`/g, '$1');
  // horizontal rules
  t = t.replace(/^\s*[-*_]{3,}\s*$/gm, '');
  // raw html tags
  t = t.replace(/<[^>]+>/g, '');
  return t;
}

// ---------- HTML stripper (for fetched URLs) ----------
function stripHTML(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // remove non-content
  doc.querySelectorAll('script, style, nav, header, footer, aside, noscript, iframe, form, button, .ad, .ads').forEach(n => n.remove());
  // pick the densest text container
  const candidates = [
    doc.querySelector('article'),
    doc.querySelector('main'),
    doc.querySelector('[role="main"]'),
    doc.querySelector('.content, #content, .post, .article'),
    doc.body,
  ].filter(Boolean);
  return fixGluedSentences((candidates[0] || doc.body).innerText);
}

// Common HTML-scrape artifact: sentences glued together with no space after
// .!?,;: ("ends.Starts" or "first,second"). Insert a space when a punctuation
// mark is stuck directly to a following letter, except when the chunk looks
// like a URL/domain or file extension.
const TLD_RE = /^(com|net|org|io|co|edu|gov|mil|int|biz|info|name|me|tv|ly|de|uk|fr|es|it|nl|jp|cn|ru|br|au|ca|us|pl|in|cz|sk|hu|ua|kr|ar|mx|pdf|html?|js|css|json|xml|svg|png|jpe?g|gif|webp|mp[34]|wav|zip|exe|app|aspx?|php|md|txt|csv|tsv|tar|gz)\b/i;

function fixGluedSentences(text) {
  // Insert space after sentence-ending punctuation followed by an uppercase letter.
  text = text.replace(/([.!?])(\p{Lu})/gu, '$1 $2');
  // Insert space after comma / semicolon / colon when stuck to any letter.
  text = text.replace(/([,;:])(\p{L})/gu, '$1 $2');
  // Insert space after .!? followed by lowercase, BUT skip likely TLDs
  // (e.g. example.com) and decimal numbers.
  text = text.replace(/(\D)([.!?])(\p{Ll}[\p{L}]+)/gu, (m, pre, dot, word) => {
    if (TLD_RE.test(word)) return m;       // example.com, README.md, etc.
    return pre + dot + ' ' + word;
  });
  return text;
}

// ---------- Render ----------
function renderWord(token) {
  if (!token) return;
  const { word } = token;
  const idx = orpInWord(word);
  const before = word.slice(0, idx);
  const orp = word.slice(idx, idx + 1);
  const after = word.slice(idx + 1);

  els.before.textContent = before;
  els.orp.textContent = orp;
  els.after.textContent = after;

  // The ORP letter is centered on viewport-x = var(--anchor-x), via CSS transform.
  // Flank it with before/after spans set to its measured half-width.
  requestAnimationFrame(() => {
    const half = els.orp.getBoundingClientRect().width / 2;
    els.before.style.right = `calc(100% - var(--anchor-x) + ${half}px)`;
    els.after.style.left   = `calc(var(--anchor-x) + ${half}px)`;
  });
}

function renderEmpty() {
  els.before.textContent = '';
  els.orp.textContent = '';
  els.after.textContent = '';
}

function updateStatus() {
  const total = state.words.length;
  if (!total) {
    els.status.textContent = 'no file loaded';
    return;
  }
  const pct = Math.floor((state.pos / total) * 100);
  let chapterPart = '';
  if (state.chapters) {
    const cur = state.chapters.findIndex((c, i) =>
      state.pos >= c.startWord &&
      (i === state.chapters.length - 1 || state.pos < state.chapters[i + 1].startWord)
    );
    if (cur >= 0) chapterPart = ` · Ch ${cur + 1}/${state.chapters.length}`;
  }
  els.status.textContent = `${state.fileName || 'pasted text'}${chapterPart} · ${state.pos}/${total} (${pct}%)`;
}

function updateWpmDisplay() {
  els.wpmDisplay.textContent = `${state.wpm} WPM`;
}

// ---------- Persistence ----------
function fileIdFromText(text) {
  // simple djb2 hash of first 200 chars for paste/url
  let h = 5381;
  const s = text.slice(0, 200);
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return 'h_' + h.toString(36);
}

function fileIdFromFile(f) {
  return `f_${f.name}_${f.size}_${f.lastModified}`;
}

function loadPrefs() {
  const wpm = parseInt(localStorage.getItem('fr.wpm'), 10);
  if (Number.isFinite(wpm)) state.wpm = clampWpm(wpm);
  const font = localStorage.getItem('fr.font');
  if (FONTS.includes(font)) {
    state.font = font;
    document.body.dataset.font = font;
  }
  const size = parseInt(localStorage.getItem('fr.fontSize'), 10);
  if (Number.isFinite(size)) state.fontSize = clampSize(size);
  applyFontSize();
}

function savePrefs() {
  localStorage.setItem('fr.wpm', String(state.wpm));
  localStorage.setItem('fr.font', state.font);
  localStorage.setItem('fr.fontSize', String(state.fontSize));
}

function clampSize(v) {
  return Math.max(SIZE_MIN, Math.min(SIZE_MAX, v));
}

function applyFontSize() {
  document.documentElement.style.setProperty('--word-size', state.fontSize + 'px');
}

function setFontSize(v) {
  state.fontSize = clampSize(v);
  applyFontSize();
  savePrefs();
  // re-measure ORP letter after size change
  if (state.words.length) renderCurrent();
}

function savePosition() {
  if (!state.fileId) return;
  localStorage.setItem(`fr.pos.${state.fileId}`, String(state.pos));
}

function loadPosition(fid) {
  const p = parseInt(localStorage.getItem(`fr.pos.${fid}`), 10);
  return Number.isFinite(p) ? p : 0;
}

function cacheText(fid, text) {
  try {
    localStorage.setItem(`fr.text.${fid}`, text);
    localStorage.setItem('fr.lastFileId', fid);
    localStorage.setItem(`fr.name.${fid}`, state.fileName);
  } catch (_) { /* quota */ }
}

function tryRestoreLast() {
  const fid = localStorage.getItem('fr.lastFileId');
  if (!fid) return false;
  const text = localStorage.getItem(`fr.text.${fid}`);
  if (!text) return false;
  state.fileId = fid;
  state.fileName = localStorage.getItem(`fr.name.${fid}`) || '(restored)';
  state.words = tokenize(text);
  state.pos = loadPosition(fid);
  state.chapters = null;
  els.btnChapters.hidden = true;
  return true;
}

// ---------- Loaders ----------
async function loadText(text, name, opts = {}) {
  state.fileName = name || '';
  state.fileId = opts.fileId || fileIdFromText(text);
  state.words = tokenize(text);
  state.pos = opts.position ?? loadPosition(state.fileId);
  state.chapters = opts.chapters || null;
  els.btnChapters.hidden = !state.chapters;
  if (!state.chapters) els.chapterPanel.hidden = true;
  if (!opts.skipCache) cacheText(state.fileId, text);
  pause();
  renderCurrent();
  updateStatus();
}

function loadFile(file) {
  const fid = fileIdFromFile(file);
  const ext = file.name.toLowerCase().split('.').pop();
  if (ext === 'epub') return loadEpub(file, fid);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = async () => {
      let text = reader.result;
      if (ext === 'md' || ext === 'markdown') text = stripMarkdown(text);
      await loadText(text, file.name, { fileId: fid });
      resolve();
    };
    reader.onerror = reject;
    reader.readAsText(file);
  });
}

async function loadEpub(file, fid) {
  els.status.textContent = `parsing EPUB...`;
  const buf = await file.arrayBuffer();
  // eslint-disable-next-line no-undef
  const book = ePub(buf);
  await book.ready;

  const chapters = [];
  const parts = [];
  let wordCounter = 0;

  for (const item of book.spine.spineItems) {
    try {
      const section = await book.load(item.href);
      // section is a Document
      const doc = section.documentElement ? section : (section.ownerDocument || section);
      const root = (doc.body || doc.documentElement || doc);
      // remove scripts/styles
      root.querySelectorAll && root.querySelectorAll('script, style').forEach(n => n.remove());
      const txt = (root.innerText || root.textContent || '').trim();
      if (!txt) continue;

      // Try to find a chapter title
      let title = '';
      const h = root.querySelector && (root.querySelector('h1, h2, h3'));
      if (h) title = h.textContent.trim().slice(0, 60);
      if (!title) title = `Section ${chapters.length + 1}`;

      const tokenCount = txt.trim().split(/\s+/).filter(Boolean).length;
      chapters.push({ title, startWord: wordCounter });
      wordCounter += tokenCount;
      parts.push(txt);
    } catch (e) {
      console.warn('epub section failed', e);
    }
  }

  const fullText = parts.join('\n\n');
  await loadText(fullText, file.name, { fileId: fid, chapters, skipCache: false });
  renderChapterList();
}

// Each call gets a fresh ID. If the user starts a second URL fetch while the
// first is still in flight, the older one's late completion is discarded so
// stale content can't overwrite the new state.
let urlReqId = 0;
let urlReqAbort = null;

async function loadUrl(url) {
  const myId = ++urlReqId;
  if (urlReqAbort) urlReqAbort.abort();
  const outerCtrl = new AbortController();
  urlReqAbort = outerCtrl;
  els.status.textContent = `fetching ${url}...`;

  let body = null, kind = null, lastErr = null;
  for (const a of URL_ATTEMPTS) {
    if (myId !== urlReqId) return;  // superseded by a newer call

    const attemptCtrl = new AbortController();
    const tmo = setTimeout(() => attemptCtrl.abort('timeout'), a.timeoutMs);
    outerCtrl.signal.addEventListener('abort', () => attemptCtrl.abort('outer'));

    try {
      els.status.textContent = `fetching via ${a.label}...`;
      const r = await fetch(a.build(url), { mode: 'cors', signal: attemptCtrl.signal });
      if (!r.ok) { lastErr = `${a.label} HTTP ${r.status}`; continue; }
      const txt = await r.text();
      if (!txt || txt.length < 50) { lastErr = `${a.label} empty (${txt.length}B)`; continue; }
      body = txt;
      kind = a.kind;
      break;
    } catch (e) {
      const reason = e.name === 'AbortError' ? attemptCtrl.signal.reason : e.message;
      lastErr = `${a.label}: ${reason}`;
      if (outerCtrl.signal.aborted) return;  // newer call took over
    } finally {
      clearTimeout(tmo);
    }
  }
  if (myId !== urlReqId) return;

  if (body == null) {
    els.status.textContent = `fetch failed (${lastErr || 'all sources failed'})`;
    return;
  }

  // Jina Reader already gives clean prose; the rest gets HTML stripped.
  const text = (kind === 'jina') ? fixGluedSentences(body) : stripHTML(body);
  if (myId !== urlReqId) return;
  await loadText(text, url);
}

// ---------- Chapter panel ----------
function renderChapterList() {
  els.chapterList.innerHTML = '';
  if (!state.chapters) return;
  state.chapters.forEach((c, i) => {
    const li = document.createElement('li');
    li.textContent = `${i + 1}. ${c.title}`;
    li.dataset.start = c.startWord;
    li.addEventListener('click', () => {
      jumpTo(c.startWord);
      highlightCurrentChapter();
    });
    els.chapterList.appendChild(li);
  });
  highlightCurrentChapter();
}

function highlightCurrentChapter() {
  if (!state.chapters) return;
  const items = els.chapterList.querySelectorAll('li');
  let cur = -1;
  state.chapters.forEach((c, i) => {
    if (state.pos >= c.startWord) cur = i;
  });
  items.forEach((li, i) => li.classList.toggle('active', i === cur));
}

// ---------- Playback ----------
function clampWpm(v) {
  return Math.max(WPM_MIN, Math.min(WPM_MAX, v));
}

function setWpm(v) {
  state.wpm = clampWpm(v);
  updateWpmDisplay();
  savePrefs();
}

function renderCurrent() {
  if (state.pos < state.words.length) {
    renderWord(state.words[state.pos]);
    els.hint.textContent = 'Hold SPACE to read';
    els.hint.classList.toggle('hidden', state.playing);
  } else if (state.words.length) {
    renderEmpty();
    els.hint.textContent = 'End of text. Press R to restart.';
    els.hint.classList.remove('hidden');
  } else {
    renderEmpty();
    els.hint.textContent = 'Load a file, paste text, or fetch a URL to begin';
    els.hint.classList.remove('hidden');
  }
}

function tick() {
  if (!state.playing) return;
  if (state.pos >= state.words.length) {
    pause();
    renderCurrent();
    return;
  }
  const token = state.words[state.pos];
  renderWord(token);
  updateStatus();
  highlightCurrentChapter();
  state.pos++;
  savePosition();
  if (state.playing && state.pos < state.words.length) {
    // total ms = base * (word duration multiplier + sentence/break pause multiplier)
    const base = 60000 / state.wpm;
    const ms = base * (token.durationMul + token.pauseMul);
    state.timer = setTimeout(tick, ms);
  } else if (state.pos >= state.words.length) {
    pause();
    setTimeout(renderCurrent, 60000 / state.wpm);
  }
}

function play() {
  if (state.playing || !state.words.length) return;
  state.playing = true;
  els.hint.classList.add('hidden');
  tick();
}

function pause() {
  state.playing = false;
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  els.hint.classList.remove('hidden');
}

function jump(delta) {
  state.pos = Math.max(0, Math.min(state.words.length - 1, state.pos + delta));
  savePosition();
  renderCurrent();
  updateStatus();
  highlightCurrentChapter();
}

function jumpTo(idx) {
  state.pos = Math.max(0, Math.min(state.words.length - 1, idx));
  savePosition();
  renderCurrent();
  updateStatus();
}

function restart() {
  state.pos = 0;
  savePosition();
  renderCurrent();
  updateStatus();
  highlightCurrentChapter();
}

function cycleFont() {
  const i = FONTS.indexOf(state.font);
  state.font = FONTS[(i + 1) % FONTS.length];
  document.body.dataset.font = state.font;
  savePrefs();
  // re-measure ORP after font change
  if (state.words.length) renderCurrent();
}

// ---------- Wiring ----------
function isDialogOpen() {
  return [els.pasteDialog, els.urlDialog, els.helpDialog].some(d => d.open);
}

document.addEventListener('keydown', (e) => {
  if (isDialogOpen()) return;
  if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;

  if (e.code === 'Space') {
    e.preventDefault();
    if (e.repeat) return;
    play();
    return;
  }
  if (e.key === 'ArrowLeft')  { e.preventDefault(); jump(-JUMP_AMOUNT); return; }
  if (e.key === 'ArrowRight') { e.preventDefault(); jump(JUMP_AMOUNT); return; }
  if (e.key === 'ArrowUp')    { e.preventDefault(); setWpm(state.wpm + WPM_STEP); return; }
  if (e.key === 'ArrowDown')  { e.preventDefault(); setWpm(state.wpm - WPM_STEP); return; }
  if (e.key === 'r' || e.key === 'R') { restart(); return; }
  if (e.key === 'f' || e.key === 'F') { cycleFont(); return; }
  if (e.key === '+' || e.key === '=') { e.preventDefault(); setFontSize(state.fontSize + SIZE_STEP); return; }
  if (e.key === '-' || e.key === '_') { e.preventDefault(); setFontSize(state.fontSize - SIZE_STEP); return; }
  if (e.key === '0')                  { e.preventDefault(); setFontSize(96); return; }
  if (e.key === 'c' || e.key === 'C') {
    if (state.chapters) els.chapterPanel.hidden = !els.chapterPanel.hidden;
    return;
  }
  if (e.key === 'Escape') {
    els.chapterPanel.hidden = true;
    return;
  }
});

document.addEventListener('keyup', (e) => {
  if (e.code === 'Space') {
    e.preventDefault();
    pause();
  }
});

// Lose focus / tab away -> pause
window.addEventListener('blur', pause);
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

// Buttons (the "Load file" trigger is now a <label for="file-input">, no JS needed)
els.fileInput.addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (f) await loadFile(f);
  els.fileInput.value = ''; // allow re-loading the same file
});

$('btn-paste').addEventListener('click', () => {
  els.pasteArea.value = '';
  els.pasteDialog.showModal();
});
els.pasteDialog.addEventListener('close', async () => {
  if (els.pasteDialog.returnValue === 'ok' && els.pasteArea.value.trim()) {
    await loadText(els.pasteArea.value, 'pasted text');
  }
});

$('btn-url').addEventListener('click', () => {
  els.urlInput.value = '';
  els.urlDialog.showModal();
});
els.urlDialog.addEventListener('close', async () => {
  if (els.urlDialog.returnValue === 'ok' && els.urlInput.value.trim()) {
    await loadUrl(els.urlInput.value.trim());
  }
});

$('btn-chapters').addEventListener('click', () => {
  if (state.chapters) els.chapterPanel.hidden = !els.chapterPanel.hidden;
});
$('chapter-close').addEventListener('click', () => {
  els.chapterPanel.hidden = true;
});

$('btn-help').addEventListener('click', () => els.helpDialog.showModal());

// Click-to-edit WPM number.
function openWpmEdit() {
  pause();
  els.wpmInput.value = state.wpm;
  els.wpmDisplay.hidden = true;
  els.wpmInput.hidden = false;
  els.wpmInput.focus();
  els.wpmInput.select();
}
function closeWpmEdit(commit) {
  if (commit) {
    const n = parseInt(els.wpmInput.value, 10);
    if (Number.isFinite(n) && n > 0) setWpm(n);
  }
  els.wpmInput.hidden = true;
  els.wpmDisplay.hidden = false;
}
els.wpmDisplay.addEventListener('click', openWpmEdit);
els.wpmInput.addEventListener('blur',   () => closeWpmEdit(true));
els.wpmInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter')  { e.preventDefault(); closeWpmEdit(true); }
  if (e.key === 'Escape') { e.preventDefault(); closeWpmEdit(false); }
});

// ---------- Boot ----------
loadPrefs();
updateWpmDisplay();
if (tryRestoreLast()) {
  renderCurrent();
  updateStatus();
} else {
  els.hint.textContent = 'Load a file, paste text, or fetch a URL to begin';
}
