'use strict';

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'hg_web_token';
const PROGRESS_KEY = 'hg_web_progress';
const FONT_SCALE_KEY = 'hg_web_font_scale';
const HISTORY_KEY = 'hg_web_history';
const HISTORY_MAX = 100;

let token = localStorage.getItem(TOKEN_KEY) || '';
const urlParams = new URLSearchParams(location.search);
if (urlParams.get('token')) {
  token = urlParams.get('token').trim();
  localStorage.setItem(TOKEN_KEY, token);
  urlParams.delete('token');
  const rest = urlParams.toString();
  history.replaceState(null, '', location.pathname + (rest ? '?' + rest : ''));
}

const state = {
  channel: { kind: 'rank', board: 'recommend' },
  query: '',
  offset: 0,
  seen: new Set(),
  items: [],
  hasMore: false,
  loading: false,
  series: null,
  episodes: [],
  epIndex: -1,
  currentVid: '',
  title: '',
  currentAuthor: '',
  currentSeriesId: '',
  featuredAuthor: '',
  featuredSeriesId: '',
  authorGroups: true,
  groupedData: null,
  displayOrder: [],
  navBusy: false,
};

/** 页面字体缩放：取值 0.8~1.6，通过 CSS 变量 --fs 作用于文字 */
function applyFontScale(scale, persist) {
  let n = Number(scale);
  if (!Number.isFinite(n) || n <= 0) n = 1;
  n = Math.max(0.8, Math.min(1.6, n));
  document.documentElement.style.setProperty('--fs', String(n));
  const sel = $('font-size');
  if (sel) {
    const hit = Array.from(sel.options).find((o) => Math.abs(Number(o.value) - n) < 0.005);
    if (hit) sel.value = hit.value;
  }
  if (persist !== false) localStorage.setItem(FONT_SCALE_KEY, String(n));
}

function withToken(url) {
  if (!token) return url;
  return url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token);
}

function progressMap() {
  try { return JSON.parse(localStorage.getItem(PROGRESS_KEY) || '{}') || {}; }
  catch (_) { return {}; }
}

function saveProgress(seriesId, epIndex, time) {
  if (!seriesId) return;
  const m = progressMap();
  m[seriesId] = { epIndex, time: Math.floor(time || 0), at: Date.now() };
  localStorage.setItem(PROGRESS_KEY, JSON.stringify(m));
}

/* ==================== 观看历史（按浏览器分开保存在 localStorage） ==================== */

function historyList() {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((x) => x && x.seriesId) : [];
  } catch (_) { return []; }
}

function historySave(list) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_MAX)));
  } catch (_) { /* 存储满/隐私模式：静默忽略 */ }
}

/** 记录一次观看：同一部剧只留一条，更新集数/进度并移到最前 */
function recordHistory(info) {
  const sid = String(info.seriesId || '');
  if (!sid) return;
  const list = historyList();
  const old = list.find((x) => String(x.seriesId) === sid) || {};
  const sameEp = Number(old.epIndex) === Number(info.epIndex);
  const itemSnap = {
    series_id: sid,
    title: info.title || old.title || '',
    cover: info.cover || old.cover || '',
    copyright: info.author || old.author || '',
    episode_cnt: info.epTotal || (old.item && old.item.episode_cnt) || 0,
  };
  const entry = {
    seriesId: sid,
    title: itemSnap.title,
    cover: itemSnap.cover,
    author: itemSnap.copyright,
    item: itemSnap,
    epIndex: Number(info.epIndex) || 0,
    epNo: Number(info.epNo) || (Number(info.epIndex) || 0) + 1,
    epTotal: Number(info.epTotal) || 0,
    time: sameEp ? Math.max(Number(info.time) || 0, Number(old.time) || 0) : Math.max(0, Number(info.time) || 0),
    duration: sameEp ? (Number(info.duration) || Number(old.duration) || 0) : 0,
    at: Date.now(),
  };
  const rest = list.filter((x) => String(x.seriesId) !== sid);
  rest.unshift(entry);
  historySave(rest);
}

