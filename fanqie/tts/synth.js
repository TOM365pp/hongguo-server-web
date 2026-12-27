'use strict';
/**
 * edge-tts 合成封装：子进程调用 `python -m edge_tts`，带全局并发限制、超时、重试与 MP3 时长解析。
 * MP3 输出为 24kHz / 48kbps / 单声道 CBR，同格式多段字节拼接即可连续播放。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(__dirname, '..', 'config', 'config.json');
let cfgCache = null;
let cfgAt = 0;
function ttsConfig() {
  if (cfgCache && Date.now() - cfgAt < 30000) return cfgCache;
  try {
    const all = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    cfgCache = Object.assign({
      python: '', concurrency: 8, timeout_ms: 25000, part_chars: 360, max_files: 60,
    }, all.tts || {});
  } catch (_) {
    cfgCache = { python: '', concurrency: 8, timeout_ms: 25000, part_chars: 360, max_files: 60 };
  }
  cfgAt = Date.now();
  return cfgCache;
}

function pythonCmd() {
  const c = ttsConfig();
  if (c.python) return String(c.python);
  if (process.env.FANQIE_TTS_PYTHON) return process.env.FANQIE_TTS_PYTHON;
  return process.platform === 'win32' ? 'python' : 'python3';
}

/* ---------------- 全局并发限流 ---------------- */
let active = 0;
const waiters = [];
function acquire() {
  const max = Math.max(1, Math.min(16, Number(ttsConfig().concurrency) || 8));
  if (active < max) { active++; return Promise.resolve(); }
  return new Promise((resolve) => waiters.push(resolve));
}
function release() {
  const next = waiters.shift();
  if (next) next(); else active--;
}

/* ---------------- 可用性检查 ---------------- */
let availCache = { ok: false, at: 0, msg: '' };
async function checkAvailable(force) {
  if (!force && Date.now() - availCache.at < 60000) return availCache;
  const py = pythonCmd();
  const ok = await new Promise((resolve) => {
    let done = false;
    const child = spawn(py, ['-c', 'import edge_tts'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    const timer = setTimeout(() => { if (!done) { done = true; try { child.kill(); } catch (_) {} resolve({ ok: false, msg: 'Python 检查超时' }); } }, 8000);
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => {
      if (done) return; done = true; clearTimeout(timer);
      resolve({ ok: false, msg: '无法启动 Python（' + py + '）：' + e.message });
    });
    child.on('close', (code) => {
      if (done) return; done = true; clearTimeout(timer);
      if (code === 0) resolve({ ok: true, msg: '' });
      else resolve({ ok: false, msg: (err.trim().split(/\r?\n/).pop() || ('退出码 ' + code)) + '；请先执行：' + py + ' -m pip install edge-tts' });
    });
  });
  availCache = { ok: ok.ok, at: Date.now(), msg: ok.msg || '' };
  return availCache;
}

/* ---------------- 单次合成 ---------------- */
function runOnce(opts) {
  const { text, voice, rate, pitch, timeoutMs } = opts;
  const py = pythonCmd();
  const args = ['-m', 'edge_tts', '--voice=' + voice, '--rate=' + (rate || '+0%'), '--pitch=' + (pitch || '+0Hz'), '--text=' + text];
  return new Promise((resolve, reject) => {
    let done = false;
    let child;
    try {
      child = spawn(py, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      reject(new Error('无法启动 Python：' + e.message));
      return;
    }
    const chunks = [];
    let err = '';
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill(); } catch (_) {}
      reject(new Error('语音合成超时'));
    }, timeoutMs || 25000);
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => { if (err.length < 4000) err += d.toString(); });
    child.on('error', (e) => {
      if (done) return;
      done = true; clearTimeout(timer);
      reject(new Error('无法启动 Python：' + e.message));
    });
    child.on('close', (code) => {
      if (done) return;
      done = true; clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      if (code === 0 && buf.length > 512) { resolve(buf); return; }
      const tail = err.replace(/\x1b\[[0-9;]*m/g, '').trim().split(/\r?\n/).slice(-2).join(' | ');
      reject(new Error('语音合成失败（code ' + code + '）：' + (tail || '无输出')));
    });
  });
}

async function synthesize(opts) {
  const text = String(opts.text || '').trim();
  if (!text) throw new Error('空文本');
  const avail = await checkAvailable();
  if (!avail.ok) {
    const e = new Error('语音服务不可用：' + avail.msg);
    e.code = 'TTS_UNAVAILABLE';
    throw e;
  }
  const timeoutMs = Math.max(8000, Number(ttsConfig().timeout_ms) || 25000);
  const payload = {
    text: text.slice(0, 900),
    voice: opts.voice,
    rate: opts.rate || '+0%',
    pitch: opts.pitch || '+0Hz',
    timeoutMs,
  };
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    await acquire();
    try {
      return await runOnce(payload);
    } catch (e) {
      lastErr = e;
      availCache.at = 0; // 失败后允许下次重新探测
    } finally {
      release();
    }
    await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
  }
  throw lastErr || new Error('语音合成失败');
}

/* ---------------- MP3 时长 ---------------- */
const BITRATE_TABLE = {
  // [version][layer] -> kbps；version: 1=MPEG1, 2=MPEG2, 3=MPEG2.5；layer: 1=I, 2=II, 3=III
  1: { 1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
       2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
       3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] },
  2: { 1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
       2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
       3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] },
};
BITRATE_TABLE[3] = BITRATE_TABLE[2];
const SAMPLE_RATE = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 3: [11025, 12000, 8000] };

/** 逐帧解析 MP3，返回总时长（秒）；解析失败退回按 48kbps CBR 估算 */
function mp3Duration(buf) {
  let off = 0;
  let dur = 0;
  let frames = 0;
  const len = buf.length;
  while (off + 4 <= len) {
    if (buf[off] !== 0xff || (buf[off + 1] & 0xe0) !== 0xe0) { off++; continue; }
    const verBits = (buf[off + 1] >> 3) & 3;
    const layerBits = (buf[off + 1] >> 1) & 3;
    const brIdx = (buf[off + 2] >> 4) & 15;
    const srIdx = (buf[off + 2] >> 2) & 3;
    const pad = (buf[off + 2] >> 1) & 1;
    if (verBits === 1 || layerBits === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) { off++; continue; }
    const version = verBits === 3 ? 1 : verBits === 2 ? 2 : 3;
    const layer = 4 - layerBits; // 1=I,2=II,3=III
    const table = BITRATE_TABLE[version] && BITRATE_TABLE[version][layer];
    if (!table) { off++; continue; }
    const bitrate = table[brIdx] * 1000;
    const sr = SAMPLE_RATE[version][srIdx];
    if (!bitrate || !sr) { off++; continue; }
    let samples;
    if (layer === 1) samples = 384;
    else if (layer === 2) samples = 1152;
    else samples = version === 1 ? 1152 : 576;
    let frameLen;
    if (layer === 1) frameLen = Math.floor((12 * bitrate) / sr + pad) * 4;
    else frameLen = Math.floor((samples / 8) * bitrate / sr) + pad;
    if (frameLen < 24) { off++; continue; }
    if (off + frameLen > len) break;
    dur += samples / sr;
    frames++;
    off += frameLen;
  }
  if (frames > 0 && dur > 0) return dur;
  return buf.length * 8 / 48000;
}

module.exports = {
  ttsConfig,
  pythonCmd,
  checkAvailable,
  synthesize,
  mp3Duration,
};
