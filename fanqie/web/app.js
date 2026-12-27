/* 番茄阅读室前端：文字小说 + 短剧，独立于红果 web/app.js */
'use strict';

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'hg_web_token';
const FS_KEY = 'fq_reader_fs';
const THEME_KEY = 'fq_reader_theme';
const BOOK_PROGRESS_KEY = 'fq_book_progress';
const BOOK_HISTORY_KEY = 'fq_book_history';
const DRAMA_PROGRESS_KEY = 'fq_drama_progress';
const DRAMA_HISTORY_KEY = 'fq_drama_history';
const TRAY_KEY = 'fq_tray_hidden';
const TTS_SPEED_KEY = 'fq_tts_speed';
const TTS_AUTO_KEY = 'fq_tts_auto_next';
const BOOK_HISTORY_MAX = 60;
const DRAMA_HISTORY_MAX = 60;

let token = localStorage.getItem(TOKEN_KEY) || '';
const state = {
  mode: 'book',
  channel: null,
  items: [],
  offset: 0,
  hasMore: false,
  loading: false,
  book: null,
  chapters: [],
  chapterIndex: 0,
  chapterData: null,
  series: null,
  episodes: [],
  epIndex: 0,
};

function withToken(u) {
  if (!token) return u;
  return u + (u.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token);
}

async function api(path, params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  }
  const url = withToken('/fanqie' + path + (q.toString() ? '?' + q.toString() : ''));
  const r = await fetch(url);
  let data;
  try { data = await r.json(); }
  catch (_) { throw new Error('服务响应不是 JSON（HTTP ' + r.status + '）'); }
  if (!r.ok) {
    const err = new Error(data.error || 'HTTP ' + r.status);
    err.code = data.code;
    throw err;
  }
  return data;
}

async function apiPost(path, body) {
  const url = withToken('/fanqie' + path);
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  let data;
  try { data = await r.json(); }
  catch (_) { throw new Error('服务响应不是 JSON（HTTP ' + r.status + '）'); }
  if (!r.ok) {
    const err = new Error(data.error || 'HTTP ' + r.status);
    err.code = data.code;
    throw err;
  }
  return data;
}

let toastTimer = null;
function toast(msg) {
  $('toast').textContent = msg;
  $('toast').classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 2600);
}
function setLoading(on, text, inline) {
  const box = inline ? $('load-more-wrap') : $('loading-top');
  const label = $(inline ? 'loading-text' : 'loading-top-text');
  if (label) label.textContent = text || '正在加载…';
  if (inline) {
    $('load-more').classList.toggle('hidden', !!on);
    // 在按钮原位显示内联转圈
    let sp = $('inline-spinner');
    if (on) {
      if (!sp) {
        sp = document.createElement('span');
        sp.id = 'inline-spinner';
        sp.className = 'spinner';
        sp.style.marginRight = '8px';
        $('load-more-wrap').prepend(sp);
      }
    } else if (sp) sp.remove();
  } else {
    box.classList.toggle('hidden', !on);
  }
}

function showGate(msg) {
  $('token-gate').classList.remove('hidden');
  $('token-error').textContent = msg || '';
  $('token-input').focus();
}
function hideGate() { $('token-gate').classList.add('hidden'); }

function readMap(key) {
  try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; }
  catch (_) { return {}; }
}
function writeMap(key, m) {
  try { localStorage.setItem(key, JSON.stringify(m)); } catch (_) {}
}
function readList(key) {
  try { const a = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(a) ? a : []; }
  catch (_) { return []; }
}
function writeList(key, a) {
  try { localStorage.setItem(key, JSON.stringify(a)); } catch (_) {}
}
function fmtWhen(ts) {
  const d = Date.now() - Number(ts || 0);
  if (d < 60000) return '刚刚';
  if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
  if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
  return new Date(ts).toLocaleDateString();
}

/* ==================== HEIC 封面按需转换 ==================== */
const blobUrlCache = new Map();
let heicPromise = null;
function loadHeicLib() {
  if (heicPromise) return heicPromise;
  heicPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/fanqie/vendor/heic2any.min.js?v=20261227a';
    s.onload = () => resolve(window.heic2any);
    s.onerror = () => reject(new Error('HEIC 解码库加载失败'));
    document.head.appendChild(s);
  });
  return heicPromise;
}
function coverProxy(raw) {
  return withToken('/fanqie/image?url=' + encodeURIComponent(raw || ''));
}
function setCover(img, raw) {
  if (!raw) { img.removeAttribute('src'); return; }
  const cached = blobUrlCache.get(raw);
  if (cached) { img.src = cached; return; }
  img.dataset.raw = raw;
  img.dataset.converted = '';
  img.src = coverProxy(raw);
  img.onerror = async () => {
    if (!raw || img.dataset.converted === '1') return;
    img.dataset.converted = '1';
    try {
      const lib = await loadHeicLib();
      const r = await fetch(coverProxy(raw));
      const blob = await r.blob();
      const out = await lib({ blob, toType: 'image/jpeg', quality: 0.85 });
      const result = Array.isArray(out) ? out[0] : out;
      const url = URL.createObjectURL(result);
      blobUrlCache.set(raw, url);
      if (img.dataset.raw === raw) img.src = url;
    } catch (_) { /* 保留原状 */ }
  };
}

/* ==================== 频道与列表 ==================== */
const BOOK_CHANNELS = [
  { id: 'mall-0', title: '推荐书城', tabType: 0 },
  { id: 'mall-11', title: '经典', tabType: 11 },
  { id: 'mall-12', title: '知识', tabType: 12 },
  { id: 'mall-5', title: '听书', tabType: 5 },
  { id: 'book-history', title: '阅读历史' },
];
const DRAMA_CHANNELS = [
  { id: 'drama-短剧', title: '热门短剧', keyword: '短剧' },
  { id: 'drama-comic', title: '漫剧', kind: 'genre', genre: 'comic_series' },
  { id: 'drama-short', title: '真人剧', kind: 'genre', genre: 'short_play' },
  { id: 'drama-重生', title: '重生', keyword: '重生' },
  { id: 'drama-逆袭', title: '逆袭', keyword: '逆袭' },
  { id: 'drama-甜宠', title: '甜宠', keyword: '甜宠' },
  { id: 'drama-都市', title: '都市', keyword: '都市' },
  { id: 'drama-古装', title: '古装', keyword: '古装' },
  { id: 'drama-history', title: '观看历史' },
];

function renderChannels() {
  const list = state.mode === 'book' ? BOOK_CHANNELS : DRAMA_CHANNELS;
  if (state.channel && state.channel.kind === 'search') list.push({ id: 'search', title: '搜索结果', kind: 'search' });
  const nav = $('channels');
  nav.innerHTML = '';
  for (const c of list) {
    const b = document.createElement('button');
    b.className = 'channel' + (state.channel && state.channel.id === c.id ? ' active' : '');
    b.textContent = c.title;
    b.dataset.id = c.id;
    b.onclick = () => selectChannel(c);
    nav.appendChild(b);
  }
}

function selectChannel(c) {
  state.channel = c;
  state.items = [];
  state.offset = 0;
  state.hasMore = false;
  state.loading = false;
  $('grid').innerHTML = '';
  $('empty').classList.add('hidden');
  $('load-more-wrap').classList.add('hidden');
  $('section-title').textContent = c.title;
  $('section-meta').textContent = '';
  $('clear-history').classList.toggle('hidden', !String(c.id).endsWith('-history'));
  renderChannels();
  showBrowse();
  loadFirstPage();
}

async function loadFirstPage() {
  const c = state.channel;
  if (!c) return;
  if (String(c.id).endsWith('-history')) { renderHistory(); return; }
  setLoading(true, '正在加载…', false);
  try {
    let data;
    if (c.kind === 'search') {
      data = await api('/api/search', { kind: state.mode, q: c.keyword, offset: 0, count: 20 });
    } else if (c.kind === 'genre') {
      data = await api('/api/drama/list', { genre: c.genre, offset: 0, limit: 20 });
    } else if (c.tabType !== undefined) {
      data = await api('/api/mall', { tabType: c.tabType, offset: 0 });
    } else {
      data = await api('/api/search', { kind: 'drama', q: c.keyword, offset: 0, count: 20 });
    }
    state.items = data.items || [];
    state.offset = data.next_offset || (c.tabType !== undefined ? 20 : state.items.length);
    state.hasMore = !!data.has_more;
    renderGrid();
  } catch (e) {
    if (e.code === 'UNAUTHORIZED') showGate('需要访问口令，请重新输入');
    else toast('加载失败：' + e.message);
    $('empty').classList.remove('hidden');
  } finally { setLoading(false); }
}

