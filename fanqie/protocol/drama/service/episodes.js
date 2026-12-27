'use strict';
/**
 * 番茄短剧分集详情（独立实现，不引用红果 protocol 任何文件）。
 *
 * 番茄 App 的短剧 video_data 里给出 series_id；分集列表与红果共用字节系
 * /novel/player/video_detail/v1/ 取流体系，签名走本目录 core/pure-sign.js
 * 的 v5 medusa，匿名身份来自本目录 service/playback-device.js。
 *
 * 响应结构对齐前端播放器：{ meta: {...}, episodes: [{index, vid, title, duration, cover}] }。
 */
const PureSign = require('../core/pure-sign');
const Safeguards = require('../core/safeguards');
const Config = require('../util/config');
const Json = require('../util/json');
const Log = require('../util/log');

const HOSTS = [
  'reading.snssdk.com',
  'api5-normal-sinfonlineb.fqnovel.com',
  'api5-normal-sinfonlinea.fqnovel.com',
  'api5-normal.fqnovel.com',
];
const PATH = '/novel/player/video_detail/v1/';
const TTL_SEC = 6 * 3600;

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

function bodyOf(sid, contentType) {
  const out = Json.obj();
  out.series_id = String(sid);
  if (contentType > 0) out.content_type = contentType;
  out.biz_param = { video_id_type: 1, source: 5, detail_page_version: 0 };
  return Buffer.from(Json.stringify(out), 'utf8');
}

function parseDetail(sid, vd) {
  if (!vd || typeof vd !== 'object') vd = {};
  const intro = String(vd.series_intro || '').trim();
  const eps = [];
  for (const eObj of (Array.isArray(vd.video_list) ? vd.video_list : [])) {
    if (!eObj || typeof eObj !== 'object') continue;
    let title = String(eObj.title || '').trim();
    if (title && intro && (title === intro || intro.includes(title))) title = '';
    eps.push({
      index: Number(eObj.vid_index) || 0,
      vid: eObj.vid === undefined || eObj.vid === null ? '' : String(eObj.vid),
      title: title.slice(0, 30),
      duration: Number(eObj.duration) || 0,
      cover: String(eObj.episode_cover || eObj.cover || ''),
      comment_count: Number(eObj.comment_count) || 0,
      digged_count: Number(eObj.digged_count) || 0,
    });
  }
  eps.sort((a, b) => a.index - b.index);
  const firstCover = (eps.find((e) => e.cover) || {}).cover || '';
  const meta = {
    series_id: String(sid),
    title: String(vd.series_title || sid),
    abstract: String(vd.series_intro || ''),
    episode_cnt: Number(vd.episode_cnt) || eps.length,
    status: Number(vd.series_status) === 1 ? '完结' : '连载中',
    cover: String(vd.series_cover || firstCover),
    play_cnt: Number(vd.series_play_cnt) || 0,
    followed_cnt: Number(vd.followed_cnt) || 0,
  };
  return { meta, episodes: eps };
}

async function requestOne(host, sid, contentType) {
  const body = bodyOf(sid, contentType);
  const signed = await PureSign.sign('https://' + host + PATH,
    Object.assign({}, baseQuery()), body);
  const headers = Object.assign({}, sessionHeaders(), signed.headers, {
    'content-type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'x-ss-stub': require('../util/crypto').md5HexUpper(body),
  });
  delete headers['accept-encoding'];
  const res = await Safeguards.throttle().wait().then(() => require('../util/http').send({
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

/** 获取单剧元信息 + 分集列表（内存缓存 6 小时）。 */
async function getEpisodes(sid) {
  const key = String(sid);
  const ck = Safeguards.cacheKey('fanqie-episodes', key);
  const cached = Safeguards.cacheGet(ck);
  if (cached !== null) return cached;

  let last = null;
  for (let round = 0; round < 2; round++) {
    for (const host of HOSTS) {
      for (const contentType of [0, 1002]) {
        try {
          const j = await requestOne(host, key, contentType);
          const result = parseDetail(key, Json.optObj(Json.optObj(j.data).video_data));
          if (result.episodes.length > 0) {
            Safeguards.cacheSet(ck, result, TTL_SEC);
            return result;
          }
          if (Number(j.code) === 0) break; // 业务成功但无分集，不换 contentType 重试
        } catch (e) {
          last = e;
          if (e instanceof Safeguards.RiskControlError
              || e instanceof Safeguards.AuthExpiredError) throw e;
        }
      }
    }
  }
  const msg = last ? last.message : '上游未返回分集';
  Log.warn('番茄短剧详情失败 (' + key + ')：' + msg);
  throw new Error('番茄短剧详情失败：' + msg);
}

module.exports = { getEpisodes };
