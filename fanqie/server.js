'use strict';
/**
 * 番茄小说子系统 HTTP 路由（独立于红果的 server.js / protocol / web / 缓存）。
 *
 * 由根目录 server.js 在 /fanqie* 路径上委托调用；共用 80 端口与 token 鉴权，
 * 但协议、设备档案、解密缓存、静态资源全部位于本 fanqie/ 目录内。
 *
 * 功能：
 *   - 文字小说：书城、搜索、目录、章节正文（openfanqie MIT，匿名设备 + 内容密钥解密）
 *   - 短剧：搜索、漫剧/真人剧体裁列表、分集、取流与 Range 输出（本目录 protocol/drama，独立缓存）
 *   - 图片代理：原样转发带签名的 HEIC 封面，浏览器按需 heic2any 转 JPEG
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const Log = require('./protocol/drama/util/log');
const DramaStream = require('./protocol/drama/service/stream');
const DramaEpisodes = require('./protocol/drama/service/episodes');
const DramaBrowse = require('./protocol/drama/service/browse');
const Tts = require('./tts');

const ROOT = __dirname;
const WEB_DIR = path.join(ROOT, 'web');
const DATA_DIR = path.join(ROOT, 'data');
const PROFILE = path.join(DATA_DIR, 'profile.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const STATIC_FILES = new Set([
  '/fanqie', '/fanqie/', '/fanqie/index.html',
  '/fanqie/app.js', '/fanqie/style.css',
  '/fanqie/manifest.webmanifest', '/fanqie/icon.svg',
  '/fanqie/vendor/heic2any.min.js',
]);

/** 简单内存响应缓存，避免重复翻页/重看时频繁打上游。 */
const MEM = new Map();
const MEM_TTL_MS = 10 * 60 * 1000;
function memGet(k) {
  const e = MEM.get(k);
  if (!e) return null;
  if (Date.now() > e.at) { MEM.delete(k); return null; }
  return e.v;
}
function memSet(k, v) {
  if (MEM.size > 300) MEM.clear();
  MEM.set(k, { v, at: Date.now() + MEM_TTL_MS });
}

let sdkPromise = null;
async function getSdk() {
  if (!sdkPromise) {
    sdkPromise = import('./protocol/openfanqie/api.js').then(({ FanqieClient }) => {
      return new FanqieClient({ profilePath: PROFILE });
    }).catch((e) => { sdkPromise = null; throw e; });
  }
  return sdkPromise;
}

/**
 * 番茄正文接口（/reading/reader/full/v）偶尔会对某个匿名设备返回 code=110，
 * 而书城/目录仍然正常。此时把设备档案清空并重建 SDK 实例，触发重新匿名注册即可恢复。
 * 覆盖写 '{}' 而不是删除文件，避免部分运行环境的删除限制。
 */
const DEVICE_RESET_COOLDOWN_MS = 60 * 1000;
let lastDeviceResetAt = 0;
let deviceResetPromise = null;

async function resetFanqieDevice(label) {
  if (deviceResetPromise) return deviceResetPromise;
  deviceResetPromise = (async () => {
    if (Date.now() - lastDeviceResetAt < DEVICE_RESET_COOLDOWN_MS) return false;
    lastDeviceResetAt = Date.now();
    try {
      fs.writeFileSync(PROFILE, '{}\n');
      sdkPromise = null;
      MEM.clear();
      Log.warn('番茄匿名设备身份失效（' + label + '），已重置设备档案并重新注册');
      return true;
    } catch (e) {
      Log.warn('重置番茄设备档案失败：' + (e && e.message ? e.message : e));
      return false;
    }
  })().finally(() => { deviceResetPromise = null; });
  return deviceResetPromise;
}

/** 统一 SDK 调用入口：遇到设备身份被拒（code=110 或搜索返回空体）自动换匿名设备重试一次。 */
async function callSdk(fn, label) {
  const sdk = await getSdk();
  try {
    return await fn(sdk);
  } catch (e) {
    const deviceRejected = e && (Number(e.code) === 110
      || (Number(e.code) === -1 && /响应不是 JSON/.test(String(e.message || ''))));
    if (deviceRejected && await resetFanqieDevice(label || ('code=' + e.code))) {
      return await fn(await getSdk());
    }
    throw e;
  }
}

function serveJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(body);
}