async function loadMore() {
  if (state.loading || !state.hasMore) return;
  const c = state.channel;
  if (!c || String(c.id).endsWith('-history') || c.kind === 'search') return;
  state.loading = true;
  setLoading(true, '正在加载更多…', true);
  try {
    let data;
    if (c.tabType !== undefined) data = await api('/api/mall', { tabType: c.tabType, offset: state.offset });
    else if (c.kind === 'genre') {
      const seen = state.items.map((x) => x.series_id || x.bookId).filter(Boolean).join(',');
      data = await api('/api/drama/list', { genre: c.genre, offset: state.offset, limit: 20, seen });
    } else data = await api('/api/search', { kind: 'drama', q: c.keyword, offset: state.offset, count: 20 });
    const seen = new Set(state.items.map((x) => x.bookId || x.series_id));
    for (const it of (data.items || [])) {
      const id = it.bookId || it.series_id;
      if (!seen.has(id)) { seen.add(id); state.items.push(it); }
    }
    state.offset = data.next_offset || (c.tabType !== undefined ? state.offset + 20 : state.offset + 20);
    state.hasMore = !!data.has_more && (data.items || []).length > 0;
    renderGrid();
  } catch (e) { toast('加载更多失败：' + e.message); }
  finally { state.loading = false; setLoading(false, '', true); }
}

function renderGrid() {
  const grid = $('grid');
  grid.classList.remove('history-mode');
  grid.innerHTML = '';
  $('load-more-wrap').classList.toggle('hidden', !state.hasMore);
  $('empty').classList.toggle('hidden', state.items.length > 0);
  for (const it of state.items) {
    const card = document.createElement('div');
    card.className = 'card';
    const cover = document.createElement('div');
    cover.className = 'card-cover';
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    setCover(img, it.cover);
    cover.appendChild(img);
    if (state.mode === 'book' && it.serialCount) {
      const badge = document.createElement('span');
      badge.className = 'card-badge';
      badge.textContent = it.isFinished ? '完结' : (it.serialCount + '章');
      cover.appendChild(badge);
    } else if (state.mode === 'drama' && it.episode_cnt) {
      const badge = document.createElement('span');
      badge.className = 'card-badge';
      badge.textContent = it.episode_cnt + '集';
      cover.appendChild(badge);
    }
    const title = document.createElement('div');
    title.className = 'card-title';
    title.textContent = it.title || '未命名';
    const sub = document.createElement('div');
    sub.className = 'card-sub';
    if (state.mode === 'book') sub.textContent = [it.author, it.wordCount ? (it.wordCount / 10000).toFixed(0) + '万字' : ''].filter(Boolean).join(' · ');
    else sub.textContent = [it.copyright, it.sub_title].filter(Boolean).join(' · ');
    card.append(cover, title, sub);
    card.onclick = () => state.mode === 'book' ? openBook(it) : openSeries(it);
    grid.appendChild(card);
  }
}

function renderHistory() {
  const isBook = state.mode === 'book';
  const list = readList(isBook ? BOOK_HISTORY_KEY : DRAMA_HISTORY_KEY);
  $('grid').classList.add('history-mode');
  $('grid').innerHTML = '';
  $('load-more-wrap').classList.add('hidden');
  $('empty').classList.toggle('hidden', list.length > 0);
  for (const it of list) {
    const row = document.createElement('div');
    row.className = 'history-item';
    const cover = document.createElement('div');
    cover.className = 'history-cover';
    const img = document.createElement('img');
    setCover(img, it.cover);
    cover.appendChild(img);
    const body = document.createElement('div');
    body.className = 'history-body';
    const t = document.createElement('div');
    t.className = 'history-title';
    t.textContent = it.title || '未命名';
    const s = document.createElement('div');
    s.className = 'history-sub';
    s.textContent = isBook
      ? ('看到第 ' + ((it.index || 0) + 1) + ' 章' + (it.chapterTitle ? ' · ' + it.chapterTitle : ''))
      : ('看到第 ' + ((it.index || 0) + 1) + ' 集' + (it.episode_cnt ? ' / 共 ' + it.episode_cnt + ' 集' : ''));
    const w = document.createElement('div');
    w.className = 'history-when';
    w.textContent = fmtWhen(it.at);
    body.append(t, s, w);
    const actions = document.createElement('div');
    actions.className = 'history-actions';
    const go = document.createElement('button');
    go.className = 'ghost small history-play';
    go.textContent = '继续';
    go.onclick = (e) => {
      e.stopPropagation();
      isBook ? openBook(it, true) : openSeries(it, true);
    };
    const del = document.createElement('button');
    del.className = 'ghost small';
    del.textContent = '移除';
    del.onclick = (e) => {
      e.stopPropagation();
      writeList(isBook ? BOOK_HISTORY_KEY : DRAMA_HISTORY_KEY,
        readList(isBook ? BOOK_HISTORY_KEY : DRAMA_HISTORY_KEY).filter((x) => (x.bookId || x.series_id) !== (it.bookId || it.series_id)));
      renderHistory();
    };
    actions.append(go, del);
    row.append(cover, body, actions);
    row.onclick = () => isBook ? openBook(it, true) : openSeries(it, true);
    $('grid').appendChild(row);
  }
}

function recordHistory(isBook, item) {
  const key = isBook ? BOOK_HISTORY_KEY : DRAMA_HISTORY_KEY;
  const id = item.bookId || item.series_id;
  const list = readList(key).filter((x) => (x.bookId || x.series_id) !== id);
  list.unshift(Object.assign({}, item, { at: Date.now() }));
  writeList(key, list.slice(0, isBook ? BOOK_HISTORY_MAX : DRAMA_HISTORY_MAX));
}

function showBrowse() {
  ttsDestroySession();
  document.body.classList.remove('reader-open', 'hg-player-mode');
  pauseVideo();
  exitPlayerFullscreen();
  $('browse-view').classList.remove('hidden');
  $('reader-view').classList.add('hidden');
  $('player-view').classList.add('hidden');
}

function setMode(mode) {
  if (state.mode === mode) return;
  state.mode = mode;
  document.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $('search-input').placeholder = mode === 'book' ? '搜书名、作者…' : '搜短剧名、题材…';
  selectChannel(mode === 'book' ? BOOK_CHANNELS[0] : DRAMA_CHANNELS[0]);
}

/* ==================== 文字阅读 ==================== */
function applyReaderSettings() {
  const fs = Number(localStorage.getItem(FS_KEY) || 1);
  document.documentElement.style.setProperty('--fs', String(fs));
  const theme = localStorage.getItem(THEME_KEY) || 'dark';
  document.body.classList.remove('reader-light', 'reader-sepia');
  if (theme === 'light') document.body.classList.add('reader-light');
  if (theme === 'sepia') document.body.classList.add('reader-sepia');
}

async function openBook(item, resume) {
  ttsDestroySession();
  document.body.classList.remove('hg-player-mode');
  document.body.classList.add('reader-open');
  state.book = item;
  state.chapterData = null;
  $('browse-view').classList.add('hidden');
  $('player-view').classList.add('hidden');
  $('reader-view').classList.remove('hidden');
  $('reader-book-title').textContent = item.title || '';
  $('catalog-drawer').classList.add('hidden');
  $('reader-text').innerHTML = '';
  setLoading(true, '正在加载目录…', false);
  try {
    const data = await api('/api/catalog', { bookId: item.bookId });
    state.chapters = data.chapters || [];
    if (data.book) state.book = Object.assign({}, state.book, data.book);
    const prog = readMap(BOOK_PROGRESS_KEY)[item.bookId];
    let idx = (resume && prog) ? Math.max(0, Math.min(prog.index || 0, state.chapters.length - 1)) : 0;
    if (!state.chapters.length) { toast('暂无章节'); return; }
    renderCatalog();
    loadChapter(idx, resume ? prog : null);
  } catch (e) {
    toast('目录加载失败：' + e.message);
  } finally { setLoading(false); }
}

function renderCatalog() {
  const box = $('catalog-list');
  box.innerHTML = '';
  for (let i = 0; i < state.chapters.length; i++) {
    const ch = state.chapters[i];
    const b = document.createElement('button');
    b.className = 'catalog-item' + (i === state.chapterIndex ? ' active' : '');
    b.textContent = ch.title || ('第 ' + (i + 1) + ' 章');
    b.onclick = () => { $('catalog-drawer').classList.add('hidden'); loadChapter(i); };
    box.appendChild(b);
  }
}

async function loadChapter(index, prog, opts) {
  if (!state.book || index < 0 || index >= state.chapters.length) return;
  const fromTts = !!(opts && opts.fromTts);
  if (!fromTts) ttsManualStop();
  state.chapterIndex = index;
  const ch = state.chapters[index];
  $('reader-chapter-title').textContent = ch.title || ('第 ' + (index + 1) + ' 章');
  $('reader-progress').textContent = (index + 1) + ' / ' + state.chapters.length;
  $('reader-prev').disabled = index <= 0;
  $('reader-next').disabled = index >= state.chapters.length - 1;
  document.querySelectorAll('.catalog-item').forEach((el, i) => el.classList.toggle('active', i === index));
  if (!fromTts) setLoading(true, '正在加载正文…', false);
  let ok = false;
  try {
    const data = await api('/api/chapter', { bookId: state.book.bookId, itemId: ch.itemId });
    state.chapterData = Object.assign({ itemId: ch.itemId }, data);
    const box = $('reader-text');
    box.innerHTML = '';
    const ps = data.paragraphs || [];
    for (let i = 0; i < ps.length; i++) {
      const el = document.createElement('p');
      el.textContent = ps[i];
      el.dataset.pi = String(i);
      box.appendChild(el);
    }
    if (!ps.length) box.innerHTML = '<p class="muted">本章暂无正文或需要登录后查看</p>';
    const m = readMap(BOOK_PROGRESS_KEY);
    m[state.book.bookId] = { index, at: Date.now(), chapterTitle: ch.title };
    writeMap(BOOK_PROGRESS_KEY, m);
    recordHistory(true, {
      bookId: state.book.bookId, title: state.book.title,
      cover: state.book.cover, author: state.book.author,
      index, chapterTitle: ch.title,
    });
    ok = true;
  } catch (e) {
    toast('正文加载失败：' + e.message);
  } finally { if (!fromTts) setLoading(false); }
  if (ok && fromTts) {
    ttsUpdateMediaMetadata(index);
    ttsRefreshUi();
  }
  // 静默预载下一章，减少翻章等待
  if (index + 1 < state.chapters.length) {
    const next = state.chapters[index + 1];
    api('/api/chapter', { bookId: state.book.bookId, itemId: next.itemId }).catch(() => {});
  }
  void prog;
}