/** 播放中刷新当前历史条目的进度（不改变剧集顺位） */
function updateHistoryProgress(seriesId, epIndex, time, duration) {
  const sid = String(seriesId || '');
  if (!sid) return;
  const list = historyList();
  const idx = list.findIndex((x) => String(x.seriesId) === sid);
  if (idx < 0) return;
  const e = list[idx];
  if (Number(e.epIndex) !== Number(epIndex)) return;
  e.time = Math.max(0, time || 0);
  if (duration > 0) e.duration = duration;
  e.at = Date.now();
  historySave(list);
}

function removeHistory(seriesId) {
  historySave(historyList().filter((x) => String(x.seriesId) !== String(seriesId)));
}

function fmtWhen(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const diff = Date.now() - ts;
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + ' 分钟前';
  const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  if (d.toDateString() === now.toDateString()) return '今天 ' + hm;
  const y = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  if (d.toDateString() === y.toDateString()) return '昨天 ' + hm;
  if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
  return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

function historyHtml(e) {
  const cover = e.cover || pickCover(e.item || {});
  const img = cover
    ? '<img loading="lazy" referrerpolicy="no-referrer" src="' + withToken('/img?u=' + encodeURIComponent(cover)) + '" onerror="this.remove()">'
    : '';
  const parts = [];
  parts.push('看到第 ' + (e.epNo || (Number(e.epIndex) || 0) + 1) + ' 集'
    + (e.epTotal ? ' / 共 ' + e.epTotal + ' 集' : ''));
  if (e.time > 0) {
    parts.push(e.duration > 0
      ? fmtTime(e.time) + ' / ' + fmtTime(e.duration)
      : '已看 ' + fmtTime(e.time));
  }
  if (e.author) parts.push(e.author);
  const progressPct = (e.duration > 0 && e.time > 0)
    ? Math.max(0, Math.min(100, e.time / e.duration * 100)) : 0;
  return '<div class="history-item" data-sid="' + esc(e.seriesId) + '">'
    + '<div class="history-cover">' + img + '</div>'
    + '<div class="history-body">'
    + '<div class="history-title">' + esc(e.title || '未命名短剧') + '</div>'
    + '<div class="history-sub">' + esc(parts.join(' · ')) + '</div>'
    + '<div class="history-bar"><span style="width:' + progressPct.toFixed(1) + '%"></span></div>'
    + '<div class="history-when">' + esc(fmtWhen(e.at)) + '</div>'
    + '</div>'
    + '<div class="history-actions">'
    + '<button class="ghost small history-play" type="button">继续播放</button>'
    + '<button class="ghost small history-del" type="button" title="从历史记录中移除">移除</button>'
    + '</div></div>';
}

/** 渲染历史记录视图（数据只存在当前浏览器） */
function renderHistory() {
  const list = historyList();
  const grid = $('grid');
  grid.classList.remove('grouped');
  grid.classList.add('history-mode');
  $('group-toggle').classList.add('hidden');
  $('load-more-wrap').classList.add('hidden');
  $('clear-history').classList.toggle('hidden', list.length === 0);
  $('section-title').textContent = '历史记录';
  $('section-meta').textContent = list.length
    ? (list.length + ' 部 · 仅保存在当前浏览器') : '';
  if (!list.length) {
    grid.innerHTML = '';
    $('empty').textContent = '当前浏览器还没有观看记录，播放过的剧会出现在这里';
    $('empty').classList.remove('hidden');
    return;
  }
  $('empty').classList.add('hidden');
  grid.innerHTML = list.map(historyHtml).join('');
}

function showGate(msg) {
  $('token-gate').classList.remove('hidden');
  if (msg) $('token-error').textContent = msg;
  $('token-input').focus();
}

async function api(path, opts) {
  const resp = await fetch(withToken(path), opts || {});
  if (resp.status === 401) {
    showGate('访问口令无效，请重新输入');
    throw new Error('UNAUTHORIZED');
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || ('请求失败 ' + resp.status));
  return data;
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
}

function pickCover(it) {
  return it.cover || it.horiz_cover || it.episode_cover || '';
}
function pickEpCount(it) {
  return Number(it.episode_cnt || it.ep_count || 0);
}

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function normAuthor(s) {
  return String(s || '').normalize('NFKC').replace(/[\s\u3000]+/g, '').toLowerCase();
}

function cardHtml(it, watchingSid, showAuthor) {
  const sid = String(it.series_id || '');
  const cover = pickCover(it);
  const title = esc(it.title || it.series_title || '未命名短剧');
  const ep = pickEpCount(it);
  const score = it.score ? Number(it.score).toFixed(1) : '';
  const watching = watchingSid && sid === String(watchingSid);
  const author = String(it.copyright || '').trim();
  const hot = it.hot || (it.play_cnt ? formatCount(it.play_cnt) : '');
  const sub = [showAuthor ? author : '', hot || (it.abstract || '')].filter(Boolean).join(' · ');
  const img = cover
    ? '<img loading="lazy" referrerpolicy="no-referrer" src="' + withToken('/img?u=' + encodeURIComponent(cover)) + '" onerror="this.remove()">'
    : '';
  return '<div class="card" data-sid="' + esc(sid) + '">'
    + '<div class="card-cover">' + img
    + (watching ? '<span class="card-score watching">在看</span>'
      : (score ? '<span class="card-score">★ ' + score + '</span>' : ''))
    + (ep ? '<span class="card-badge">' + ep + ' 集</span>' : '')
    + '</div>'
    + '<div class="card-body"><div class="card-title">' + title + '</div>'
    + '<div class="card-sub">' + esc(sub) + '</div></div></div>';
}

/** 渲染「先当前作者全量、再其余作者分组」的两段式结果 */
function renderGroupedSearch(data) {
  const grid = $('grid');
  state.displayOrder = state.items;
  $('group-toggle').classList.remove('hidden');
  $('group-toggle').textContent = '按作者分组：' + (state.authorGroups ? '开' : '关');
  grid.classList.add('grouped');
  $('load-more-wrap').classList.add('hidden');
  const sections = [];
  if (data.priority && data.priority.length) {
    sections.push('<section class="author-group featured">'
      + '<div class="author-head"><span class="author-name">' + esc(data.author || '当前作者') + '</span>'
      + '<span class="author-count">' + data.priority.length + ' 部</span>'
      + '<span class="author-tag">当前作者优先</span></div>'
      + '<div class="grid">' + data.priority.map((it) =>
        cardHtml(it, state.featuredSeriesId, false)).join('') + '</div></section>');
  }
  for (const g of (data.groups || [])) {
    sections.push('<section class="author-group">'
      + '<div class="author-head"><span class="author-name">' + esc(g.name) + '</span>'
      + '<span class="author-count">' + g.items.length + ' 部</span></div>'
      + '<div class="grid">' + g.items.map((it) =>
        cardHtml(it, state.featuredSeriesId, false)).join('') + '</div></section>');
  }
  grid.innerHTML = sections.join('');
}

/** 搜索结果按制作方（作者）分组；搜索入口那部剧的制作方置顶 */
function renderResults() {
  $('grid').classList.remove('history-mode');
  $('clear-history').classList.add('hidden');
  if (state.groupedData && state.authorGroups) {
    renderGroupedSearch(state.groupedData);
    return;
  }
  const grid = $('grid');
  const isGrouped = state.authorGroups && state.channel.kind === 'search' && state.items.length > 0;
  $('group-toggle').classList.toggle('hidden', state.channel.kind !== 'search' || !state.items.length);
  $('group-toggle').textContent = '按作者分组：' + (state.authorGroups ? '开' : '关');
  grid.classList.toggle('grouped', isGrouped);
  if (!isGrouped) {
    state.displayOrder = state.items;
    grid.innerHTML = state.items.map((it) => cardHtml(it, state.featuredSeriesId, true)).join('');
    return;
  }
  const groups = new Map();
  for (const it of state.items) {
    const name = String(it.copyright || '').trim() || '未标注制作方';
    const key = normAuthor(name);
    if (!groups.has(key)) groups.set(key, { key, name, items: [] });
    groups.get(key).items.push(it);
  }
  const list = Array.from(groups.values());
  const favKey = normAuthor(state.featuredAuthor);
  if (favKey) {
    list.sort((a, b) => (a.key === favKey ? -1 : 0) + (b.key === favKey ? 1 : 0));
  }
  state.displayOrder = list.reduce((acc, g) => acc.concat(g.items), []);
  grid.innerHTML = list.map((g) => {
    const isFav = !!favKey && g.key === favKey;
    return '<section class="author-group' + (isFav ? ' featured' : '') + '">'
      + '<div class="author-head"><span class="author-name">' + esc(g.name) + '</span>'
      + '<span class="author-count">' + g.items.length + ' 部</span>'
      + (isFav ? '<span class="author-tag">当前作者优先</span>' : '')
      + '</div>'
      + '<div class="grid">' + g.items.map((it) =>
        cardHtml(it, state.featuredSeriesId, false)).join('') + '</div></section>';
  }).join('');
}

function formatCount(n) {
  n = Number(n) || 0;
  if (n >= 100000000) return (n / 100000000).toFixed(1) + '亿';
  if (n >= 10000) return (n / 10000).toFixed(1) + '万';
  return String(n);
}

/** 从完整剧名提取主标题，去掉季/部/番外等后缀，便于搜到其他季与同类剧 */
function mainTitleOf(raw) {
  const full = String(raw || '').trim();
  if (!full) return '';
  let s = full.replace(/[《》「」『』]/g, '');
  s = s.replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ' ');
  s = s.replace(/(第\s*[0-9一二三四五六七八九十百]+\s*[季部卷集]|续集|番外|上集|下集|全集|完整版|高清版)\s*$/g, '');
  s = s.replace(/[\s·•\-—_|/]+$/g, '').trim();
  return s.length >= 2 ? s : full;
}

