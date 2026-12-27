'use strict';
/**
 * 自建红果短剧 Web 播放服务
 * - 监听 0.0.0.0:80（可用 PORT 覆盖）
 * - Token 鉴权默认关闭（仅内网使用）；设 AUTH_ENABLED=1 可临时恢复
 * - Protocol 层负责签名、取址与 CENC 解密；本文件负责 HTTP 路由、Range 串流与预热
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const os = require('os');

const Client = require('./protocol/service/client');
const Stream = require('./protocol/service/stream');
const Http = require('./protocol/util/http');
const Config = require('./protocol/util/config');
const Fanqie = require('./fanqie/server');

const ROOT = __dirname;
const WEB_DIR = path.join(ROOT, 'web');
const CONFIG_DIR = path.join(ROOT, 'server', 'config');
const TOKEN_FILE = path.join(CONFIG_DIR, 'access-token.txt');
const PORT = Number(process.env.PORT || 80);
const HOST = process.env.BIND_HOST || '0.0.0.0';
/** 缓存成品文件数上限：超过就删最早的文件（配置文件 runtime.cache.max_files，默认 30）。 */
const CACHE_PRUNE_INTERVAL_MS = 5 * 60 * 1000;
function cacheMaxFiles() {
  const raw = process.env.HONGGUO_CACHE_MAX_FILES;
  const envN = raw === undefined || raw === null || String(raw).trim() === ''
    ? NaN : parseInt(String(raw).trim(), 10);
  if (!Number.isNaN(envN)) return envN;
  const n = Config.num('runtime.cache.max_files', 30);
  return Number.isNaN(n) ? 30 : n;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function loadToken() {
  if (process.env.ACCESS_TOKEN) return process.env.ACCESS_TOKEN.trim();
  try {
    if (fs.existsSync(TOKEN_FILE)) {
      const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
      if (t) return t;
    }
  } catch (_) { /* ignore */ }
  const token = crypto.randomBytes(12).toString('hex');
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(TOKEN_FILE, token + '\n', 'utf8');
  return token;
}
const ACCESS_TOKEN = loadToken();
/** 鉴权开关：默认关闭（内网免口令）；设置 AUTH_ENABLED=1 恢复 token 校验。 */
const AUTH_ENABLED = /^(1|true|yes|on)$/i.test(String(process.env.AUTH_ENABLED || '').trim());

function sendJson(res, status, obj, extraHeaders) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const headers = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  }, extraHeaders || {});
  res.writeHead(status, headers);
  res.end(body);
}

function fail(res, status, message, code) {
  const obj = { error: String(message || '请求失败') };
  if (code) obj.code = code;
  sendJson(res, status, obj);
}