/* ==================== 听书（服务端神经 TTS + 浏览器朗读兜底） ==================== */
const ttsAudio = new Audio();
ttsAudio.preload = 'auto';
let ttsZhVoice = null;
let ttsAudioUnlocked = false;
let ttsUnlockBusy = false;
const TTS_SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

/** 在用户点击的同步调用栈里解锁 <audio>，避免 iOS 上异步取到音频后 play() 被拦截 */
function ttsUnlockAudio() {
  if (ttsAudioUnlocked) return;
  ttsAudioUnlocked = true;
  ttsUnlockBusy = true;
  setTimeout(() => { ttsUnlockBusy = false; }, 350);
  try {
    ttsAudio.src = TTS_SILENT_WAV;
    const p = ttsAudio.play();
    if (p && p.then) {
      p.then(() => { try { if (tts.phase === 'idle') ttsAudio.pause(); } catch (_) {} }).catch(() => {});
    }
  } catch (_) {}
}

const tts = {
  phase: 'idle', // idle | loading | playing | paused
  mode: 'server', // server | browser
  forceBrowser: false,
  chapterIndex: -1,
  plan: null,
  partIdx: 0,
  segs: [],
  currentPi: -1,
  currentBlobKey: '',
  speed: 1,
  autoNext: true,
  reqSeq: 0,
  plans: new Map(), // bookId:itemId -> plan
  blobs: new Map(), // partKey -> {url, segs}
  blobOrder: [],
  inflightParts: new Map(),
  nextPrefetch: null,
  statusText: '',
  browser: { seq: 0, idx: 0, paras: [] },
};

function ttsSetStatus(text) {
  tts.statusText = text || '';
  const el = $('tts-status');
  if (el) el.textContent = tts.phase === 'idle' ? '点击「听书」开始朗读' : (tts.statusText || '');
}

function ttsRefreshUi() {
  const b = $('tts-play');
  if (!b) return;
  if (tts.phase === 'playing') b.textContent = '⏸ 暂停';
  else if (tts.phase === 'loading') b.textContent = '⏳ 准备中';
  else if (tts.phase === 'paused') b.textContent = '▶ 继续';
  else b.textContent = '▶ 听书';
  $('tts-stop').classList.toggle('hidden', tts.phase === 'idle');
  $('reader-text').classList.toggle('tts-clickable', tts.phase !== 'idle');
  const el = $('tts-status');
  if (el) el.textContent = tts.phase === 'idle' ? '点击「听书」开始朗读' : (tts.statusText || '');
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.playbackState = tts.phase === 'playing' ? 'playing'
        : tts.phase === 'paused' ? 'paused' : 'none';
    } catch (_) {}
  }
}

function ttsPartKey(plan, partIdx) {
  return [state.book ? state.book.bookId : '', plan.itemId, plan.v, partIdx].join('|');
}

function ttsStoreBlob(key, data) {
  tts.blobs.set(key, data);
  tts.blobOrder = tts.blobOrder.filter((k) => k !== key);
  tts.blobOrder.push(key);
  while (tts.blobOrder.length > 14) {
    const oldest = tts.blobOrder[0];
    if (oldest === tts.currentBlobKey) { tts.blobOrder.push(tts.blobOrder.shift()); continue; }
    tts.blobOrder.shift();
    const d = tts.blobs.get(oldest);
    tts.blobs.delete(oldest);
    if (d) { try { URL.revokeObjectURL(d.url); } catch (_) {} }
  }
}

async function ttsFetchPlan(itemId, fresh) {
  const key = (state.book ? state.book.bookId : '') + ':' + itemId;
  if (!fresh && tts.plans.has(key)) return tts.plans.get(key);
  const plan = await api('/api/tts/plan', { bookId: state.book.bookId, itemId });
  tts.plans.set(key, plan);
  return plan;
}

function ttsFetchPart(plan, partIdx) {
  const key = ttsPartKey(plan, partIdx);
  if (tts.blobs.has(key)) return Promise.resolve(tts.blobs.get(key));
  if (tts.inflightParts.has(key)) return tts.inflightParts.get(key);
  const p = (async () => {
    const q = new URLSearchParams({
      bookId: String(state.book.bookId),
      itemId: String(plan.itemId),
      part: String(partIdx),
      v: String(plan.v),
    });
    const r = await fetch(withToken('/fanqie/api/tts/audio?' + q.toString()));
    if (!r.ok) {
      let data = null;
      try { data = await r.json(); } catch (_) {}
      const err = new Error((data && data.error) || ('HTTP ' + r.status));
      err.code = data && data.code;
      throw err;
    }
    const hdr = r.headers.get('X-TTS-Segments') || '';
    let segs = [];
    try {
      const bin = atob(hdr);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      segs = JSON.parse(new TextDecoder('utf-8').decode(bytes));
    } catch (_) {}
    const blob = await r.blob();
    const data = { url: URL.createObjectURL(blob), segs };
    ttsStoreBlob(key, data);
    return data;
  })();
  tts.inflightParts.set(key, p);
  p.finally(() => { if (tts.inflightParts.get(key) === p) tts.inflightParts.delete(key); }).catch(() => {});
  return p;
}

function ttsPickBrowserVoice() {
  if (!('speechSynthesis' in window)) return null;
  if (ttsZhVoice) return ttsZhVoice;
  let vs = [];
  try { vs = speechSynthesis.getVoices() || []; } catch (_) {}
  const zh = vs.filter((v) => /^(zh|cmn)/i.test(v.lang || '')
    || /Chinese|中文|普通话|Tingting|Xiaoxiao|Yunxi|Huihui|Yaoyao/i.test(v.name || ''));
  if (!zh.length) return null;
  ttsZhVoice = zh.find((v) => /Tingting|Xiaoxiao|Huihui|Yaoyao|女|Female/i.test(v.name || '')) || zh[0];
  return ttsZhVoice;
}

function clearTtsHighlight() {
  const box = $('reader-text');
  if (box) box.querySelectorAll('p.tts-reading').forEach((el) => el.classList.remove('tts-reading'));
  tts.currentPi = -1;
}

function ttsHighlightPara(pi) {
  if (tts.currentPi === pi) return;
  const box = $('reader-text');
  if (!box) return;
  box.querySelectorAll('p.tts-reading').forEach((el) => el.classList.remove('tts-reading'));
  const el = box.querySelector('p[data-pi="' + pi + '"]');
  tts.currentPi = pi;
  if (el) {
    el.classList.add('tts-reading');
    if (tts.phase === 'playing') {
      try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) {}
    }
  }
}

function ttsUpdateMediaMetadata(index) {
  if (!('mediaSession' in navigator)) return;
  const idx = index != null ? index : (tts.chapterIndex >= 0 ? tts.chapterIndex : state.chapterIndex);
  const ch = state.chapters[idx] || {};
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: ch.title || '听书',
      artist: (state.book && state.book.title) || '番茄小说',
      album: (state.book && state.book.author) || '番茄听书',
    });
  } catch (_) {}
}

function ttsMediaHandlers() {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.setActionHandler('play', () => {
      if (tts.phase === 'paused') ttsResume();
      else if (tts.phase === 'idle') ttsStartOrToggle();
    });
    navigator.mediaSession.setActionHandler('pause', () => ttsPause());
    navigator.mediaSession.setActionHandler('nexttrack', () => ttsChapterStep(1));
    navigator.mediaSession.setActionHandler('previoustrack', () => ttsChapterStep(-1));
  } catch (_) {}
}

function ttsUpdateNarratorSelect(plan) {
  const sel = $('tts-narrator');
  if (!sel || !plan) return;
  if (sel.dataset.ready !== '1') {
    sel.innerHTML = '';
    for (const v of (plan.voices || [])) {
      const o = document.createElement('option');
      o.value = v.id;
      o.textContent = '旁白：' + v.name + '·' + v.gender;
      sel.appendChild(o);
    }
    sel.dataset.ready = '1';
  }
  sel.value = plan.narrator || '';
}