let browseSeq = 0;

function setLoading(on, text, inline) {
  const loading = $('loading');
  const wrap = $('load-more-wrap');
  const inPlace = !!inline && !!on;
  loading.classList.toggle('hidden', !on);
  loading.classList.toggle('inline', inPlace);
  wrap.classList.toggle('is-loading', inPlace);
  if (inPlace) {
    // 「加载更多」时把加载提示放进按钮位置，避免跳到列表顶部
    if (loading.parentElement !== wrap) wrap.appendChild(loading);
    wrap.classList.remove('hidden');
  } else if (on) {
    const browse = $('browse-view');
    if (loading.parentElement !== browse) browse.appendChild(loading);
  }
  if (text) $('loading-text').textContent = text;
  const more = $('load-more');
  more.disabled = !!on;
  more.textContent = on ? '加载中…' : '加载更多';
}

function loadingLabel(append) {
  if (append) return '正在加载更多…';
  if (state.channel.kind === 'search') return '正在搜索「' + state.query + '」…';
  if (state.channel.kind === 'latest') return '正在加载今日上新…';
  if (state.channel.kind === 'genre') {
    return '正在加载' + (state.channel.genre === 'comic_series' ? '漫剧…' : '真人剧…');
  }
  return '正在加载榜单…';
}