function serveStatic(res, pathname) {
  const rel = (pathname === '/fanqie' || pathname === '/fanqie/')
    ? '/index.html' : pathname.slice('/fanqie'.length);
  const file = path.resolve(WEB_DIR, '.' + rel);
  if (file !== WEB_DIR && !file.startsWith(WEB_DIR + path.sep)) {
    serveJson(res, 403, { error: 'forbidden' });
    return Promise.resolve();
  }
  return fsp.readFile(file).then((data) => {
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': String(data.length),
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  }).catch(() => serveJson(res, 404, { error: 'not found' }));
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
      if (m[1] === '' && m[2] === '') { serveJson(res, 416, { error: 'invalid range' }); return; }
      if (m[1] === '') {
        start = Math.max(0, size - parseInt(m[2], 10));
        end = size - 1;
      } else {
        start = parseInt(m[1], 10);
        end = m[2] === '' ? size - 1 : parseInt(m[2], 10);
      }
      if (!Number.isFinite(start) || !Number.isFinite(end)
          || start > end || start >= size || end >= size) {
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
  if (req.method === 'HEAD') { res.end(); return; }
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => { try { res.destroy(); } catch (_) {} });
  res.on('close', () => { try { stream.destroy(); } catch (_) {} });
  stream.pipe(res);
}

/** 封面代理：番茄图片 URL 带 x-signature，只能原样 GET；注意 CORS 与域名白名单。 */
async function serveCover(res, rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || '')); }
  catch (_) { return serveJson(res, 400, { error: '非法图片地址' }); }
  if (u.protocol !== 'https:' || !/(^|\.)(fqnovelpic\.com|byteimg\.com)$/.test(u.hostname)) {
    return serveJson(res, 403, { error: '图片域名不在白名单' });
  }
  const ck = 'img:' + rawUrl;
  const hit = MEM.get(ck);
  if (hit && Date.now() < hit.at) {
    res.writeHead(200, {
      'Content-Type': hit.type,
      'Content-Length': String(hit.buf.length),
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(hit.buf);
    return;
  }
  return fetchCover(res, rawUrl, ck);
}

async function fetchCover(res, rawUrl, ck) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const r = await fetch(rawUrl, { signal: controller.signal });
    if (!r.ok) return serveJson(res, 502, { error: '封面获取失败 HTTP ' + r.status });
    const buf = Buffer.from(await r.arrayBuffer());
    const type = r.headers.get('content-type') || 'image/heic';
    MEM.set(ck, { buf, type, at: Date.now() + 3600 * 1000 });
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': String(buf.length),
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(buf);
  } catch (e) {
    serveJson(res, 502, { error: '封面获取失败：' + e.message });
  } finally {
    clearTimeout(timer);
  }
}

/** 章节正文（带 10 分钟内存缓存），阅读页与听书共用。 */
async function getChapterData(bookId, itemId) {
  const ck = `chapter:${bookId}:${itemId}`;
  let data = memGet(ck);
  if (!data) {
    const ch = await callSdk((sdk) => sdk.chapter(bookId, itemId), 'chapter');
    data = { itemId: ch.itemId, title: ch.title, paragraphs: ch.paragraphs };
    memSet(ck, data);
  }
  return data;
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (d) => {
      size += d.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('请求体过大'), { code: 'BAD_REQUEST', status: 413 }));
        try { req.destroy(); } catch (_) {}
        return;
      }
      chunks.push(d);
    });
    req.on('end', () => {
      if (!chunks.length) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (_) { reject(Object.assign(new Error('请求体不是合法 JSON'), { code: 'BAD_REQUEST', status: 400 })); }
    });
    req.on('error', (e) => reject(e));
  });
}

function serveAudio(req, res, out) {
  const buf = fs.readFileSync(out.file);
  const segsB64 = Buffer.from(JSON.stringify(out.segs || []), 'utf8').toString('base64');
  res.writeHead(200, {
    'Content-Type': 'audio/mpeg',
    'Content-Length': String(buf.length),
    'Cache-Control': 'private, max-age=3600',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'X-TTS-Segments, X-TTS-Cached',
    'X-TTS-Segments': segsB64,
    'X-TTS-Cached': out.cached ? '1' : '0',
  });
  if (req.method === 'HEAD') { res.end(); return; }
  res.end(buf);
}

function pickCover(it) {
  return it.coverUrlHd || it.coverUrl || it.cover || '';
}

function bookBrief(b) {
  return {
    bookId: b.bookId,
    title: b.title,
    author: b.author,
    abstract: b.abstract || b.shortAbstract || '',
    cover: pickCover(b),
    wordCount: b.wordCount,
    score: b.score,
    readCountText: b.readCountText || '',
    isFinished: b.isFinished,
    lastChapterTitle: b.lastChapterTitle || '',
    serialCount: b.serialCount,
  };
}