function ttsStopPlayback(resetMode) {
  tts.reqSeq++;
  tts.browser.seq++;
  tts.phase = 'idle';
  try { ttsAudio.pause(); } catch (_) {}
  try {
    if (tts.mode === 'server') {
      ttsAudio.removeAttribute('src');
      ttsAudio.load();
    }
  } catch (_) {}
  try { speechSynthesis.cancel(); } catch (_) {}
  tts.segs = [];
  tts.currentBlobKey = '';
  ttsSetStatus('');
  clearTtsHighlight();
  if (resetMode) {
    tts.forceBrowser = false;
    tts.mode = 'server';
    tts.plan = null;
    tts.partIdx = 0;
  }
  ttsRefreshUi();
}

/** 手动翻章 / 返回列表时调用：停止朗读并清空当前章播放状态（保留音色与 blob 缓存） */
function ttsManualStop() {
  ttsStopPlayback(true);
  tts.nextPrefetch = null;
}

/** 离开阅读页 / 换书：彻底清空听书会话并释放 blob 地址 */
function ttsDestroySession() {
  ttsStopPlayback(true);
  for (const d of tts.blobs.values()) {
    try { URL.revokeObjectURL(d.url); } catch (_) {}
  }
  tts.blobs.clear();
  tts.blobOrder = [];
  tts.inflightParts.clear();
  tts.plans.clear();
  tts.nextPrefetch = null;
  tts.chapterIndex = -1;
  const sel = $('tts-narrator');
  if (sel) {
    sel.dataset.ready = '';
    sel.innerHTML = '<option value="">旁白：默认</option>';
    sel.value = '';
  }
  if ('mediaSession' in navigator) {
    try { navigator.mediaSession.metadata = null; } catch (_) {}
  }
}

function ttsStartOrToggle() {
  if (!state.book || !state.chapterData) return;
  if (tts.phase === 'playing' || tts.phase === 'loading') { ttsPause(); return; }
  if (tts.phase === 'paused') { ttsResume(); return; }
  ttsUnlockAudio();
  ttsPlayChapter(state.chapterIndex, {});
}

function ttsPause() {
  if (tts.phase !== 'playing' && tts.phase !== 'loading') return;
  if (tts.mode === 'server') {
    tts.phase = 'paused';
    try { ttsAudio.pause(); } catch (_) {}
  } else {
    tts.phase = 'paused';
    try { speechSynthesis.pause(); } catch (_) {}
  }
  ttsSetStatus('已暂停');
  ttsRefreshUi();
}

function ttsResume() {
  if (tts.phase !== 'paused') return;
  if (tts.mode === 'server') {
    tts.phase = 'loading';
    ttsSetStatus('正在继续…');
    ttsRefreshUi();
    const pr = ttsAudio.play();
    if (pr && pr.catch) pr.catch(() => { tts.phase = 'paused'; ttsSetStatus('请再点一次继续'); ttsRefreshUi(); });
  } else {
    tts.phase = 'playing';
    try { speechSynthesis.resume(); } catch (_) {}
    ttsSetStatus('浏览器朗读中（离线音色）');
    ttsRefreshUi();
  }
}

async function ttsPlayChapter(idx, opts) {
  opts = opts || {};
  if (!state.book || idx < 0 || idx >= state.chapters.length) return;
  const seq = ++tts.reqSeq;
  tts.chapterIndex = idx;
  if (tts.forceBrowser) { ttsBrowserStart(opts.para || 0); return; }
  tts.mode = 'server';
  tts.phase = 'loading';
  ttsSetStatus('正在合成语音…');
  ttsRefreshUi();
  try {
    const itemId = state.chapters[idx].itemId;
    const plan = await ttsFetchPlan(itemId, !!opts.freshPlan);
    if (seq !== tts.reqSeq) return;
    tts.plan = plan;
    ttsUpdateNarratorSelect(plan);
    let partIdx = opts.partIdx != null ? Number(opts.partIdx) : 0;
    let seekPara = opts.para != null ? Number(opts.para) : null;
    if (seekPara != null) {
      const found = plan.parts.find((p) => p.paras.includes(seekPara));
      if (found) partIdx = found.i; else seekPara = null;
    }
    const part = await ttsFetchPart(plan, partIdx);
    if (seq !== tts.reqSeq) return;
    ttsAttachPart(plan, partIdx, part, { seekPara });
    ttsPrefetchAround(idx, plan, partIdx);
  } catch (e) {
    if (seq !== tts.reqSeq) return;
    if (e && e.code === 'TTS_VERSION' && !opts.retried) {
      tts.plans.delete(state.book.bookId + ':' + state.chapters[idx].itemId);
      return ttsPlayChapter(idx, Object.assign({}, opts, { retried: true, freshPlan: true }));
    }
    ttsFallbackToBrowser(idx, opts.para != null ? Number(opts.para) : 0, e);
  }
}

function ttsAttachPart(plan, partIdx, part, opts) {
  opts = opts || {};
  tts.plan = plan;
  tts.partIdx = partIdx;
  tts.segs = part.segs || [];
  tts.currentBlobKey = ttsPartKey(plan, partIdx);
  const keepPaused = tts.phase === 'paused';
  tts.phase = keepPaused ? 'paused' : 'loading';
  ttsUnlockBusy = false; // 真正的朗读音频开始播放，不再拦截 playing 事件
  try { ttsAudio.pause(); } catch (_) {}
  ttsAudio.src = part.url;
  ttsAudio.playbackRate = tts.speed;
  ttsAudio.defaultPlaybackRate = tts.speed;
  let seekTo = 0;
  if (opts.seekPara != null) {
    const sg = tts.segs.find((s) => s.p === opts.seekPara)
      || tts.segs.find((s) => s.p >= opts.seekPara) || tts.segs[0];
    if (sg) seekTo = Math.max(0, sg.s || 0);
  }
  const preSeek = () => { try { if (seekTo > 0) ttsAudio.currentTime = seekTo; } catch (_) {} };
  ttsAudio.onloadedmetadata = preSeek;
  if (ttsAudio.readyState >= 1) preSeek();
  ttsUpdateMediaMetadata(tts.chapterIndex);
  if (keepPaused) {
    ttsSetStatus('已暂停');
    ttsRefreshUi();
    return;
  }
  tts.phase = 'loading';
  ttsSetStatus('正在缓冲…');
  ttsRefreshUi();
  const pr = ttsAudio.play();
  if (pr && pr.catch) {
    pr.catch((err) => {
      if (tts.phase === 'idle') return;
      if (err && err.name === 'NotAllowedError') {
        tts.phase = 'paused';
        ttsSetStatus('浏览器拦截了自动播放，请点「继续」');
        ttsRefreshUi();
      } else if (err && err.name !== 'AbortError') {
        ttsSetStatus('音频播放失败：' + ((err && err.message) || '未知错误'));
        ttsRefreshUi();
      }
    });
  }
}

function ttsPrefetchAround(idx, plan, partIdx) {
  if (plan.parts.length > partIdx + 1) {
    ttsFetchPart(plan, partIdx + 1).catch(() => {});
  }
  if (plan.parts.length - 1 - partIdx <= 1 && tts.autoNext && idx + 1 < state.chapters.length) {
    const nextItem = state.chapters[idx + 1].itemId;
    if (tts.nextPrefetch && tts.nextPrefetch.itemId === nextItem) return;
    tts.nextPrefetch = { itemId: nextItem };
    ttsFetchPlan(nextItem).then((np) => ttsFetchPart(np, 0)).catch(() => {
      if (tts.nextPrefetch && tts.nextPrefetch.itemId === nextItem) tts.nextPrefetch = null;
    });
  }
}

function ttsFallbackToBrowser(idx, startPara, err) {
  if (tts.phase === 'idle') return;
  tts.forceBrowser = true;
  tts.mode = 'browser';
  tts.chapterIndex = idx;
  const msg = err && err.message ? err.message : '服务端语音不可用';
  toast('在线语音不可用，已切换为浏览器朗读（' + msg + '）');
  ttsBrowserStart(startPara || 0);
}

/* ---------- 浏览器朗读兜底 ---------- */
function ttsBrowserStart(startPara) {
  const paras = (state.chapterData && state.chapterData.paragraphs) || [];
  if (!paras.length) {
    tts.phase = 'idle';
    ttsSetStatus('');
    ttsRefreshUi();
    return;
  }
  if (!('speechSynthesis' in window)) {
    toast('当前浏览器不支持语音朗读');
    tts.phase = 'idle';
    ttsRefreshUi();
    return;
  }
  tts.mode = 'browser';
  tts.phase = 'playing';
  tts.browser.paras = paras;
  const seq = ++tts.browser.seq;
  ttsSetStatus('浏览器朗读中（离线音色）');
  ttsRefreshUi();
  ttsUpdateMediaMetadata(tts.chapterIndex);
  ttsBrowserSpeak(Math.max(0, Math.min(paras.length - 1, Number(startPara) || 0)), seq);
}

