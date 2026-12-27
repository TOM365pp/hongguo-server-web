'use strict';
/**
 * 番茄听书：角色映射持久化、朗读计划（plan）、分段音频合成与缓存（tts-cache）。
 * 不直接访问番茄上游——章节正文由 server.js 取好后传入。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Log = require('../protocol/drama/util/log');
const V = require('./voices');
const seg = require('./segmenter');
const synth = require('./synth');

const ROOT = path.join(__dirname, '..');
const CACHE_DIR = path.join(ROOT, 'tts-cache');
const ROLES_DIR = path.join(ROOT, 'data', 'tts-roles');
const ALGO_VERSION = 'fq-tts-1';

function ttsErr(code, message, status) {
  const e = new Error(message);
  e.code = code;
  e.status = status || 500;
  return e;
}

function safeId(s) {
  return String(s || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);
}

/* ---------------- 角色映射文件 ---------------- */
function rolesFileOf(bookId) {
  return path.join(ROLES_DIR, safeId(bookId) + '.json');
}

function defaultRoles() {
  return { narrator: V.DEFAULT_NARRATOR, anon: V.DEFAULT_ANON, roles: {}, order: [] };
}

function normalizeRoles(obj) {
  const base = defaultRoles();
  if (!obj || typeof obj !== 'object') return base;
  if (V.isValidVoice(obj.narrator)) base.narrator = String(obj.narrator);
  if (V.isValidVoice(obj.anon)) base.anon = String(obj.anon);
  if (obj.roles && typeof obj.roles === 'object') {
    for (const [name, voice] of Object.entries(obj.roles)) {
      if (!name || !V.isValidVoice(voice)) continue;
      base.roles[name] = String(voice);
      if (!base.order.includes(name)) base.order.push(name);
    }
  }
  return base;
}

function loadRoles(bookId) {
  try {
    const raw = fs.readFileSync(rolesFileOf(bookId), 'utf8');
    return normalizeRoles(JSON.parse(raw));
  } catch (_) {
    return defaultRoles();
  }
}

