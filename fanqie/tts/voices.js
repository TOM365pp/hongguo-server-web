'use strict';
/**
 * 番茄听书：可用的 edge-tts 中文神经音色目录与默认角色分配规则。
 * 音色 id 来自 `python -m edge_tts --list-voices`（zh-CN 系列）。
 */

const VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓', gender: '女', desc: '温暖自然，适合旁白' },
  { id: 'zh-CN-YunxiNeural', name: '云希', gender: '男', desc: '阳光青年，适合男主' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊', gender: '女', desc: '活泼灵动，适合女主' },
  { id: 'zh-CN-YunyangNeural', name: '云扬', gender: '男', desc: '专业播音，适合旁白/成熟角色' },
  { id: 'zh-CN-YunjianNeural', name: '云健', gender: '男', desc: '沉稳有力，适合硬汉/长辈' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏', gender: '男', desc: '少年感，适合年轻角色' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北', gender: '女', desc: '东北口音，适合轻松角色' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', name: '晓妮', gender: '女', desc: '陕西口音，适合特色角色' },
];

const VOICE_IDS = new Set(VOICES.map((v) => v.id));
const DEFAULT_NARRATOR = 'zh-CN-XiaoxiaoNeural';
const DEFAULT_ANON = 'zh-CN-YunyangNeural';

/** 自动分配角色音色时的轮换池（标准普通话，口语化角色优先） */
const ROLE_POOL = [
  'zh-CN-YunxiNeural',
  'zh-CN-XiaoyiNeural',
  'zh-CN-YunyangNeural',
  'zh-CN-YunjianNeural',
  'zh-CN-YunxiaNeural',
];

/** 每种用途的语速/音高预设（角色对白略快一点，更接近有声书） */
function prosody(voiceId, isNarrator) {
  if (isNarrator) return { rate: '+0%', pitch: '+0Hz' };
  const v = VOICES.find((x) => x.id === voiceId);
  const male = v && v.gender === '男';
  return { rate: '+4%', pitch: male ? '-2Hz' : '+0Hz' };
}

function isValidVoice(id) {
  return VOICE_IDS.has(String(id || ''));
}

/** 从轮换池里挑一个还没被占用的音色；都被占用时按顺序轮换 */
function pickRoleVoice(usedSet, narrator, fallbackIndex) {
  const pool = ROLE_POOL.filter((id) => id !== narrator);
  for (const id of pool) {
    if (!usedSet.has(id)) return id;
  }
  if (!pool.length) return DEFAULT_ANON;
  return pool[Math.abs(Number(fallbackIndex) || 0) % pool.length];
}

module.exports = {
  VOICES,
  VOICE_IDS,
  DEFAULT_NARRATOR,
  DEFAULT_ANON,
  ROLE_POOL,
  prosody,
  isValidVoice,
  pickRoleVoice,
};