function ttsBrowserSpeak(i, seq) {
  if (seq !== tts.browser.seq || tts.phase === 'idle' || tts.mode !== 'browser') return;
  const paras = tts.browser.paras;
  if (i >= paras.length) { ttsBrowserChapterEnd(seq); return; }
  const text = String(paras[i] || '').trim();
  if (!text || !/[\u4e00-\u9fa5A-Za-z0-9]/.test(text)) { ttsBrowserSpeak(i + 1, seq); return; }
  tts.browser.idx = i;
  ttsHighlightPara(i);
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'zh-CN';
  u.rate = Math.max(0.5, Math.min(2, tts.speed));
  const voice = ttsPickBrowserVoice();
  if (voice) u.voice = voice;
  u.onend = () => {
    if (seq !== tts.browser.seq) return;
    if (tts.phase === 'playing' && tts.mode === 'browser') ttsBrowserSpeak(i + 1, seq);
  };
  u.onerror = (ev) => {
    if (seq !== tts.browser.seq) return;
    const er = ev && ev.error;
    if (er === 'interrupted' || er === 'canceled') return;
    if (tts.phase === 'playing') ttsBrowserSpeak(i + 1, seq);
  };
  try { speechSynthesis.cancel(); } catch (_) {}
  setTimeout(() => {
    if (seq !== tts.browser.seq || tts.phase !== 'playing') return;
    try { speechSynthesis.speak(u); } catch (_) {}
  }, 30);
}

async function ttsBrowserChapterEnd(seq) {
  if (seq !== tts.browser.seq) return;
  if (tts.autoNext && state.chapterIndex + 1 < state.chapters.length) {
    const nextIdx = state.chapterIndex + 1;
    tts.phase = 'loading';
    ttsSetStatus('正在准备下一章…');
    ttsRefreshUi();
    await loadChapter(nextIdx, null, { fromTts: true });
    if (tts.phase === 'idle' || seq !== tts.browser.seq) return;
    tts.chapterIndex = nextIdx;
    ttsBrowserStart(0);
  } else {
    const last = tts.autoNext;
    tts.phase = 'idle';
    ttsSetStatus('');
    clearTtsHighlight();
    ttsRefreshUi();
    toast(last ? '已读到最后一章' : '本章读完');
  }
}

/* ---------- 章节衔接 / 段落跳转 / 锁屏控制 ---------- */
async function ttsOnPartEnded() {
  const plan = tts.plan;
  if (!plan || tts.phase === 'idle') return;
  const nextPart = tts.partIdx + 1;
  if (nextPart < plan.parts.length) {
    const seq = tts.reqSeq;
    tts.phase = 'loading';
    ttsSetStatus('正在加载下一段…');
    ttsRefreshUi();
    try {
      const part = await ttsFetchPart(plan, nextPart);
      if (seq !== tts.reqSeq || tts.phase === 'idle') return;
      ttsAttachPart(plan, nextPart, part, {});
      ttsPrefetchAround(tts.chapterIndex, plan, nextPart);
    } catch (e) {
      if (seq !== tts.reqSeq) return;
      if (e && e.code === 'TTS_VERSION') { ttsRestartFromCurrentPara(); return; }
      ttsFallbackToBrowser(tts.chapterIndex, Math.max(0, tts.currentPi + 1), e);
    }
    return;
  }
  if (tts.autoNext && state.chapterIndex + 1 < state.chapters.length) {
    ttsAdvanceChapter();
  } else {
    const last = tts.autoNext;
    tts.phase = 'idle';
    ttsSetStatus('');
    clearTtsHighlight();
    ttsRefreshUi();
    toast(last ? '已读到最后一章' : '本章读完');
  }
}

async function ttsAdvanceChapter() {
  const nextIdx = state.chapterIndex + 1;
  if (nextIdx >= state.chapters.length) return;
  const seq = ++tts.reqSeq;
  tts.phase = 'loading';
  ttsSetStatus('正在准备下一章…');
  ttsRefreshUi();
  await loadChapter(nextIdx, null, { fromTts: true });
  if (seq !== tts.reqSeq || tts.phase === 'idle') return;
  if (state.chapterIndex !== nextIdx || !state.chapterData) {
    tts.phase = 'idle';
    ttsSetStatus('');
    ttsRefreshUi();
    return;
  }
  tts.chapterIndex = nextIdx;
  ttsPlayChapter(nextIdx, {});
}

async function ttsChapterStep(delta) {
  if (tts.phase === 'idle') return;
  const base = tts.chapterIndex >= 0 ? tts.chapterIndex : state.chapterIndex;
  const idx = base + delta;
  if (idx < 0 || idx >= state.chapters.length) return;
  const forceBrowser = tts.forceBrowser;
  const seq = ++tts.reqSeq;
  tts.browser.seq++;
  try { ttsAudio.pause(); } catch (_) {}
  try { speechSynthesis.cancel(); } catch (_) {}
  tts.phase = 'loading';
  ttsSetStatus('正在切换章节…');
  ttsRefreshUi();
  await loadChapter(idx, null, { fromTts: true });
  if (seq !== tts.reqSeq || tts.phase === 'idle') return;
  if (state.chapterIndex !== idx) return;
  tts.chapterIndex = idx;
  if (forceBrowser || tts.forceBrowser) ttsBrowserStart(0);
  else ttsPlayChapter(idx, {});
}

function ttsJumpToPara(pi) {
  if (tts.phase === 'idle') return;
  if (tts.mode === 'browser') { ttsBrowserStart(pi); return; }
  const plan = tts.plan;
  if (!plan) return;
  const here = tts.segs.find((s) => s.p === pi) || tts.segs.find((s) => s.p >= pi);
  const hitPart = plan.parts.find((p) => p.paras.includes(pi)) || (here ? { i: tts.partIdx } : null);
  if (!hitPart) return;
  if (hitPart.i === tts.partIdx && here) {
    try { ttsAudio.currentTime = Math.max(0, here.s); } catch (_) {}
    ttsHighlightPara(here.p);
    tts.phase = 'playing';
    ttsSetStatus('朗读中');
    ttsRefreshUi();
    const pr = ttsAudio.play();
    if (pr && pr.catch) pr.catch(() => {});
    return;
  }
  const seq = ++tts.reqSeq;
  tts.phase = 'loading';
  ttsSetStatus('正在跳转到该段…');
  ttsRefreshUi();
  try { ttsAudio.pause(); } catch (_) {}
  ttsFetchPart(plan, hitPart.i).then((part) => {
    if (seq !== tts.reqSeq || tts.phase === 'idle') return;
    ttsAttachPart(plan, hitPart.i, part, { seekPara: pi });
    ttsPrefetchAround(tts.chapterIndex, plan, hitPart.i);
  }).catch((e) => {
    if (seq !== tts.reqSeq) return;
    if (e && e.code === 'TTS_VERSION') { ttsRestartFromCurrentPara(pi); return; }
    ttsFallbackToBrowser(tts.chapterIndex, pi, e);
  });
}

/** 音色映射被其它请求更新导致计划版本变化时，从当前（或指定）段落重新开始 */
function ttsRestartFromCurrentPara(para) {
  if (!state.book || tts.phase === 'idle') return;
  const pi = para != null ? para : Math.max(0, tts.currentPi);
  const ch = state.chapters[state.chapterIndex];
  if (!ch) return;
  tts.plans.delete(state.book.bookId + ':' + ch.itemId);
  tts.nextPrefetch = null;
  tts.chapterIndex = state.chapterIndex;
  ttsPlayChapter(state.chapterIndex, { para: pi, freshPlan: true });
}

/* ---------- 音色修改（旁白 / 角色） ---------- */
async function ttsApplyVoiceChange(patch) {
  if (!state.book) return false;
  const bookId = state.book.bookId;
  const resumePi = tts.currentPi >= 0 ? tts.currentPi : 0;
  const wasActive = tts.phase !== 'idle';
  try {
    await apiPost('/api/tts/roles', Object.assign({ bookId }, patch));
  } catch (e) {
    toast('保存音色失败：' + e.message);
    return false;
  }
  tts.plans.clear();
  tts.nextPrefetch = null;
  toast('音色已更新');
  const sel = $('tts-narrator');
  if (sel && patch.narrator && sel.dataset.ready === '1') sel.value = patch.narrator;
  if (wasActive) {
    tts.reqSeq++;
    tts.browser.seq++;
    tts.phase = 'loading';
    try { ttsAudio.pause(); } catch (_) {}
    try { speechSynthesis.cancel(); } catch (_) {}
    ttsSetStatus('正在按新音色重新合成…');
    ttsRefreshUi();
    tts.chapterIndex = state.chapterIndex;
    ttsPlayChapter(state.chapterIndex, { para: resumePi, freshPlan: true });
  }
  return true;
}

let ttsRoleCtx = null;

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function ttsVoiceOptionsHtml(voices, selected) {
  return (voices || []).map((v) => {
    const id = escapeHtml(v.id);
    const label = escapeHtml(v.name + '（' + v.gender + '）· ' + String(v.desc || '').split('，')[0]);
    return '<option value="' + id + '"' + (v.id === selected ? ' selected' : '') + '>' + label + '</option>';
  }).join('');
}