function checkToken(req, q) {
  if (!AUTH_ENABLED) return true;
  const got = q.token || req.headers['x-token'] || '';
  const a = Buffer.from(String(got));
  const b = Buffer.from(ACCESS_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function serveStatic(res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.resolve(WEB_DIR, '.' + rel);
  if (file !== WEB_DIR && !file.startsWith(WEB_DIR + path.sep)) {
    fail(res, 403, 'forbidden');
    return Promise.resolve();
  }
  return fsp.readFile(file).then((data) => {
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': String(data.length),
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  }).catch(() => fail(res, 404, 'not found'));
}

function serveMp4(req, res, file) {
  const stat = fs.statSync(file);
  const size = stat.size;
  const range = req.headers.range;
  let start = 0;
  let end = size - 1;
  let status = 200;

  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (m) {
      if (m[1] === '' && m[2] === '') {
        fail(res, 416, 'invalid range');
        return;
      }
      if (m[1] === '') {
        const suffix = parseInt(m[2], 10);
        start = Math.max(0, size - suffix);
        end = size - 1;
      } else {
        start = parseInt(m[1], 10);
        end = m[2] === '' ? size - 1 : parseInt(m[2], 10);
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size || end >= size) {
        res.writeHead(416, { 'Content-Range': 'bytes */' + size });
        res.end();
        return;
      }
      status = 206;
    }
  }

  const headers = {
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    'Cache-Control': 'private, max-age=3600',
    'Access-Control-Allow-Origin': '*',
  };
  if (status === 206) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  res.writeHead(status, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => { try { res.destroy(); } catch (_) {} });
  res.on('close', () => { try { stream.destroy(); } catch (_) {} });
  stream.pipe(res);
}

async function serveImage(res, url) {
  if (!/^https?:\/\//i.test(url)) {
    fail(res, 400, 'invalid image url');
    return;
  }
  const resp = await Http.send({ method: 'GET', url, timeoutMs: 15000 });
  if (!resp.ok()) {
    fail(res, 502, 'image upstream ' + resp.status);
    return;
  }
  const ct = resp.header('content-type') || 'image/jpeg';
  if (!ct.startsWith('image/') && !ct.startsWith('application/octet-stream')) {
    fail(res, 415, 'not an image');
    return;
  }
  res.writeHead(200, {
    'Content-Type': ct,
    'Content-Length': String(resp.body.length),
    'Cache-Control': 'public, max-age=86400',
  });
  res.end(resp.body);
}

function normAuthor(s) {
  return String(s === null || s === undefined ? '' : s)
    .normalize('NFKC').replace(/[\s\u3000]+/g, '').toLowerCase();
}

/** 累积抓取某关键词的全部搜索页（去重、有上限），避免单页条数拆散同作者作品 */
async function collectSearchPages(query, maxPages, maxItems) {
  const all = [];
  const seen = new Set();
  let offset = 0;
  for (let page = 0; page < maxPages; page++) {
    const pg = await Client.searchPage(query, 40, offset);
    const items = pg.items || [];
    for (const it of items) {
      const sid = String(it.series_id || '');
      if (!sid || seen.has(sid)) continue;
      seen.add(sid);
      all.push(it);
    }
    if (!pg.hasMore || items.length === 0) break;
    const next = Number(pg.nextSkip);
    if (!Number.isFinite(next) || next <= offset) break;
    offset = next;
    if (all.length >= maxItems) break;
  }
  return all;
}

/**
 * 两段式搜索：先用「作者 + 剧名」单独查一遍该作者的同类短剧，
 * 再用剧名查其余作者并分组；两段去重，保证同作者不被单页条数拆散。
 */
async function searchGroups(query, author) {
  const fav = normAuthor(author);
  const restTask = collectSearchPages(query, 8, 320);
  const priorityTask = fav ? (async () => {
    let rows = await collectSearchPages(author + ' ' + query, 5, 200);
    let matched = rows.filter((it) => normAuthor(it.copyright) === fav);
    if (matched.length === 0) {
      rows = await collectSearchPages(author, 5, 200);
      matched = rows.filter((it) => normAuthor(it.copyright) === fav);
    }
    const seen = new Set();
    return matched.filter((it) => {
      const sid = String(it.series_id || '');
      if (seen.has(sid)) return false;
      seen.add(sid);
      return true;
    });
  })() : Promise.resolve([]);

  const [all, priority] = await Promise.all([restTask, priorityTask]);
  const priorityIds = new Set(priority.map((it) => String(it.series_id || '')));
  const groups = new Map();
  let restTotal = 0;
  for (const it of all) {
    const sid = String(it.series_id || '');
    if (priorityIds.has(sid)) continue;
    restTotal++;
    if (fav && normAuthor(it.copyright) === fav) continue;
    const name = String(it.copyright || '').trim() || '未标注制作方';
    const key = normAuthor(name);
    if (!groups.has(key)) groups.set(key, { name, items: [] });
    groups.get(key).items.push(it);
  }
  return {
    query, author,
    total: restTotal + priority.length,
    priority,
    groups: Array.from(groups.values()),
  };
}

async function resolveVid(q) {
  let vid = q.vid ? String(q.vid) : '';
  if (!vid) {
    const sid = q.series_id ? String(q.series_id) : '';
    if (!sid) return '';
    const ep = /^\d+$/.test(String(q.ep || '1')) ? parseInt(q.ep, 10) : 1;
    const meta = await Client.getEpisodes(sid);
    for (const row of (meta && meta.episodes) || []) {
      if (Number(row.index) === ep && row.vid) {
        vid = String(row.vid);
        break;
      }
    }
  }
  return vid;
}

async function handle(req, res) {
  const u = new URL(req.url, 'http://localhost');
  const pathname = decodeURIComponent(u.pathname);
  const q = Object.fromEntries(u.searchParams.entries());

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'x-token, content-type, range',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    });
    res.end();
    return;
  }

  // 番茄小说子系统（文字 + 短剧）：独立目录 fanqie/，共用端口与鉴权
  if (pathname === '/fanqie' || pathname.startsWith('/fanqie/')) {
    await Fanqie.handle(req, res, pathname, q, { checkToken, fail });
    return;
  }

  // 首页与静态资源免鉴权，方便在新设备上输入 token
  if (pathname === '/' || pathname === '/index.html' || pathname === '/app.js' || pathname === '/style.css'
      || pathname === '/manifest.webmanifest' || pathname === '/icon.svg' || pathname === '/favicon.ico') {
    await serveStatic(res, pathname);
    return;
  }
  if (pathname === '/health') {
    sendJson(res, 200, { ok: true, service: 'hongguo-web-server', port: PORT });
    return;
  }
  if (!checkToken(req, q)) {
    fail(res, 401, '需要访问口令（token），请在首页输入或从带 token 的链接打开', 'UNAUTHORIZED');
    return;
  }

  if (pathname === '/api/rank') {
    const board = q.board || 'recommend';
    const limit = Math.max(1, Math.min(parseInt(q.limit, 10) || 30, 100));
    const offset = Math.max(0, parseInt(q.offset, 10) || 0);
    const refresh = q.refresh === 'true';
    if (offset > 0) {
      const pg = await Client.rankPage(board, limit, offset, refresh);
      sendJson(res, 200, {
        board,
        name: Client.RANK_NAMES[board] || board,
        items: pg.items,
        has_more: pg.hasMore,
        next_offset: pg.nextOffset,
      });
    } else {
      const items = await Client.rank(board, limit, refresh);
      sendJson(res, 200, { board, name: Client.RANK_NAMES[board] || board, items, has_more: items.length >= limit });
    }
    return;
  }

  if (pathname === '/api/search') {
    const query = q.q || '';
    if (!query.trim()) return fail(res, 400, '请输入剧名');
    const offset = Math.max(0, parseInt(q.offset, 10) || 0);
    const limit = Math.max(1, Math.min(parseInt(q.limit, 10) || 30, 60));
    const pg = await Client.searchPage(query, limit, offset);
    sendJson(res, 200, {
      query,
      items: pg.items,
      has_more: pg.hasMore,
      next_offset: pg.nextSkip,
    });
    return;
  }

  if (pathname === '/api/search-groups') {
    const query = q.q || '';
    if (!query.trim()) return fail(res, 400, '请输入剧名');
    const data = await searchGroups(query.trim(), q.author || '');
    sendJson(res, 200, data);
    return;
  }

  if (pathname === '/api/latest') {
    const genre = q.genre || 'short_play';
    const onlyToday = q.only_today !== 'false';
    const offset = Math.max(0, parseInt(q.offset, 10) || 0);
    const seen = q.seen ? q.seen.split(',').map((s) => s.trim()).filter(Boolean) : null;
    const pg = await Client.latestPage(genre, onlyToday, 60, q.refresh === 'true', seen, offset);
    sendJson(res, 200, { genre, items: pg.items, has_more: pg.hasMore, next_offset: pg.nextSkip });
    return;
  }

  // 按体裁（漫剧 comic_series / 真人剧 short_play / AI短剧 ai_series）浏览，默认按热度排序
  if (pathname === '/api/browse') {
    const genre = q.genre || 'comic_series';
    if (!Client.GENRES[genre]) {
      return fail(res, 400, 'genre 必须是 ' + Object.keys(Client.GENRES).join('|'));
    }
    const offset = Math.max(0, parseInt(q.offset, 10) || 0);
    const sort = String(q.sort || 'hot');
    const pg = await Client.browsePage(genre, { sort, limit: 60 }, null, offset);
    sendJson(res, 200, {
      genre,
      name: Client.GENRE_NAMES[genre] || genre,
      sort,
      items: pg.items,
      has_more: pg.hasMore,
      next_offset: pg.nextSkip,
    });
    return;
  }

  if (pathname === '/api/episodes') {
    const sid = q.series_id || '';
    if (!sid) return fail(res, 400, '缺少 series_id');
    const meta = await Client.getEpisodes(sid);
    sendJson(res, 200, meta);
    return;
  }

  if (pathname === '/api/prewarm') {
    const vid = await resolveVid(q);
    if (!vid) return fail(res, 400, '缺少 vid');
    const quality = q.quality || 'best';
    const state = await Stream.prewarm(vid, quality);
    sendJson(res, 200, { vid, state });
    return;
  }

  if (pathname === '/stream') {
    const vid = await resolveVid(q);
    if (!vid) return fail(res, 400, '需要 vid 或 series_id+ep');
    const quality = q.quality || 'best';
    const file = await Stream.ensureDecrypted(vid, quality);
    serveMp4(req, res, file);
    return;
  }

  if (pathname === '/img') {
    if (!q.u) return fail(res, 400, '缺少 u');
    await serveImage(res, String(q.u));
    return;
  }

  fail(res, 404, 'not found');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    const msg = e && e.message ? e.message : String(e);
    const code = e && e.code ? e.code : '';
    if (code === 'BVC2_ONLY') {
      fail(res, 415, msg, code);
    } else {
      console.error('[ERROR]', req.url, msg);
      fail(res, 502, msg, code);
    }
  });
});

