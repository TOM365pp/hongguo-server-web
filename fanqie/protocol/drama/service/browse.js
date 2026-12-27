'use strict';
/**
 * 番茄短剧体裁浏览（漫剧 / 真人剧）。
 *
 * 复用字节系类别落地接口 /reading/distribution/category/landpage/v，
 * 签名与取流/分集同链（core/pure-sign），匿名身份来自 playback-device。
 * 接口一次返回固定条数且会回传已展示过的条目，这里按 filter_ids + 本地
 * 去重循环补页，保证一次调用尽量给满，翻页不重复。
 */
const PureSign = require('../core/pure-sign');
const Safeguards = require('../core/safeguards');
const Config = require('../util/config');
const Json = require('../util/json');
const Log = require('../util/log');
const Crypto = require('../util/crypto');
const Http = require('../util/http');

const HOSTS = [
  'api5-normal-sinfonlinea.fqnovel.com',
  'api5-normal-sinfonlineb.fqnovel.com',
  'api5-normal.fqnovel.com',
  'reading.snssdk.com',
];
const PATH = '/reading/distribution/category/landpage/v';

// genre -> 请求场景 / 上游 genre 值 / 展示名
const GENRES = {
  short_play: { title: '真人剧', scene: 'default', genre: 'short_play' },
  comic_series: { title: '漫剧', scene: 'comic_series', genre: 'comic_series' },
};

function baseQuery() {
  const q = Json.optObj(Config.get('upstream.base_query'));
  const out = {};
  if (q) for (const k of Object.keys(q)) if (!k.startsWith('_')) out[k] = q[k];
  return out;
}

function sessionHeaders() {
  const h = Json.optObj(Config.get('upstream.session_headers'));
  const out = {};
  if (h) for (const k of Object.keys(h)) if (!k.startsWith('_')) out[k] = String(h[k]);
  return out;
}

/** 上游条目 -> 前端卡片字段（与搜索结果的 collectDramaCells 保持一致）。 */
function normalizeItem(v) {
  const tags = [];
  for (const t of (Array.isArray(v.sub_title_list) ? v.sub_title_list : [])) {
    const c = String((t && t.content) || '').trim();
    if (c) tags.push(c);
  }
  let recText = '';
  if (v.tag_info && typeof v.tag_info === 'object') recText = String(v.tag_info.text || '');
  return {
    series_id: String(v.series_id || v.recommend_group_id || ''),
    vid: String(v.vid || ''),
    title: String(v.title || ''),
    cover: String(v.cover || ''),
    episode_cnt: Number(v.episode_cnt || 0),
    copyright: String(v.copyright || ''),
    sub_title: tags.join(' · '),
    score: String(v.score || ''),
    rec_text: recText,
    abstract: String(v.video_desc || ''),
    play_cnt: Number(v.play_cnt || 0),
  };
}

function bodyOf(g, cursor, limit, seenList) {
  const out = {};
  out.filter_ids = seenList.join(',');
  out.req_scene = g.scene;
  out.offset = cursor;
  out.need_selector_panel = false;
  out.limit = limit;
  out.select_items = {
    category_dim_epoch: [],
    online_time: [],
    gender: [],
    category_dim_role: [],
    genre: [g.genre],
    sort: ['online_time'],
    category_dim_theme: [],
  };
  out.session_id = '';
  out.req_type = 'only_content';
  out.client_req_type = 3;
  return out;
}

async function requestOne(host, bodyObj) {
  const body = Buffer.from(JSON.stringify(bodyObj), 'utf8');
  const signed = await PureSign.sign('https://' + host + PATH, Object.assign({}, baseQuery()), body);
  const headers = Object.assign({}, sessionHeaders(), signed.headers, {
    'content-type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'x-ss-stub': Crypto.md5HexUpper(body),
  });
  delete headers['accept-encoding'];
  const res = await Safeguards.throttle().wait().then(() => Http.send({
    url: signed.url, method: 'POST', headers, body, timeoutMs: 25000,
  }));
  const text = res.text();
  if (!text || !text.trim()) throw new Safeguards.UpstreamResponseError('上游返回空正文');
  let j;
  try { j = Json.parseObject(text); }
  catch (_) { throw new Safeguards.UpstreamResponseError('上游未返回 JSON'); }
  Safeguards.checkResponse(j);
  return j;
}

/**
 * 取一页体裁短剧。
 * @param {'short_play'|'comic_series'} genre
 * @param {{offset?:number, limit?:number, seenIds?:string[]}} opts
 * @returns {Promise<{genre:string, name:string, items:object[], has_more:boolean, next_offset:number}>}
 */
async function browsePage(genre, opts) {
  const key = String(genre || '');
  const g = GENRES[key];
  if (!g) throw new Error('不支持的短剧类型：' + key);
  const o = opts || {};
  const want = Math.max(1, Math.min(Number(o.limit) || 20, 30));
  const seen = new Set();
  for (const id of (Array.isArray(o.seenIds) ? o.seenIds : [])) {
    const s = String(id || '').trim();
    if (s) seen.add(s);
  }
  let cursor = Math.max(0, Number(o.offset) || 0);
  const items = [];
  let hasMore = false;
  let lastErr = null;

  // 最多连翻 6 页上游，直到凑够 want 条新内容或上游见底
  for (let round = 0; round < 6 && items.length < want; round++) {
    // filter_ids 只回传最近一部分，避免请求体过长；本地 seen 仍然全量去重
    const filterIds = Array.from(seen).slice(-80);
    const body = bodyOf(g, cursor, Math.min(want, 20), filterIds);
    let j = null;
    for (const host of HOSTS) {
      try {
        j = await requestOne(host, body);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        if (e instanceof Safeguards.RiskControlError
            || e instanceof Safeguards.AuthExpiredError) throw e;
      }
    }
    if (!j) break;
    const data = Json.optObj(j.data) || {};
    const vids = Json.optArr(data.video_data);
    hasMore = data.has_more === true || data.has_more === 1 || Number(data.has_more) === 1;
    const next = Number(data.next_offset);
    cursor = Number.isFinite(next) && next > cursor ? next : cursor + vids.length;
    if (!vids.length) { hasMore = false; break; }
    for (const v of vids) {
      const it = normalizeItem(v || {});
      if (!it.series_id || seen.has(it.series_id)) continue;
      seen.add(it.series_id);
      items.push(it);
    }
    if (!hasMore) break;
  }

  if (!items.length && lastErr) {
    Log.warn('番茄短剧列表失败 (' + key + ')：' + lastErr.message);
    throw new Error('番茄短剧列表失败：' + lastErr.message);
  }
  return { genre: key, name: g.title, items, has_more: hasMore, next_offset: cursor };
}

module.exports = { browsePage, GENRES, normalizeItem };