function saveRolesData(bookId, data) {
  try {
    fs.mkdirSync(ROLES_DIR, { recursive: true });
    fs.writeFileSync(rolesFileOf(bookId), JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {
    Log.warn('保存番茄角色音色失败：' + (e && e.message ? e.message : e));
  }
}

function publicRoles(data) {
  return {
    narrator: data.narrator,
    anon: data.anon,
    roles: data.order.filter((n) => data.roles[n]).map((name) => ({ name, voice: data.roles[name] })),
  };
}

function getRoles(bookId) {
  return { ok: true, ...publicRoles(loadRoles(bookId)), voices: V.VOICES };
}

function saveRoles(bookId, patch) {
  const cur = loadRoles(bookId);
  if (!patch || typeof patch !== 'object') throw ttsErr('BAD_REQUEST', '参数格式错误', 400);
  if (patch.narrator !== undefined) {
    if (!V.isValidVoice(patch.narrator)) throw ttsErr('BAD_REQUEST', '未知的旁白音色', 400);
    cur.narrator = String(patch.narrator);
  }
  if (patch.anon !== undefined) {
    if (!V.isValidVoice(patch.anon)) throw ttsErr('BAD_REQUEST', '未知的对白音色', 400);
    cur.anon = String(patch.anon);
  }
  if (patch.roles && typeof patch.roles === 'object') {
    for (const [name, voice] of Object.entries(patch.roles)) {
      if (!name) continue;
      if (voice === null || voice === '') {
        delete cur.roles[name];
        cur.order = cur.order.filter((n) => n !== name);
        continue;
      }
      if (!V.isValidVoice(voice)) continue;
      cur.roles[name] = String(voice);
      if (!cur.order.includes(name)) cur.order.push(name);
    }
  }
  saveRolesData(bookId, cur);
  return { ok: true, ...publicRoles(cur) };
}

/* ---------------- 朗读计划 ---------------- */
function hashPlan(units) {
  const h = crypto.createHash('sha1');
  h.update(ALGO_VERSION);
  for (const u of units) {
    h.update('|' + u.role + '|' + u.voice + '|' + u.text);
  }
  return h.digest('hex').slice(0, 12);
}

function cacheBase(bookId, itemId, v, partIdx) {
  return path.join(CACHE_DIR, safeId(bookId) + '_' + safeId(itemId) + '_' + v + '_p' + partIdx);
}

function isCached(bookId, itemId, v, partIdx) {
  const base = cacheBase(bookId, itemId, v, partIdx);
  try { return fs.existsSync(base + '.mp3') && fs.existsSync(base + '.json'); }
  catch (_) { return false; }
}

/**
 * @param {string} bookId
 * @param {string} itemId
 * @param {string[]} paragraphs
 * @returns {{v:string, units:Array, parts:Array, rolesData:object, speakerNames:string[]}}
 */
function planInternal(bookId, itemId, paragraphs) {
  const rolesData = loadRoles(bookId);
  let built = seg.buildUnits(paragraphs, {
    roles: rolesData.roles,
    narrator: rolesData.narrator,
    anon: rolesData.anon,
  });
  // 新识别到的角色自动分配一个未被占用的音色并持久化到本书
  const used = new Set([rolesData.narrator, rolesData.anon]);
  for (const v of Object.values(rolesData.roles)) used.add(v);
  let dirty = false;
  for (const name of built.speakerNames) {
    if (rolesData.roles[name]) continue;
    const v = V.pickRoleVoice(used, rolesData.narrator, rolesData.order.length);
    rolesData.roles[name] = v;
    rolesData.order.push(name);
    used.add(v);
    dirty = true;
  }
  if (dirty) {
    saveRolesData(bookId, rolesData);
    built = seg.buildUnits(paragraphs, {
      roles: rolesData.roles,
      narrator: rolesData.narrator,
      anon: rolesData.anon,
    });
  }
  const units = built.units;
  const v = hashPlan(units);
  const partChars = Number(synth.ttsConfig().part_chars) || 360;
  const parts = seg.assembleParts(units, partChars);
  return { v, units, parts, rolesData, speakerNames: built.speakerNames };
}

function getPlan(bookId, itemId, paragraphs, title) {
  const p = planInternal(bookId, itemId, paragraphs);
  const totalChars = p.units.reduce((s, u) => s + seg.speakableLen(u.text), 0);
  const roleOrder = [];
  for (const u of p.units) {
    if (u.role && u.role !== 'narrator' && !roleOrder.includes(u.role)) roleOrder.push(u.role);
  }
  return {
    ok: true,
    bookId: String(bookId),
    itemId: String(itemId),
    title: title || '',
    v: p.v,
    narrator: p.rolesData.narrator,
    anon: p.rolesData.anon,
    roles: roleOrder.map((name) => ({ name, voice: p.rolesData.roles[name] })),
    voices: V.VOICES,
    chars: totalChars,
    estSeconds: Math.round(totalChars / 4.2),
    parts: p.parts.map((part) => ({
      i: part.i,
      chars: part.chars,
      paras: part.paras,
      cached: isCached(bookId, itemId, p.v, part.i),
    })),
  };
}

/* ---------------- 分段音频合成 ---------------- */
const inflight = new Map();

function roleLabel(role) {
  if (role === 'narrator') return '旁白';
  return role || '对白';
}

async function doRender(bookId, itemId, v, part) {
  // 单元并发合成（synth 内部还有全局并发上限与重试）
  const results = await Promise.all(part.units.map((u) => {
    const isNarr = u.role === 'narrator';
    const pr = V.prosody(u.voice, isNarr);
    return synth.synthesize({ text: u.text, voice: u.voice, rate: pr.rate, pitch: pr.pitch });
  }));
  const buckets = [];
  const segs = [];
  let offset = 0;
  for (let i = 0; i < part.units.length; i++) {
    const u = part.units[i];
    const buf = results[i];
    buckets.push(buf);
    const dur = synth.mp3Duration(buf);
    const totalChars = u.paras.reduce((s, pa) => s + pa.chars, 0) || 1;
    let t = offset;
    for (const pa of u.paras) {
      const d = dur * (pa.chars / totalChars);
      segs.push({
        p: pa.pi,
        r: roleLabel(u.role),
        v: u.voice,
        s: Math.round(t * 1000) / 1000,
        d: Math.round(d * 1000) / 1000,
      });
      t += d;
    }
    offset += dur;
  }
  const audio = Buffer.concat(buckets);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const base = cacheBase(bookId, itemId, v, part.i);
  // 先写临时文件再改名为正式文件，避免半截文件被当成缓存命中
  const tmpMp3 = base + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmpMp3, audio);
  fs.renameSync(tmpMp3, base + '.mp3');
  const meta = { v, duration: Math.round(offset * 1000) / 1000, segs, createdAt: Date.now() };
  fs.writeFileSync(base + '.json', JSON.stringify(meta), 'utf8');
  pruneCache();
  return { file: base + '.mp3', segs, duration: meta.duration, cached: false };
}

async function renderPart(bookId, itemId, paragraphs, partIdx, vReq) {
  const p = planInternal(bookId, itemId, paragraphs);
  if (vReq && String(vReq) !== p.v) {
    throw ttsErr('TTS_VERSION', '音色方案已更新，请刷新朗读计划', 409);
  }
  const idx = Number(partIdx);
  const part = Number.isInteger(idx) ? p.parts[idx] : null;
  if (!part) throw ttsErr('TTS_PART', '朗读分段不存在', 400);
  const base = cacheBase(bookId, itemId, p.v, part.i);
  if (fs.existsSync(base + '.mp3') && fs.existsSync(base + '.json')) {
    try {
      const meta = JSON.parse(fs.readFileSync(base + '.json', 'utf8'));
      if (meta && Array.isArray(meta.segs)) {
        try { const now = new Date(); fs.utimesSync(base + '.mp3', now, now); } catch (_) {}
        return { file: base + '.mp3', segs: meta.segs, duration: meta.duration, cached: true };
      }
    } catch (_) { /* 损坏则重合成覆盖 */ }
  }
  if (inflight.has(base)) return inflight.get(base);
  const task = doRender(bookId, itemId, p.v, part).finally(() => inflight.delete(base));
  inflight.set(base, task);
  return task;
}

/* ---------------- 缓存清理 ---------------- */
function listCacheFiles() {
  try {
    return fs.readdirSync(CACHE_DIR).filter((f) => f.endsWith('.mp3')).map((f) => {
      const full = path.join(CACHE_DIR, f);
      let mtime = 0;
      try { mtime = fs.statSync(full).mtimeMs; } catch (_) {}
      return { f, full, mtime };
    });
  } catch (_) { return []; }
}

function pruneCache() {
  const max = Math.max(10, Number(synth.ttsConfig().max_files) || 60);
  const files = listCacheFiles();
  if (files.length <= max) return;
  files.sort((a, b) => a.mtime - b.mtime);
  const excess = Math.min(files.length - max, 30);
  let fail = 0;
  for (let i = 0; i < excess; i++) {
    const mp3 = files[i].full;
    const meta = mp3.replace(/\.mp3$/, '.json');
    try { fs.unlinkSync(mp3); } catch (_) { fail++; }
    try { if (fs.existsSync(meta)) fs.unlinkSync(meta); } catch (_) {}
  }
  if (fail) {
    Log.warn('番茄听书缓存清理：' + fail + ' 个旧音频未能删除（当前 ' + files.length + ' / 上限 ' + max + '）');
  }
}

function init() {
  try { fs.mkdirSync(CACHE_DIR, { recursive: true }); } catch (_) {}
  try { fs.mkdirSync(ROLES_DIR, { recursive: true }); } catch (_) {}
  pruneCache();
}

module.exports = {
  init,
  pruneCache,
  getPlan,
  renderPart,
  getRoles,
  saveRoles,
  voices: V.VOICES,
};