/** 番茄短剧搜索的 cell 里是 video_data（而非 book_data），这里单独摊平。 */
function collectDramaCells(cells, out = []) {
  if (!Array.isArray(cells)) return out;
  for (const cell of cells) {
    if (!cell) continue;
    if (Array.isArray(cell.video_data)) {
      for (const v of cell.video_data) {
        if (!v || !v.series_id) continue;
        const detail = v.video_detail || {};
        out.push({
          series_id: String(v.series_id || detail.series_id_str || ''),
          vid: String(v.vid || ''),
          title: String(v.title || detail.series_title || ''),
          cover: String(v.cover || detail.series_cover || ''),
          episode_cnt: Number(v.episode_cnt || detail.episode_cnt || 0),
          copyright: String(v.copyright || ''),
          sub_title: String(v.sub_title || ''),
          score: String(v.score || ''),
          rec_text: String(v.rec_text || ''),
          abstract: String(detail.series_intro || ''),
          play_cnt: Number(v.play_cnt || 0),
        });
      }
    }
    if (Array.isArray(cell.cell_data)) collectDramaCells(cell.cell_data, out);
  }
  return out;
}

/**
 * 处理 /fanqie* 请求。
 * @returns {Promise<boolean>} 是否由番茄子系统处理
 */
async function handle(req, res, pathname, q, ctx) {
  if (pathname !== '/fanqie' && !pathname.startsWith('/fanqie/')) return false;

  if (STATIC_FILES.has(pathname)) {
    await serveStatic(res, pathname);
    return true;
  }
  if (pathname === '/fanqie/health') {
    serveJson(res, 200, { ok: true, service: 'fanqie-web', port: Number(process.env.PORT || 80) });
    return true;
  }
  if (!ctx.checkToken(req, q)) {
    ctx.fail(res, 401, '需要访问口令（token），请在首页输入或从带 token 的链接打开', 'UNAUTHORIZED');
    return true;
  }

  try {
    if (pathname === '/fanqie/api/health') {
      serveJson(res, 200, { ok: true, service: 'fanqie-web' });
      return true;
    }
    if (pathname === '/fanqie/image') {
      await serveCover(res, q.url || '');
      return true;
    }
    if (pathname === '/fanqie/api/mall') {
      const tabType = parseInt(q.tabType, 10) || 0;
      const offset = Math.max(0, parseInt(q.offset, 10) || 0);
      const ck = `mall:${tabType}:${offset}`;
      let data = memGet(ck);
      if (!data) {
        const m = await callSdk((sdk) => sdk.bookmall({ tabType, offset }), 'bookmall');
        data = { items: m.books.map(bookBrief), has_more: m.hasMore, next_offset: m.nextOffset, tabs: m.tabs };
        memSet(ck, data);
      }
      serveJson(res, 200, data);
      return true;
    }
    if (pathname === '/fanqie/api/drama/list') {
      const genre = String(q.genre || 'short_play').trim();
      if (!DramaBrowse.GENRES[genre]) {
        return (serveJson(res, 400, { error: 'genre 必须是 ' + Object.keys(DramaBrowse.GENRES).join('|') }), true);
      }
      const offset = Math.max(0, parseInt(q.offset, 10) || 0);
      const limit = Math.max(1, Math.min(parseInt(q.limit, 10) || 20, 30));
      const seenIds = String(q.seen || '').split(',').map((s) => s.trim()).filter(Boolean).slice(-200);
      // 缓存键按 seen 摘要区分，避免不同翻页序列命中同一份结果
      const seenKey = seenIds.length
        ? require('crypto').createHash('md5').update(seenIds.join(',')).digest('hex').slice(0, 12) : '';
      const ck = `drama-list:${genre}:${offset}:${limit}:${seenKey}`;
      let data = memGet(ck);
      if (!data) {
        const page = await DramaBrowse.browsePage(genre, { offset, limit, seenIds });
        data = {
          genre: page.genre,
          name: page.name,
          items: page.items,
          has_more: page.has_more,
          next_offset: page.next_offset,
        };
        memSet(ck, data);
      }
      serveJson(res, 200, data);
      return true;
    }
    if (pathname === '/fanqie/api/search') {
      const keyword = String(q.q || '').trim();
      if (!keyword) return (serveJson(res, 400, { error: '请输入关键词' }), true);
      const kind = q.kind === 'drama' ? 'drama' : 'book';
      const offset = Math.max(0, parseInt(q.offset, 10) || 0);
      const count = Math.max(1, Math.min(parseInt(q.count, 10) || 20, 50));
      const ck = `search:${kind}:${keyword}:${offset}:${count}`;
      let data = memGet(ck);
      if (!data) {
        const tabType = kind === 'drama' ? 11 : 3;
        const s = await callSdk((sdk) => sdk.search(keyword, { tab: tabType, offset, count }), 'search');
        if (kind === 'drama') {
          const selected = (s.raw.search_tabs || []).find((t) => t.tab_type === 11) || {};
          const items = collectDramaCells(selected.data || []);
          data = { kind, items, has_more: items.length >= count };
        } else {
          data = { kind, items: s.books.map(bookBrief), has_more: s.books.length >= count };
        }
        memSet(ck, data);
      }
      serveJson(res, 200, data);
      return true;
    }
    if (pathname === '/fanqie/api/catalog') {
      const bookId = String(q.bookId || '').trim();
      if (!bookId) return (serveJson(res, 400, { error: '缺少 bookId' }), true);
      const ck = 'catalog:' + bookId;
      let data = memGet(ck);
      if (!data) {
        const c = await callSdk((sdk) => sdk.catalog(bookId), 'catalog');
        data = {
          book: c.book ? bookBrief(c.book) : null,
          chapters: c.chapters.map((ch) => ({
            itemId: ch.itemId, title: ch.title, index: ch.index,
            wordNumber: ch.wordNumber, volumeName: ch.volumeName,
          })),
        };
        memSet(ck, data);
      }
      serveJson(res, 200, data);
      return true;
    }
    if (pathname === '/fanqie/api/chapter') {
      const bookId = String(q.bookId || '').trim();
      const itemId = String(q.itemId || '').trim();
      if (!bookId || !itemId) return (serveJson(res, 400, { error: '缺少 bookId 或 itemId' }), true);
      const data = await getChapterData(bookId, itemId);
      serveJson(res, 200, data);
      return true;
    }
    /* ---------- 听书（服务端 edge-tts 神经音色） ---------- */
    if (pathname === '/fanqie/api/tts/plan') {
      const bookId = String(q.bookId || '').trim();
      const itemId = String(q.itemId || '').trim();
      if (!bookId || !itemId) return (serveJson(res, 400, { error: '缺少 bookId 或 itemId' }), true);
      const ch = await getChapterData(bookId, itemId);
      const plan = Tts.getPlan(bookId, itemId, ch.paragraphs || [], ch.title || '');
      serveJson(res, 200, plan);
      return true;
    }
    if (pathname === '/fanqie/api/tts/audio') {
      const bookId = String(q.bookId || '').trim();
      const itemId = String(q.itemId || '').trim();
      const part = parseInt(q.part, 10);
      if (!bookId || !itemId || !Number.isInteger(part) || part < 0) {
        return (serveJson(res, 400, { error: '缺少 bookId / itemId / part' }), true);
      }
      const ch = await getChapterData(bookId, itemId);
      const out = await Tts.renderPart(bookId, itemId, ch.paragraphs || [], part, q.v || '');
      serveAudio(req, res, out);
      return true;
    }
    if (pathname === '/fanqie/api/tts/roles') {
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        const bookId = String(q.bookId || (body && body.bookId) || '').trim();
        if (!bookId) return (serveJson(res, 400, { error: '缺少 bookId' }), true);
        const saved = Tts.saveRoles(bookId, body);
        serveJson(res, 200, saved);
        return true;
      }
      const bookId = String(q.bookId || '').trim();
      if (!bookId) return (serveJson(res, 400, { error: '缺少 bookId' }), true);
      serveJson(res, 200, Tts.getRoles(bookId));
      return true;
    }
    if (pathname === '/fanqie/api/tts/voices') {
      serveJson(res, 200, { voices: Tts.voices });
      return true;
    }
    if (pathname === '/fanqie/api/drama/episodes') {
      const sid = String(q.series_id || '').trim();
      if (!sid) return (serveJson(res, 400, { error: '缺少 series_id' }), true);
      const data = await DramaEpisodes.getEpisodes(sid);
      serveJson(res, 200, data);
      return true;
    }
    if (pathname === '/fanqie/api/drama/prewarm') {
      const vid = String(q.vid || '').trim();
      if (!vid) return (serveJson(res, 400, { error: '缺少 vid' }), true);
      const state = await DramaStream.prewarm(vid, q.quality || 'best');
      serveJson(res, 200, { vid, state });
      return true;
    }
    if (pathname === '/fanqie/drama/stream') {
      const vid = String(q.vid || '').trim();
      if (!vid) return (serveJson(res, 400, { error: '缺少 vid' }), true);
      const file = await DramaStream.ensureDecrypted(vid, q.quality || 'best');
      serveMp4(req, res, file);
      return true;
    }
    serveJson(res, 404, { error: 'fanqie route not found' });
    return true;
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    Log.warn('番茄接口失败 ' + pathname + '：' + msg);
    if (!res.headersSent) {
      const status = (e && e.status) || (e && e.code === 'TTS_UNAVAILABLE' ? 503 : 500);
      serveJson(res, status, { error: msg, code: e && e.code });
    }
    return true;
  }
}

/** 启动时主动清理一次番茄缓存（上限取 fanqie/config/config.json）。 */
function init() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) {}
  try { DramaStream.pruneCache(); } catch (_) {}
  try { Tts.init(); } catch (_) {}
  setInterval(() => {
    try { DramaStream.pruneCache(); } catch (_) {}
    try { Tts.pruneCache(); } catch (_) {}
  }, 5 * 60 * 1000).unref();
}

module.exports = { handle, init };