async function loadBrowse(append) {
  const seq = ++browseSeq;
  if (!append) state.groupedData = null;
  setLoading(true, loadingLabel(append), append);
  if (!append) $('empty').textContent = '没有找到相关内容';
  $('empty').classList.add('hidden');
  if (!append) $('load-more-wrap').classList.add('hidden');
  try {
    const ch = state.channel;
    let data;
    if (ch.kind === 'search') {
      if (!state.query) return;
      data = await api('/api/search?q=' + encodeURIComponent(state.query)
        + '&offset=' + state.offset + '&limit=30');
    } else if (ch.kind === 'latest') {
      const seen = Array.from(state.seen).slice(-200).join(',');
      data = await api('/api/latest?genre=' + encodeURIComponent(ch.genre || 'short_play')
        + '&only_today=false&offset=' + state.offset
        + (seen ? '&seen=' + encodeURIComponent(seen) : ''));
    } else if (ch.kind === 'genre') {
      data = await api('/api/browse?genre=' + encodeURIComponent(ch.genre || 'comic_series')
        + '&sort=hot&offset=' + state.offset);
    } else {
      data = await api('/api/rank?board=' + encodeURIComponent(ch.board)
        + '&limit=30' + (state.offset ? '&offset=' + state.offset : ''));
    }
    if (seq !== browseSeq) return;
    const items = data.items || data.results || [];
    if (append) state.items = state.items.concat(items);
    else state.items = items;
    for (const it of items) if (it.series_id) state.seen.add(String(it.series_id));
    state.hasMore = !!data.has_more;
    state.offset = Number(data.next_offset) || (append ? state.offset : 0) + items.length;

    renderResults();
    $('empty').classList.toggle('hidden', state.items.length > 0);
    $('load-more-wrap').classList.toggle('hidden', !state.hasMore);
    $('section-meta').textContent = state.items.length
      ? (state.items.length + ' 部'
        + (state.channel.kind === 'search' && state.featuredAuthor
          ? ' · 已置顶「' + state.featuredAuthor + '」' : ''))
      : '';
  } catch (e) {
    if (seq !== browseSeq) return;
    if (e.message !== 'UNAUTHORIZED') $('empty').textContent = '加载失败：' + e.message;
    $('empty').classList.remove('hidden');
  } finally {
    if (seq === browseSeq) setLoading(false);
  }
}