function ttsRenderRolesPanel() {
  const ctx = ttsRoleCtx;
  if (!ctx) return;
  const voices = ctx.voices || [];
  const data = ctx.data || {};
  const plan = ctx.plan || {};
  const rows = [];
  rows.push('<div class="tts-role-row"><div class="tts-role-name">旁白<small>整章叙述</small></div>'
    + '<select class="tts-role-voice" data-kind="narrator">'
    + ttsVoiceOptionsHtml(voices, plan.narrator || data.narrator) + '</select></div>');
  rows.push('<div class="tts-role-row"><div class="tts-role-name">未识别说话人的对白<small>轮换首音色</small></div>'
    + '<select class="tts-role-voice" data-kind="anon">'
    + ttsVoiceOptionsHtml(voices, data.anon || plan.anon) + '</select></div>');
  const roles = plan.roles || [];
  if (!roles.length) {
    rows.push('<div class="tts-role-empty">本章没有识别到明确角色名（如“林舟道：…”）。对白会自动在多个音色间轮换，听起来仍是不同的人在说话。角色识别为自动推断，标注规整的对白会识别得更准。</div>');
  } else {
    for (const r of roles) {
      const name = escapeHtml(r.name);
      rows.push('<div class="tts-role-row"><div class="tts-role-name">' + name + '</div>'
        + '<select class="tts-role-voice" data-kind="role" data-role="' + name + '">'
        + ttsVoiceOptionsHtml(voices, r.voice) + '</select></div>');
    }
  }
  $('tts-roles-list').innerHTML = rows.join('');
}

async function ttsOpenRolesPanel() {
  if (!state.book || !state.chapterData) return;
  const itemId = state.chapterData.itemId
    || (state.chapters[state.chapterIndex] && state.chapters[state.chapterIndex].itemId);
  if (!itemId) return;
  try {
    const plan = await ttsFetchPlan(itemId);
    const data = await api('/api/tts/roles', { bookId: state.book.bookId });
    ttsRoleCtx = { plan, data, voices: plan.voices || data.voices || [] };
    ttsRenderRolesPanel();
    $('tts-roles-mask').classList.remove('hidden');
  } catch (e) {
    toast('加载角色音色失败：' + e.message);
  }
}

async function ttsSaveRolesPanel() {
  const ctx = ttsRoleCtx;
  if (!ctx) return;
  const payload = { roles: {} };
  $('tts-roles-list').querySelectorAll('select.tts-role-voice').forEach((sel) => {
    const kind = sel.dataset.kind;
    if (kind === 'narrator') payload.narrator = sel.value;
    else if (kind === 'anon') payload.anon = sel.value;
    else if (kind === 'role') payload.roles[sel.dataset.role] = sel.value;
  });
  const ok = await ttsApplyVoiceChange(payload);
  if (ok) {
    $('tts-roles-mask').classList.add('hidden');
    if (ctx.plan) ctx.plan.narrator = payload.narrator;
  }
}

function bindTts() {
  const sp = parseFloat(localStorage.getItem(TTS_SPEED_KEY));
  tts.speed = Number.isFinite(sp) && sp >= 0.5 && sp <= 3 ? sp : 1;
  const speedSel = $('tts-speed');
  if (speedSel) {
    const has = Array.from(speedSel.options).some((o) => Number(o.value) === tts.speed);
    if (!has) tts.speed = 1;
    speedSel.value = String(tts.speed);
  }
  tts.autoNext = localStorage.getItem(TTS_AUTO_KEY) !== '0';
  $('tts-auto-next').checked = tts.autoNext;

  $('tts-play').onclick = ttsStartOrToggle;
  $('tts-stop').onclick = () => ttsStopPlayback(true);
  $('tts-speed').onchange = () => {
    const v = Number($('tts-speed').value) || 1;
    tts.speed = v;
    try { localStorage.setItem(TTS_SPEED_KEY, String(v)); } catch (_) {}
    ttsAudio.playbackRate = v;
    ttsAudio.defaultPlaybackRate = v;
    if (tts.mode === 'browser' && tts.phase === 'playing') ttsBrowserStart(tts.browser.idx);
  };
  $('tts-auto-next').onchange = () => {
    tts.autoNext = $('tts-auto-next').checked;
    try { localStorage.setItem(TTS_AUTO_KEY, tts.autoNext ? '1' : '0'); } catch (_) {}
  };
  $('tts-narrator').onchange = async () => {
    const v = $('tts-narrator').value;
    if (!v || !state.book) return;
    await ttsApplyVoiceChange({ narrator: v });
  };
  $('tts-roles-btn').onclick = ttsOpenRolesPanel;
  $('tts-roles-close').onclick = () => $('tts-roles-mask').classList.add('hidden');
  $('tts-roles-mask').onclick = (e) => {
    if (e.target === $('tts-roles-mask')) $('tts-roles-mask').classList.add('hidden');
  };
  $('tts-roles-save').onclick = ttsSaveRolesPanel;
  $('reader-text').addEventListener('click', (e) => {
    if (tts.phase === 'idle') return;
    const p = e.target.closest('p[data-pi]');
    if (p) ttsJumpToPara(Number(p.dataset.pi));
  });

  ttsAudio.addEventListener('playing', () => {
    if (ttsUnlockBusy || tts.mode !== 'server' || tts.phase === 'idle') return;
    tts.phase = 'playing';
    const ch = state.chapters[tts.chapterIndex];
    ttsSetStatus('朗读中' + (ch && ch.title ? ' · ' + ch.title : ''));
    ttsRefreshUi();
  });
  ttsAudio.addEventListener('pause', () => {
    if (tts.mode !== 'server' || tts.phase === 'idle' || ttsAudio.ended) return;
    if (tts.phase === 'playing') {
      tts.phase = 'paused';
      ttsSetStatus('已暂停');
      ttsRefreshUi();
    }
  });
  ttsAudio.addEventListener('timeupdate', () => {
    if (tts.mode !== 'server' || tts.phase !== 'playing') return;
    const t = ttsAudio.currentTime || 0;
    let cur = null;
    for (const s of tts.segs) {
      if (t >= s.s - 0.08 && t < s.s + s.d + 0.08) { cur = s; break; }
    }
    if (!cur && tts.segs.length) cur = tts.segs[tts.segs.length - 1];
    if (cur) ttsHighlightPara(cur.p);
  });
  ttsAudio.addEventListener('ended', () => {
    if (tts.mode !== 'server' || tts.phase === 'idle') return;
    ttsOnPartEnded();
  });
  ttsAudio.addEventListener('error', () => {
    if (tts.mode !== 'server' || tts.phase === 'idle') return;
    ttsFallbackToBrowser(tts.chapterIndex, Math.max(0, tts.currentPi), new Error('音频解码或加载失败'));
  });
  if ('speechSynthesis' in window) {
    try { speechSynthesis.onvoiceschanged = () => { ttsZhVoice = null; }; } catch (_) {}
  }
  ttsMediaHandlers();
  ttsRefreshUi();
}

/* ==================== 短剧播放（与红果 web/app.js 播放交互完全一致） ==================== */
const v = $('video');
/** 页面内自定义全屏状态（手机浏览器用，不调用原生全屏 API，避免被抢去默认播放器） */
let pseudoFullscreen = false;

function nativeFsElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

const FS_MODE_KEY = 'fq_fs_mode';
/** 全屏方式：auto（自动判断，默认）/ pseudo（页面内全屏）/ native（浏览器原生全屏完整 API） */
function fsMode() {
  let m = '';
  try { m = localStorage.getItem(FS_MODE_KEY) || ''; } catch (_) {}
  return (m === 'pseudo' || m === 'native') ? m : 'auto';
}
function updateFsModeLabel() {
  const b = $('fs-mode-btn');
  if (!b) return;
  const m = fsMode();
  b.textContent = '全屏方式：' + (m === 'pseudo' ? '页面内' : m === 'native' ? '原生' : '自动');
  b.classList.toggle('active', m !== 'auto');
}
function cycleFsMode() {
  const next = { auto: 'pseudo', pseudo: 'native', native: 'auto' }[fsMode()];
  try { localStorage.setItem(FS_MODE_KEY, next); } catch (_) {}
  if (isPlayerFullscreen()) exitPlayerFullscreen();
  updateFsModeLabel();
}

/** iOS 上才显示「添加到主屏幕可全屏」提示；已从主屏图标启动（standalone）则不需要 */
function updateIosTip() {
  const tip = $('ios-tip');
  if (!tip) return;
  const ua = navigator.userAgent || '';
  const iOS = /iPhone|iPad|iPod/i.test(ua)
    || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
  let standalone = navigator.standalone === true;
  try {
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) standalone = true;
  } catch (_) {}
  tip.classList.toggle('hidden', !(iOS && !standalone));
}

/** 浏览器是否支持对「容器元素」原生全屏（iPhone Safari 不支持，只有原生视频播放器） */
function nativeFsSupported() {
  const box = $('video-box');
  if (!box) return false;
  const req = box.requestFullscreen || box.webkitRequestFullscreen || box.msRequestFullscreen;
  if (!req) return false;
  return document.fullscreenEnabled !== false;
}

function preferPseudoFullscreen() {
  const mode = fsMode();
  if (mode === 'pseudo') return true;
  if (mode === 'native') return false;
  return !nativeFsSupported();
}

function isPlayerFullscreen() {
  return pseudoFullscreen || nativeFsElement() === $('video-box');
}

function enterPseudoFullscreen() {
  pseudoFullscreen = true;
  syncFullscreenIcon();
}