function lanAddresses() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) out.push(info.address);
    }
  }
  return out;
}

/** 启动/定时兜底清理：缓存成品最多保留 CACHE_MAX_FILES 个，超出的删最早文件。 */
function pruneCacheSafely(tag) {
  try {
    const n = Stream.pruneCache();
    if (tag && n > 0) console.log('  [' + tag + '] 已清理最早的 ' + n + ' 个缓存文件');
    return n;
  } catch (e) {
    console.warn('  [' + (tag || 'cache') + '] 缓存清理失败：' + (e && e.message ? e.message : e));
    return 0;
  }
}

server.listen(PORT, HOST, () => {
  console.log('====================================================');
  console.log('  红果短剧 + 番茄小说 Web 服务已启动');
  console.log('====================================================');
  const suffix = AUTH_ENABLED ? ('/?token=' + ACCESS_TOKEN) : '/';
  console.log('  红果短剧:   http://127.0.0.1:' + PORT + suffix);
  console.log('  番茄小说:   http://127.0.0.1:' + PORT + '/fanqie/' + (AUTH_ENABLED ? '?token=' + ACCESS_TOKEN : ''));
  for (const ip of lanAddresses()) {
    console.log('  局域网访问: http://' + ip + ':' + PORT + suffix
      + '  |  ' + 'http://' + ip + ':' + PORT + '/fanqie/' + (AUTH_ENABLED ? '?token=' + ACCESS_TOKEN : ''));
  }
  console.log('  鉴权:       ' + (AUTH_ENABLED ? '已开启（口令 ' + ACCESS_TOKEN + '）' : '已关闭（仅内网使用，设 AUTH_ENABLED=1 可恢复）'));
  const cacheLimit = cacheMaxFiles();
  console.log('  红果缓存:   ' + path.resolve(ROOT, 'server', 'stream-cache')
    + '（最多保留 ' + cacheLimit + ' 个文件，超出的删最早）');
  console.log('  番茄缓存:   ' + path.join(ROOT, 'fanqie', 'stream-cache') + '（独立，最多保留 30 个）');
  pruneCacheSafely('启动清理');
  Fanqie.init();
  // 定时兜底：上次删除被占用/失败的文件，下一轮继续清到上限以内
  const timer = setInterval(() => pruneCacheSafely('定时清理'), CACHE_PRUNE_INTERVAL_MS);
  if (timer.unref) timer.unref();
  console.log('====================================================');
});