/** 从播放页剧名进入：先收齐当前作者的全部同类，再按其余作者分组 */
async function searchGrouped(query, author) {
  const seq = ++browseSeq;
  setLoading(true, '正在先查「' + author + '」的同类，再整理其余作者…');
  $('empty').classList.add('hidden');
  $('load-more-wrap').classList.add('hidden');
  $('grid').innerHTML = '';
  try {
    const data = await api('/api/search-groups?q=' + encodeURIComponent(query)
      + '&author=' + encodeURIComponent(author));
    if (seq !== browseSeq) return;
    state.groupedData = data;
    state.items = (data.priority || []).concat(
      (data.groups || []).reduce((acc, g) => acc.concat(g.items), []));
    renderGroupedSearch(data);
    $('section-meta').textContent = data.total + ' 部 · 「' + author + '」优先 ' + (data.priority || []).length + ' 部';
    $('empty').classList.toggle('hidden', data.total > 0);
  } catch (e) {
    if (seq !== browseSeq) return;
    if (e.message !== 'UNAUTHORIZED') $('empty').textContent = '加载失败：' + e.message;
    $('empty').classList.remove('hidden');
  } finally {
    if (seq === browseSeq) setLoading(false);
  }
}

function showBrowse() {
  $('browse-view').classList.remove('hidden');
  $('player-view').classList.add('hidden');
  pauseVideo();
  if (state.channel && state.channel.kind === 'history') renderHistory();
}

/** 当前列表的显示顺序，供「上一步 / 下一步」跨剧跳转使用 */
function navList() {
  return (state.displayOrder && state.displayOrder.length) ? state.displayOrder : state.items;
}

/** 当前列表末尾能否继续加载更多（分组搜索是一次性全量结果，不支持翻页） */
function canPageMore() {
  return !!state.hasMore && !state.groupedData;
}

/** 刷新播放页「上一步 / 下一步」的可用状态与目标剧名提示 */
function updateSeriesNav() {
  const prevBtn = $('step-prev');
  const nextBtn = $('step-next');
  if (!prevBtn || !nextBtn) return;
  const list = navList();
  const sid = String(state.currentSeriesId || '');
  const idx = list.findIndex((x) => String(x.series_id) === sid);
  const total = list.length;
  const prev = idx > 0 ? list[idx - 1] : null;
  const next = idx >= 0 && idx < total - 1 ? list[idx + 1] : null;
  const paged = idx >= 0 && idx === total - 1 && canPageMore();

  prevBtn.disabled = !prev;
  prevBtn.title = prev
    ? '上一部：' + (prev.title || '未命名短剧') + '（' + idx + ' / ' + total + '）'
    : '已是列表第一部';

  nextBtn.disabled = !next && !paged;
  nextBtn.title = next
    ? '下一部：' + (next.title || '未命名短剧') + '（' + (idx + 2) + ' / ' + total + '）'
    : (paged ? '下一部（到达列表末尾，将自动加载更多）' : '已是列表最后一部');
}

/** 跨剧跳转：按当前列表顺序切换到上一部 / 下一部剧 */
async function stepSeries(delta) {
  if (state.navBusy) return;
  const sid = String(state.currentSeriesId || '');
  if (!sid) return;
  state.navBusy = true;
  try {
    let list = navList();
    let idx = list.findIndex((x) => String(x.series_id) === sid);
    if (idx < 0) { updateSeriesNav(); return; }
    if (delta > 0 && idx >= list.length - 1 && canPageMore()) {
      await loadBrowse(true);
      list = navList();
      const again = list.findIndex((x) => String(x.series_id) === sid);
      if (again >= 0) idx = again;
    }
    const target = list[idx + delta];
    if (!target || String(target.series_id) === sid) {
      updateSeriesNav();
      return;
    }
    await openSeries(String(target.series_id), target, { autoResume: true });
  } finally {
    state.navBusy = false;
  }
}