function exitPseudoFullscreen() {
  if (!pseudoFullscreen) return;
  pseudoFullscreen = false;
  syncFullscreenIcon();
}

function exitPlayerFullscreen() {
  const box = $('video-box');
  if (nativeFsElement() === box) {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (exit) {
      try {
        const p = exit.call(document);
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (_) {}
    }
  }
  if (pseudoFullscreen) exitPseudoFullscreen();
}

function pauseVideo() {
  try { v.pause(); } catch (_) {}
  exitPlayerFullscreen();
}

/** 按视频真实宽高比，在视口内把画面放到最大且不变形 */
function fitVideoBox() {
  const box = $('video-box');
  if (!box || $('player-view').classList.contains('hidden')) return;
  if (isPlayerFullscreen()) {
    box.style.width = '';
    box.style.height = '';
    return;
  }
  const ratio = (v.videoWidth > 0 && v.videoHeight > 0)
    ? (v.videoWidth / v.videoHeight) : (9 / 16);
  const availH = Math.max(260, window.innerHeight - 165);
  const availW = Math.max(180, window.innerWidth - 32);
  let h = availH;
  let w = h * ratio;
  if (w > availW) { w = availW; h = w / ratio; }
  box.style.width = Math.floor(w) + 'px';
  box.style.height = Math.floor(h) + 'px';
}

function setTrayVisible(show) {
  const tray = $('episode-tray');
  if (tray) {
    tray.classList.toggle('hidden', !show);
    // 内联 display 兜底：个别 iOS WebView / 独立应用模式下只切 class 可能不重绘
    tray.style.display = show ? '' : 'none';
  }
  $('toggle-episodes-btn').textContent = show ? '选集 ▴' : '选集 ▾';
  try { localStorage.setItem(TRAY_KEY, show ? '0' : '1'); } catch (_) {}
}

function toggleFullscreen() {
  const box = $('video-box');
  if (isPlayerFullscreen()) {
    exitPlayerFullscreen();
    return;
  }
  if (!preferPseudoFullscreen()) {
    const req = box.requestFullscreen || box.webkitRequestFullscreen || box.msRequestFullscreen;
    if (req) {
      try {
        const p = req.call(box);
        if (p && typeof p.catch === 'function') {
          p.catch(() => { if (!isPlayerFullscreen()) enterPseudoFullscreen(); });
        }
        return;
      } catch (_) { /* 落到页面内全屏 */ }
    }
  }
  enterPseudoFullscreen();
}

function syncFullscreenIcon() {
  const box = $('video-box');
  const on = isPlayerFullscreen();
  if (box) box.classList.toggle('is-fullscreen', on);
  document.documentElement.classList.toggle('pseudo-fs-lock', pseudoFullscreen);
  $('fullscreen-btn').textContent = on ? '⤢' : '⛶';
  $('fullscreen-btn').title = on ? '退出全屏 (F)' : '全屏 (F)';
  $('fullscreen-btn-2').textContent = on ? '⤢' : '⛶';
  fitVideoBox();
}

/** 同步播放速率：同时更新 video.playbackRate 与顶栏 / 全屏右上角两个下拉框 */
function applySpeed(value) {
  let n = Number(value);
  if (!Number.isFinite(n) || n <= 0) n = 1;
  try { v.playbackRate = n; } catch (_) {}
  const main = $('speed');
  const fs = $('speed-fs');
  if (main) main.value = String(n);
  if (fs) fs.value = String(n);
}

function showOverlay(text) {
  $('overlay-text').textContent = text || '正在加载…';
  $('video-overlay').classList.remove('hidden');
}
function hideOverlay() { $('video-overlay').classList.add('hidden'); }
function showVideoError(text) {
  $('video-error').textContent = text;
  $('video-error').classList.remove('hidden');
  hideOverlay();
}
function clearVideoError() { $('video-error').classList.add('hidden'); }

function prewarmNext() {
  const next = state.episodes[state.epIndex + 1];
  if (!next) {
    $('prewarm-status').textContent = '已是最后一集';
    return;
  }
  $('prewarm-status').textContent = '预热下一集中…';
  api('/api/drama/prewarm', { vid: next.vid, quality: $('quality').value })
    .then(() => { $('prewarm-status').textContent = '下一集已就绪'; })
    .catch(() => { $('prewarm-status').textContent = '预热未完成'; });
}

/** 刷新全屏右侧上一集 / 下一集按钮的可用状态 */
function updateFsEpNav() {
  const prev = $('fs-prev-ep');
  const next = $('fs-next-ep');
  if (!prev || !next) return;
  const idx = state.epIndex;
  const total = state.episodes.length;
  prev.disabled = !(idx > 0);
  next.disabled = !(idx >= 0 && idx < total - 1);
}

function updateSeriesNav() {
  const idx = state.items.findIndex((x) => String(x.series_id) === String(state.series && state.series.series_id));
  $('step-prev').disabled = !(idx > 0);
  $('step-next').disabled = !(idx >= 0 && idx < state.items.length - 1);
}

function stepSeries(delta) {
  const idx = state.items.findIndex((x) => String(x.series_id) === String(state.series && state.series.series_id));
  const to = idx + delta;
  if (idx < 0 || to < 0 || to >= state.items.length) return;
  openSeries(state.items[to], false);
}

function saveDramaProgress() {
  if (!state.series || !state.series.series_id) return;
  const m = readMap(DRAMA_PROGRESS_KEY);
  m[state.series.series_id] = {
    index: state.epIndex,
    time: Math.floor(v.currentTime || 0),
    duration: Math.floor(v.duration || 0),
    at: Date.now(),
  };
  writeMap(DRAMA_PROGRESS_KEY, m);
}

function renderEpisodes() {
  const g = $('episode-grid');
  g.innerHTML = '';
  state.episodes.forEach((ep, i) => {
    const b = document.createElement('button');
    b.className = 'ep';
    b.dataset.idx = String(i);
    b.textContent = ep.index || (i + 1);
    b.title = '第 ' + (ep.index || i + 1) + ' 集';
    g.appendChild(b);
  });
  $('tray-ep-count').textContent = '· 共 ' + state.episodes.length + ' 集';
  $('ep-count').textContent = '共 ' + state.episodes.length + ' 集';
}

async function openSeries(item, resume) {
  state.series = item;
  document.body.classList.add('hg-player-mode');
  $('browse-view').classList.add('hidden');
  $('reader-view').classList.add('hidden');
  $('player-view').classList.remove('hidden');
  const title = item.title || '—';
  $('series-title').textContent = title;
  $('series-info').textContent = [item.copyright, item.sub_title, (item.abstract || '').slice(0, 160)]
    .filter(Boolean).join(' · ');
  $('continue-btn').classList.add('hidden');
  updateSeriesNav();
  showOverlay('正在加载分集…');
  try {
    const data = await api('/api/drama/episodes', { series_id: item.series_id });
    state.episodes = data.episodes || [];
    if (data.meta) {
      state.series = Object.assign({}, state.series, data.meta);
      $('series-title').textContent = data.meta.title || title;
      $('series-info').textContent = (data.meta.abstract || '').slice(0, 160)
        || [item.copyright, item.sub_title].filter(Boolean).join(' · ');
    }
    if (!state.episodes.length) { showVideoError('暂无可播分集'); return; }
    renderEpisodes();
    const prog = readMap(DRAMA_PROGRESS_KEY)[item.series_id];
    if (prog && (prog.index > 0 || prog.time > 0)) {
      const btn = $('continue-btn');
      btn.classList.remove('hidden');
      btn.textContent = '从上次第 ' + ((prog.index || 0) + 1) + ' 集继续';
      btn.onclick = () => playEpisode(Math.max(0, Math.min(prog.index || 0, state.episodes.length - 1)), prog.time || 0);
    }
    const idx = (resume && prog) ? Math.max(0, Math.min(prog.index || 0, state.episodes.length - 1)) : 0;
    playEpisode(idx, resume ? (prog.time || 0) : 0);
  } catch (e) {
    showVideoError('分集加载失败：' + e.message);
  }
}

function playEpisode(idx, resumeTime) {
  if (idx < 0 || idx >= state.episodes.length) return;
  state.epIndex = idx;
  updateFsEpNav();
  const ep = state.episodes[idx];
  const quality = $('quality').value || 'best';

  document.querySelectorAll('#episode-grid .ep').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.idx) === idx);
  });
  const activeBtn = $('episode-grid').querySelector('.ep.active');
  if (activeBtn) activeBtn.scrollIntoView({ block: 'nearest' });

  clearVideoError();
  showOverlay('正在加载第 ' + (ep.index || idx + 1) + ' 集…');
  fitVideoBox();
  applySpeed($('speed').value);
  v.src = withToken('/fanqie/drama/stream?vid=' + encodeURIComponent(ep.vid)
    + '&quality=' + encodeURIComponent(quality));
  v.load();
  if (resumeTime && resumeTime > 0) {
    v.addEventListener('loadedmetadata', function once() {
      v.removeEventListener('loadedmetadata', once);
      if (resumeTime < (v.duration || 0) - 5) {
        try { v.currentTime = resumeTime; } catch (_) {}
      }
    });
  }
  v.play().catch(() => { /* 等待用户点击播放 */ });
  if (state.series) {
    saveDramaProgress();
    recordHistory(false, {
      series_id: state.series.series_id,
      title: state.series.title || $('series-title').textContent,
      cover: state.series.cover,
      episode_cnt: state.episodes.length,
      index: idx,
    });
  }
  prewarmNext();
}