async function openSeries(seriesId, fromItem, opts) {
  try {
    $('section-title').textContent = '加载剧集…';
    const meta = await api('/api/episodes?series_id=' + encodeURIComponent(seriesId));
    const from = fromItem || state.items.find((x) => String(x.series_id) === String(seriesId)) || {};
    state.currentAuthor = from.copyright || (meta.meta && meta.meta.copyright) || '';
    state.currentSeriesId = String(seriesId);
    state.series = meta;
    state.episodes = (meta.episodes || []).filter((e) => e && e.vid)
      .sort((a, b) => Number(a.index) - Number(b.index));
    if (!state.episodes.length) {
      alert('未获取到剧集列表，请稍后重试');
      return;
    }
    const title = (meta.meta && meta.meta.title) || '未命名短剧';
    state.title = title;
    $('series-title').textContent = title;
    $('series-title').title = '按「' + mainTitleOf(title) + '」搜索同类或其他季';
    const epCnt = pickEpCount(meta.meta) || state.episodes.length;
    $('series-info').textContent = [
      epCnt ? '共 ' + epCnt + ' 集' : '',
      meta.meta && meta.meta.score ? '评分 ' + Number(meta.meta.score).toFixed(1) : '',
      meta.meta && meta.meta.abstract ? String(meta.meta.abstract).slice(0, 60) : '',
    ].filter(Boolean).join(' · ');
    $('ep-count').textContent = '共 ' + state.episodes.length + ' 集';
    $('tray-ep-count').textContent = '(' + state.episodes.length + ')';
    $('episode-grid').innerHTML = state.episodes.map((e, i) =>
      '<button class="ep" data-idx="' + i + '" data-vid="' + e.vid + '">' + (e.index || i + 1) + '</button>'
    ).join('');

    const saved = progressMap()[String(seriesId)];
    const cont = $('continue-btn');
    if (saved && saved.epIndex > 0) {
      cont.textContent = '从上次进度继续（第 ' + (saved.epIndex + 1) + ' 集）';
      cont.classList.remove('hidden');
      cont.onclick = () => playEpisode(saved.epIndex, saved.time || 0);
    } else {
      cont.classList.add('hidden');
    }

    $('browse-view').classList.add('hidden');
    $('player-view').classList.remove('hidden');
    updateSeriesNav();
    // 通过「上一步 / 下一步」跨剧跳转时，若有观看记录则从上次的集数与进度续播
    let startIdx = 0;
    let startTime = 0;
    if (opts && opts.autoResume && saved) {
      const si = Number(saved.epIndex) || 0;
      if (si >= 0 && si < state.episodes.length) {
        startIdx = si;
        startTime = Number(saved.time) || 0;
      }
    }
    playEpisode(startIdx, startTime);
  } catch (e) {
    if (e.message !== 'UNAUTHORIZED') alert('获取剧集失败：' + e.message);
  }
}

/** 页面内自定义全屏状态（手机浏览器用，不调用原生全屏 API，避免被抢去默认播放器） */
let pseudoFullscreen = false;

function nativeFsElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

const FS_MODE_KEY = 'hg_fs_mode';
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

/**
 * 自动模式下是否改用页面内全屏（不调用原生全屏 API）。
 * 只要浏览器支持元素级原生全屏，就优先原生：能连地址栏一起隐藏，且 DOM 界面（倍速 / 选集 / 上下集）保留。
 * 只有拿不到元素级全屏时（iPhone Safari）才退回页面内全屏。
 */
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
  const v = $('video');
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
  const v = $('video');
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
  try { localStorage.setItem('hg_tray_hidden', show ? '0' : '1'); } catch (_) {}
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
          // 原生全屏被浏览器拒绝时退回页面内全屏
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
  const v = $('video');
  let n = Number(value);
  if (!Number.isFinite(n) || n <= 0) n = 1;
  try { v.playbackRate = n; } catch (_) {}
  const main = $('speed');
  const fs = $('speed-fs');
  if (main) main.value = String(n);
  if (fs) fs.value = String(n);
}