function fmtTime(sec) {
  sec = Number(sec) || 0;
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}

function bindPlayer() {
  let lastSaved = 0;

  v.addEventListener('loadedmetadata', fitVideoBox);
  v.addEventListener('playing', () => { hideOverlay(); clearVideoError(); $('play-pause').textContent = '⏸'; });
  v.addEventListener('waiting', () => showOverlay('缓冲中…'));
  v.addEventListener('pause', () => { $('play-pause').textContent = '▶'; });
  v.addEventListener('error', () => {
    const code = v.error && v.error.code;
    const msg = code === 4
      ? '浏览器无法解码该片源（可能是 ByteVC2/H.265 需要启用 HEVC 扩展），或该集上游暂不可用。'
      : '视频加载失败，请稍后重试或切换清晰度。';
    showVideoError(msg);
  });
  v.addEventListener('timeupdate', () => {
    const pct = v.duration ? (v.currentTime / v.duration * 100) : 0;
    $('progress-bar').style.width = pct + '%';
    $('time-label').textContent = fmtTime(v.currentTime) + ' / ' + fmtTime(v.duration);
    const now = Date.now();
    if (now - lastSaved > 4000 && state.series) {
      lastSaved = now;
      saveDramaProgress();
    }
  });
  v.addEventListener('ended', () => {
    saveDramaProgress();
    if ($('auto-next').checked && state.epIndex + 1 < state.episodes.length) {
      playEpisode(state.epIndex + 1, 0);
    } else {
      $('play-pause').textContent = '▶';
    }
  });

  $('play-pause').onclick = () => {
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };
  // 手机全屏时单触画面即可播放 / 暂停；按钮、选集层、加载遮罩等交互区域不触发
  $('video-box').addEventListener('click', (e) => {
    if (!isPlayerFullscreen()) return;
    if (e.target.closest('button, select, input, a, #episode-tray, .video-float-actions, .video-ep-nav, .video-overlay, .video-error')) return;
    $('play-pause').click();
  });
  $('prev-ep').onclick = () => playEpisode(Math.max(0, state.epIndex - 1), 0);
  $('next-ep').onclick = () => playEpisode(Math.min(state.episodes.length - 1, state.epIndex + 1), 0);
  $('progress').onclick = (e) => {
    if (!v.duration) return;
    const r = $('progress').getBoundingClientRect();
    v.currentTime = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * v.duration;
  };
  $('speed').onchange = () => applySpeed($('speed').value);
  $('speed-fs').onchange = () => applySpeed($('speed-fs').value);
  $('font-size').onchange = () => {
    applyReaderSettings();
    fitVideoBox();
  };
  $('quality').onchange = () => {
    if (state.epIndex >= 0 && state.episodes.length) {
      const t = v.currentTime || 0;
      playEpisode(state.epIndex, t);
    }
  };
  $('episode-grid').onclick = (e) => {
    const btn = e.target.closest('.ep');
    if (btn) playEpisode(Number(btn.dataset.idx), 0);
  };
  $('back-btn').onclick = showBrowse;
  $('step-prev').onclick = () => stepSeries(-1);
  $('step-next').onclick = () => stepSeries(1);
  $('series-title').onclick = () => {
    const raw = state.series && state.series.title || $('series-title').textContent || '';
    const q = raw.split(/[:：]/)[0].trim();
    setMode('drama');
    $('search-input').value = q;
    doSearch();
  };
  $('fullscreen-btn').onclick = toggleFullscreen;
  $('fullscreen-btn-2').onclick = toggleFullscreen;
  $('fs-mode-btn').onclick = cycleFsMode;
  updateFsModeLabel();
  updateIosTip();
  $('fs-prev-ep').onclick = () => playEpisode(Math.max(0, state.epIndex - 1), 0);
  $('fs-next-ep').onclick = () => playEpisode(Math.min(state.episodes.length - 1, state.epIndex + 1), 0);
  $('toggle-episodes-btn').onclick = () => {
    setTrayVisible($('episode-tray').classList.contains('hidden'));
  };
  $('tray-hide-btn').onclick = () => setTrayVisible(false);
  $('auto-next').checked = localStorage.getItem('fq_auto_next') !== '0';
  $('auto-next').onchange = () => {
    localStorage.setItem('fq_auto_next', $('auto-next').checked ? '1' : '0');
  };
  window.addEventListener('resize', fitVideoBox);
  const onFsChange = () => {
    const fe = nativeFsElement();
    if (fe && fe === v) {
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      try {
        const p = exit && exit.call(document);
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch (_) {}
      if (!pseudoFullscreen) {
        pseudoFullscreen = true;
        syncFullscreenIcon();
      }
      return;
    }
    syncFullscreenIcon();
  };
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
  v.addEventListener('webkitbeginfullscreen', () => {
    try { if (v.webkitExitFullscreen) v.webkitExitFullscreen(); } catch (_) {}
    if (!isPlayerFullscreen()) enterPseudoFullscreen();
  });
  let trayHidden = false;
  try { trayHidden = localStorage.getItem(TRAY_KEY) === '1'; } catch (_) {}
  setTrayVisible(!trayHidden);

  document.addEventListener('keydown', (e) => {
    if ($('player-view').classList.contains('hidden')) return;
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); $('play-pause').click(); }
    else if (e.key === 'Escape' && pseudoFullscreen) { e.preventDefault(); exitPseudoFullscreen(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); v.currentTime = Math.max(0, v.currentTime - 5); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); v.currentTime = Math.min(v.duration || 0, v.currentTime + 5); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); $('prev-ep').click(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); $('next-ep').click(); }
    else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); toggleFullscreen(); }
  });
}

/* ==================== 事件绑定与初始化 ==================== */
function bindEvents() {
  document.querySelectorAll('.mode-btn').forEach((b) => { b.onclick = () => setMode(b.dataset.mode); });
  $('search-btn').onclick = doSearch;
  $('search-input').onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };
  $('load-more').onclick = loadMore;
  $('clear-history').onclick = () => {
    writeList(state.mode === 'book' ? BOOK_HISTORY_KEY : DRAMA_HISTORY_KEY, []);
    renderHistory();
  };

  $('token-submit').onclick = submitToken;
  $('token-input').onkeydown = (e) => { if (e.key === 'Enter') submitToken(); };

  // 阅读器
  $('reader-back').onclick = showBrowse;
  $('reader-prev').onclick = () => loadChapter(state.chapterIndex - 1);
  $('reader-next').onclick = () => loadChapter(state.chapterIndex + 1);
  $('reader-catalog').onclick = () => $('catalog-drawer').classList.toggle('hidden');
  $('catalog-close').onclick = () => $('catalog-drawer').classList.add('hidden');
  $('font-dec').onclick = () => adjustFont(-0.1);
  $('font-inc').onclick = () => adjustFont(0.1);
  $('reader-theme').onclick = () => {
    const cur = localStorage.getItem(THEME_KEY) || 'dark';
    const next = cur === 'dark' ? 'light' : cur === 'light' ? 'sepia' : 'dark';
    localStorage.setItem(THEME_KEY, next);
    applyReaderSettings();
  };

  bindTts();
  bindPlayer();
}

function adjustFont(delta) {
  const cur = Number(localStorage.getItem(FS_KEY) || 1);
  const next = Math.max(0.8, Math.min(1.7, Math.round((cur + delta) * 10) / 10));
  localStorage.setItem(FS_KEY, String(next));
  applyReaderSettings();
}

function doSearch() {
  const kw = $('search-input').value.trim();
  if (!kw) return;
  state.channel = { id: 'search', title: '搜索：' + kw, kind: 'search', keyword: kw };
  renderChannels();
  $('section-title').textContent = state.channel.title;
  $('section-meta').textContent = '';
  $('clear-history').classList.add('hidden');
  showBrowse();
  loadFirstPage();
}

async function submitToken() {
  const t = $('token-input').value.trim();
  if (!t) return;
  token = t;
  localStorage.setItem(TOKEN_KEY, token);
  try {
    await api('/api/health', {});
    hideGate();
    selectChannel(state.mode === 'book' ? BOOK_CHANNELS[0] : DRAMA_CHANNELS[0]);
  } catch (e) {
    showGate('口令无效或服务不可用：' + e.message);
  }
}

async function init() {
  applyReaderSettings();
  $('font-size').value = String(localStorage.getItem(FS_KEY) || 1);
  setTrayVisible(localStorage.getItem(TRAY_KEY) !== '1');
  document.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
  $('search-input').placeholder = '搜书名、作者…';
  bindEvents();
  try {
    await api('/api/health', {});
    hideGate();
    selectChannel(BOOK_CHANNELS[0]);
  } catch (e) {
    if (e.code === 'UNAUTHORIZED') showGate('需要访问口令，请重新输入');
    else showGate('无法连接服务：' + e.message);
  }
}

init();