function showOverlay(text) {
  $('overlay-text').textContent = text || '正在解密并加载…';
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
  api('/api/prewarm?vid=' + encodeURIComponent(next.vid)
    + '&quality=' + encodeURIComponent($('quality').value))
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

function playEpisode(idx, resumeTime) {
  if (idx < 0 || idx >= state.episodes.length) return;
  state.epIndex = idx;
  updateFsEpNav();
  const ep = state.episodes[idx];
  state.currentVid = ep.vid;
  const quality = $('quality').value;

  document.querySelectorAll('#episode-grid .ep').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.idx) === idx);
  });
  const activeBtn = $('episode-grid').querySelector('.ep.active');
  if (activeBtn) activeBtn.scrollIntoView({ block: 'nearest' });

  clearVideoError();
  showOverlay('正在解密并加载第 ' + (ep.index || idx + 1) + ' 集…');
  fitVideoBox();
  const v = $('video');
  applySpeed($('speed').value);
  v.src = withToken('/stream?vid=' + encodeURIComponent(ep.vid)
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
  if (state.series && state.series.meta) {
    const sid = state.series.meta.series_id || state.currentSeriesId || '';
    saveProgress(sid, idx, resumeTime || 0);
    recordHistory({
      seriesId: sid,
      title: state.title || state.series.meta.title || '',
      cover: pickCover(state.series.meta) || pickCover(ep) || '',
      author: state.currentAuthor || state.series.meta.copyright || '',
      epIndex: idx,
      epNo: Number(ep.index) || idx + 1,
      epTotal: state.episodes.length,
      time: resumeTime || 0,
    });
  }
  prewarmNext();
}

function bindPlayer() {
  const v = $('video');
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
    if (now - lastSaved > 4000 && state.series && state.series.meta) {
      lastSaved = now;
      const sid = state.series.meta.series_id || state.currentSeriesId || '';
      saveProgress(sid, state.epIndex, v.currentTime);
      updateHistoryProgress(sid, state.epIndex, v.currentTime, v.duration || 0);
    }
  });
  v.addEventListener('ended', () => {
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
    applyFontScale($('font-size').value, true);
    fitVideoBox();
  };
  $('quality').onchange = () => {
    if (state.epIndex >= 0) {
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
  window.addEventListener('resize', fitVideoBox);
  // 浏览器把播放容器或 <video> 本身拉进原生全屏时的同步 / 纠偏
  const onFsChange = () => {
    const fe = nativeFsElement();
    const vid = $('video');
    if (fe && fe === vid) {
      // 原生全屏落到了 <video> 上（系统播放器界面）：退出并改走页面内全屏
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
  // 部分手机浏览器（如 iOS 旋转屏幕、X5 内核）会绕过页面直接把 <video> 抢进原生全屏，
  // 这时退出原生播放器并切回页面内自定义全屏，保证右上角速率 / 选集 / 右侧上下集按钮都在
  v.addEventListener('webkitbeginfullscreen', () => {
    try { if (v.webkitExitFullscreen) v.webkitExitFullscreen(); } catch (_) {}
    if (!isPlayerFullscreen()) enterPseudoFullscreen();
  });
  let trayHidden = false;
  try { trayHidden = localStorage.getItem('hg_tray_hidden') === '1'; } catch (_) {}
  setTrayVisible(!trayHidden);
  applyFontScale(localStorage.getItem(FONT_SCALE_KEY) || 1, false);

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

function bindBrowse() {
  $('channels').onclick = (e) => {
    const btn = e.target.closest('.channel');
    if (!btn) return;
    document.querySelectorAll('.channel').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    $('clear-history').classList.add('hidden');
    $('grid').classList.remove('history-mode');
    state.seen.clear();
    state.offset = 0;
    state.items = [];
    state.featuredAuthor = '';
    state.featuredSeriesId = '';
    state.groupedData = null;
    state.hasMore = false;
    $('grid').innerHTML = '';
    $('load-more-wrap').classList.add('hidden');
    $('section-meta').textContent = '';
    $('empty').classList.add('hidden');
    if (btn.dataset.kind === 'history') {
      // 历史记录只存在当前浏览器 localStorage 里，各浏览器 / 各人互不影响
      ++browseSeq;
      setLoading(false);
      state.channel = { kind: 'history' };
      state.groupedData = null;
      showBrowse();
      return;
    }
    if (btn.dataset.kind === 'rank') {
      state.channel = { kind: 'rank', board: btn.dataset.board };
      $('section-title').textContent = btn.textContent;
    } else if (btn.dataset.kind === 'latest') {
      state.channel = { kind: 'latest', genre: btn.dataset.genre };
      $('section-title').textContent = btn.textContent;
    } else if (btn.dataset.kind === 'genre') {
      state.channel = { kind: 'genre', genre: btn.dataset.genre };
      $('section-title').textContent = btn.textContent;
    } else {
      state.channel = { kind: 'search' };
      $('section-title').textContent = state.query ? ('搜索：' + state.query) : '搜索结果';
      if (!state.query) { $('grid').innerHTML = ''; return; }
    }
    showBrowse();
    loadBrowse(false);
  };

  function doSearch(override, opts) {
    const q = (typeof override === 'string' ? override : $('search-input').value).trim();
    if (!q) return;
    $('search-input').value = q;
    state.query = q;
    const featuredAuthor = (opts && opts.featuredAuthor) || '';
    state.featuredAuthor = featuredAuthor;
    state.featuredSeriesId = (opts && opts.featuredSeriesId) || '';
    state.groupedData = null;
    state.seen.clear();
    state.offset = 0;
    state.items = [];
    $('grid').innerHTML = '';
    $('load-more-wrap').classList.add('hidden');
    $('section-meta').textContent = '';
    state.channel = { kind: 'search' };
    document.querySelectorAll('.channel').forEach((b) => b.classList.remove('active'));
    document.querySelector('.channel[data-kind="search"]').classList.add('active');
    $('grid').classList.remove('history-mode');
    $('clear-history').classList.add('hidden');
    $('empty').textContent = '没有找到相关内容';
    $('section-title').textContent = '搜索：' + q;
    showBrowse();
    if (featuredAuthor) searchGrouped(q, featuredAuthor);
    else loadBrowse(false);
  }
  $('search-btn').onclick = doSearch;
  $('search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(); });
  $('brand-home').onclick = showBrowse;
  $('load-more').onclick = () => loadBrowse(true);
  $('grid').onclick = (e) => {
    const del = e.target.closest('.history-del');
    if (del) {
      e.stopPropagation();
      const row = del.closest('.history-item');
      if (row && row.dataset.sid) removeHistory(row.dataset.sid);
      renderHistory();
      return;
    }
    const hi = e.target.closest('.history-item');
    if (hi && hi.dataset.sid) {
      const entry = historyList().find((x) => String(x.seriesId) === String(hi.dataset.sid));
      openSeries(String(hi.dataset.sid), (entry && entry.item) || {}, { autoResume: true });
      return;
    }
    const card = e.target.closest('.card');
    if (card && card.dataset.sid) {
      const it = state.items.find((x) => String(x.series_id) === card.dataset.sid);
      openSeries(card.dataset.sid, it);
    }
  };
  $('clear-history').onclick = () => {
    if (!historyList().length) return;
    if (!confirm('确定清空当前浏览器的全部观看历史吗？（不影响其他浏览器）')) return;
    historySave([]);
    renderHistory();
  };
  $('series-title').onclick = () => {
    const title = state.title || $('series-title').textContent || '';
    const q = mainTitleOf(title);
    if (q) doSearch(q, { featuredAuthor: state.currentAuthor, featuredSeriesId: state.currentSeriesId });
  };
  $('group-toggle').onclick = () => {
    state.authorGroups = !state.authorGroups;
    renderResults();
  };
}

async function init() {
  bindBrowse();
  bindPlayer();
  try {
    await api('/api/rank?limit=1');
    $('token-gate').classList.add('hidden');
    loadBrowse(false);
  } catch (e) {
    if (e.message === 'UNAUTHORIZED') showGate('需要访问口令，请重新输入');
    else showGate('无法连接服务：' + e.message);
  }
  $('token-submit').onclick = async () => {
    const val = $('token-input').value.trim();
    if (!val) return;
    token = val;
    localStorage.setItem(TOKEN_KEY, token);
    $('token-error').textContent = '';
    try {
      await api('/api/rank?limit=1');
      $('token-gate').classList.add('hidden');
      loadBrowse(false);
    } catch (e) {
      showGate('口令无效或服务不可用：' + e.message);
    }
  };
  $('token-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('token-submit').click();
  });
}

init();
