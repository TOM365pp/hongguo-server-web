'use strict';
/**
 * 朗读文本处理：把章节正文拆成「旁白 / 角色对白」的朗读单元，并切分成分段（part）。
 *
 * 网文对白格式规整（“……” 加 某某道/说/问），这里用启发式识别：
 *   1. 扫描全章，统计「某某 + 说话动词」里的候选人名；
 *   2. 每段按引号拆成旁白与对白，对白结合前后文判断说话人；
 *   3. 连续纯旁白段落合并成一次合成（按段落字数占比分摊时长），
 *      对白单独合成，说话人固定音色；找不到说话人的对白走「未识别对白」音色。
 * 识别不保证 100% 准确，但角色与旁白分声、同一角色音色稳定。
 */

const SPEECH_VERBS = [
  '淡淡说道', '笑着说道', '继续说道', '轻声说道', '冷冷说道', '沉声问道',
  '补充道', '解释道', '提醒道', '冷笑道', '沉声道', '低声道', '轻声道', '淡淡道',
  '开口道', '接着说', '继续说', '冷哼道', '嘀咕道', '喃喃道',
  '怒道', '喝道', '惊道', '急道', '哭道', '骂道', '叹道', '笑道', '吼道',
  '说道', '问道', '答道', '喊道', '叫道', '回答', '开口', '冷哼', '嘀咕', '喃喃',
  '又说', '便说', '才说', '接着', '继续',
  '道', '说', '问', '答', '喊', '叫', '吼',
];
const VERB_PATTERN = SPEECH_VERBS.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const VERB_END_RE = new RegExp('(?:' + VERB_PATTERN + ')[：:，,]?\\s*$');
const VERB_NEAR_RE = new RegExp('^[^。！？!?\\n]{0,8}(?:' + VERB_PATTERN + ')');
const VERB_SCAN_RE = new RegExp(VERB_PATTERN, 'g');

/** 人名里不可能出现的虚词/代词，命中即判为误识别 */
const NAME_REJECT_RE = /[他她它我你您们的了着过吗呢吧啊呀哦嘛么是在有不没很太都也就还又才便只把被让给和与跟向对从到为以于之其此这那哪谁什怎]/;
const LEAD_STRIP = new Set('只见忽突然后来此时这那随接便就又也却竟还忙连赶顿才刚正已在从向对跟和与同被把让给听看望远近笑冷怒沉低轻淡点摇皱叹'.split(''));
const NAME_RE = /^[\u4e00-\u9fa5]{2,4}$/;

const STOP_NAMES = new Set([
  '众人', '有人', '两人', '三人', '几人', '所有人', '大家', '对方', '那人', '这人', '此人',
  '男人', '女人', '少年', '少女', '老者', '老妇', '孩子', '孩童', '男子', '女子', '青年',
  '中年人', '黑衣人', '白衣人', '来人', '旁人', '身边人', '其余人', '所有人', '所有人',
  '道士', '和尚', '男子汉', '小姑娘', '小伙子', '老头子', '老太婆', '中年人',
  '闻言', '说着', '说完', '想到这里', '下一秒', '下一刻', '随即', '然后', '于是', '这时',
  '此时', '突然', '忽然', '只见', '只是', '可是', '但是', '不过', '因为', '所以', '如果',
  '虽然', '然而', '终于', '果然', '居然', '竟然', '当然', '自然', '显然', '似乎', '仿佛',
  '好像', '依旧', '依然', '还是', '就是', '不是', '可能', '应该', '必须', '需要', '知道',
  '觉得', '认为', '以为', '发现', '看到', '听见', '声音', '心里', '心中', '脸色', '目光',
  '众人皆', '他们', '她们', '它们', '我们', '你们', '自己', '别人', '人家', '各位', '诸位',
  '摇头', '点头', '皱眉', '叹气', '苦笑', '冷笑', '大笑', '哈哈', '连忙', '赶紧', '急忙',
  '忍不住', '随即', '接着', '继续', '开口', '沉声', '低声', '轻声', '淡淡', '冷冷', '缓缓',
  '慢慢', '轻轻', '忽然', '突然', '顿时', '立刻', '马上', '随后', '最后', '只好', '只能',
  '只得', '不禁', '不由', '竟然', '居然', '果然', '于是', '然后', '同时', '一边', '半晌',
  '片刻', '良久', '许久', '沉默', '嘴角', '眼中', '脸上', '身上', '手中', '嘴里', '眉头',
  '汉子', '大汉', '壮汉', '书生', '公子', '小姐', '姑娘', '夫人', '老爷', '少爷', '侍卫',
  '弟子', '长老', '掌门', '宗主', '皇帝', '陛下', '殿下', '师父', '师兄', '师弟', '师姐',
  '师妹', '掌柜', '小二', '老板', '伙计', '为首', '领头', '众人', '几人', '两个', '三个',
  '一名', '两名', '数名', '数十', '十余', '另一', '那位', '这位', '哪位', '每位', '某个',
  '某人', '旁人', '外人', '来人', '此人', '那人', '这人', '何人', '有人', '无人', '四下',
  '四周', '周围', '身后', '身前', '面前', '空中', '半空', '远处', '近处', '里面', '外面',
  '正色', '铿锵', '朗朗', '朗声', '沉声', '冷声', '轻声', '低喝', '大喝', '厉声', '柔声',
  '高声', '大声', '小声', '传音', '苦笑', '微笑', '大笑', '笑了笑', '嗤笑', '讥讽', '嘲讽',
  '肆意', '遥遥', '喃喃', '嘀咕', '冷哼', '沉默', '沉吟', '思索', '点头', '摇头', '摆手',
  '一挥', '一招手', '招手', '抬手', '抬头', '低头', '回头', '转身', '起身', '站起', '坐下',
  '回答', '换句话', '声传音', '放声尖', '放声', '开口说', '开口问', '继续说', '接着说',
  '继续说道', '继续说道', '一边说', '一边道', '低声说', '轻声说', '沉声说', '冷声说',
  '沉声道', '低声道', '轻声道', '冷声道', '淡淡道', '淡淡说', '笑着说', '笑道', '冷笑着',
]);

function speakableLen(s) {
  const m = String(s || '').match(/[\u4e00-\u9fa5A-Za-z0-9]/g);
  return m ? m.length : 0;
}

/** 从全章文本里统计可能的角色名 */
function collectNameCandidates(paragraphs) {
  const counts = new Map();
  for (const raw of paragraphs) {
    const text = String(raw || '');
    if (!text) continue;
    VERB_SCAN_RE.lastIndex = 0;
    let m;
    while ((m = VERB_SCAN_RE.exec(text))) {
      // 说话动词后面必须紧跟标点/引号（可隔一个「着/了/完」），过滤 “十余道身影” 这类名词
      let p = m.index + m[0].length;
      let next = text[p] || '';
      if (next === '着' || next === '了' || next === '完') next = text[++p] || '';
      if (next && !/[：:，,。！？!?”"「」『』"\s]/.test(next)) continue;
      const before = text.slice(Math.max(0, m.index - 12), m.index);
      // 只取说话动词前最后一个停顿后的连续汉字
      const seg = before.split(/[，。！？!?…；;：:、“”"「」『』\s（）()]/).pop() || '';
      let cand = seg;
      // 去掉名字前面的代词/虚词/常见动词，如“看着林舟” → “林舟”
      while (cand.length > 2 && (LEAD_STRIP.has(cand[0]) || NAME_REJECT_RE.test(cand[0]))) cand = cand.slice(1);
      if (cand.length > 3) cand = cand.slice(-3);
      // 名字通常 2~3 个汉字；描述性称呼（圆脸女孩/小姑娘）不算角色名
      if (!NAME_RE.test(cand) || cand.length > 3) continue;
      if (NAME_REJECT_RE.test(cand)) continue;
      if (/[问道答说喊叫吼口笑哭怒叹哼]/.test(cand)) continue;
      if (/(女孩|男孩|姑娘|少年|少女|男子|女子|老者|老妇|孩子|汉子|大汉|夫人|公子|小姐|先生|大人|师父|师兄|师弟|师姐|师妹|长老|掌门|宗主|皇帝|陛下|殿下|少爷|掌柜|伙计|侍卫|弟子)$/.test(cand)) continue;
      if (/[地的得]$/.test(cand)) continue;
      if (STOP_NAMES.has(cand)) continue;
      counts.set(cand, (counts.get(cand) || 0) + 1);
    }
    // “名叫/叫做 某某” 也是稳定的人名来源
    const namedRe = /(?:名叫|叫做)([\u4e00-\u9fa5]{2,3}?)(?=[的，。、！？\s]|$)/g;
    let nm;
    while ((nm = namedRe.exec(text))) {
      const cand = nm[1];
      if (NAME_REJECT_RE.test(cand) || STOP_NAMES.has(cand)) continue;
      counts.set(cand, (counts.get(cand) || 0) + 1);
    }
  }
  return counts;
}

/** 从前后文里找说话人 */
function detectSpeaker(beforeText, afterText, names) {
  // 1) 引号后紧跟「某某说」：”林舟说。 / ”，林舟淡淡道。
  const after = String(afterText || '').replace(/^[\s，,。.！!？?…~、：:；;]+/, '');
  if (after) {
    let best = '';
    for (const name of names) {
      if (!after.startsWith(name)) continue;
      const rest = after.slice(name.length, name.length + 12);
      // 名字后必须直接跟说话动词（最多隔几个修饰字），中间不能有逗号/句号，
      // 否则 “樊胖子，夫子在问你…” 这种呼语会被误当成说话人
      if (new RegExp('^[^，,。！？!?\\n]{0,6}(?:' + VERB_PATTERN + ')').test(rest) && name.length > best.length) best = name;
    }
    if (best) return best;
  }
  // 2) 引号前是「某某说：/某某淡淡道，」
  const tail = String(beforeText || '').slice(-32);
  if (!tail) return '';
  let best = '';
  let bestIdx = -1;
  for (const name of names) {
    let idx = tail.lastIndexOf(name);
    while (idx >= 0) {
      const rest = tail.slice(idx + name.length);
      const restCore = rest.replace(/[：:，,]\s*$/, '');
      if (rest.length <= 14 && !/[，,。！？!?\n]/.test(restCore) && VERB_END_RE.test(rest)) {
        if (idx > bestIdx) { bestIdx = idx; best = name; }
        break;
      }
      idx = idx > 0 ? tail.lastIndexOf(name, idx - 1) : -1;
    }
  }
  return best;
}

const QUOTE_PAIRS = { '“': '”', '「': '」', '『': '』', '"': '"' };
const OPEN_QUOTES = new Set(Object.keys(QUOTE_PAIRS));

/** 把一段正文按引号拆成旁白/对白片段 */
function splitParagraph(raw, names) {
  const text = String(raw || '');
  const pieces = [];
  let buf = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (OPEN_QUOTES.has(ch)) {
      const close = QUOTE_PAIRS[ch];
      let j = text.indexOf(close, i + 1);
      // 直角/弯引号里嵌套的直引号或落单引号：找不到闭合就当普通字符
      if (j === -1) { buf += ch; i++; continue; }
      const inner = text.slice(i + 1, j);
      if (!speakableLen(inner)) { buf += text.slice(i, j + 1); i = j + 1; continue; }
      const before = buf;
      if (before.trim()) pieces.push({ type: 'narr', text: before });
      buf = '';
      // 看向后第一个引号之前的部分作为后置说话人上下文
      let nextOpen = -1;
      for (let k = j + 1; k < text.length; k++) {
        if (OPEN_QUOTES.has(text[k])) { nextOpen = k; break; }
      }
      const after = nextOpen === -1 ? text.slice(j + 1) : text.slice(j + 1, nextOpen);
      const speaker = detectSpeaker(before, after, names);
      pieces.push({ type: 'd', text: inner, speaker });
      i = j + 1;
    } else {
      buf += ch;
      i++;
    }
  }
  if (buf.trim()) pieces.push({ type: 'narr', text: buf });
  return pieces;
}

/** 长文本按句子/逗号切成不超过 max 个可读字符的小块 */
function splitLong(text, max = 160) {
  let s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  if (speakableLen(s) <= max) return [s];
  const sents = s.match(/[^。！？!?；;…\n]+[。！？!?；;…\n]*/g) || [s];
  const out = [];
  let cur = '';
  const flush = () => { if (cur.trim() && speakableLen(cur)) out.push(cur.trim()); cur = ''; };
  for (let sent of sents) {
    while (speakableLen(sent) > max) {
      const head = sent.slice(0, max + 24);
      let cut = -1;
      for (const mark of ['，', ',', '、', '：', ':', ' ']) {
        const p = head.lastIndexOf(mark);
        if (p > cut) cut = p;
      }
      if (cut < Math.floor(max * 0.45)) cut = Math.min(sent.length, max) - 1;
      const part = sent.slice(0, cut + 1).trim();
      if (!part) break;
      flush();
      out.push(part);
      sent = sent.slice(cut + 1);
    }
    if (speakableLen(cur + sent) > max) flush();
    cur += sent;
  }
  flush();
  return out.filter((x) => speakableLen(x) > 0);
}

/**
 * 生成朗读单元（按出现顺序）。
 * @param {string[]} paragraphs 章节正文段落
 * @param {object} opts { roles: {name:voice}, narrator: voiceId, anon: voiceId }
 * @returns {{units: Array, speakerNames: string[]}}
 */
function buildUnits(paragraphs, opts) {
  const roles = opts.roles || {};
  const narrator = opts.narrator;
  const anon = opts.anon;
  const cand = collectNameCandidates(paragraphs);
  const names = new Set(Object.keys(roles));
  for (const [name, count] of cand) {
    if (count >= 1) names.add(name);
  }

  const units = [];
  const speakerNames = [];
  let mergedUnits = [];
  const seenSpeaker = new Set();
  let pending = [];
  let pendingChars = 0;

  const pushUnit = (u) => {
    if (!speakableLen(u.text)) return;
    units.push(u);
    if (u.role && u.role !== 'narrator' && !seenSpeaker.has(u.role)) {
      seenSpeaker.add(u.role);
      speakerNames.push(u.role);
    }
  };

  const flushPending = () => {
    if (!pending.length) return;
    let group = [];
    let gChars = 0;
    const flushGroup = () => {
      if (!group.length) return;
      pushUnit({
        role: 'narrator',
        paras: group.map((g) => ({ pi: g.pi, chars: g.chars })),
        text: group.map((g) => g.text).join('\n'),
      });
      group = [];
      gChars = 0;
    };
    for (const p of pending) {
      if (p.chars > 150) {
        flushGroup();
        for (const chunk of splitLong(p.text)) {
          pushUnit({ role: 'narrator', paras: [{ pi: p.pi, chars: speakableLen(chunk) }], text: chunk });
        }
        continue;
      }
      if (gChars + p.chars > 165) flushGroup();
      group.push(p);
      gChars += p.chars;
    }
    flushGroup();
    pending = [];
    pendingChars = 0;
  };

  for (let pi = 0; pi < paragraphs.length; pi++) {
    const raw = String(paragraphs[pi] || '').trim();
    if (!raw) continue;
    const pieces = splitParagraph(raw, names);
    if (!pieces.length) continue;
    const pureNarr = pieces.every((p) => p.type === 'narr');
    if (pureNarr) {
      const chars = speakableLen(raw);
      if (!chars) continue;
      pending.push({ pi, text: raw, chars });
      pendingChars += chars;
      if (pendingChars >= 165) flushPending();
      continue;
    }
    flushPending();
    for (const piece of pieces) {
      if (!speakableLen(piece.text)) continue;
      const role = piece.type === 'narr' ? 'narrator' : (piece.speaker || '');
      for (const chunk of splitLong(piece.text)) {
        pushUnit({
          role,
          paras: [{ pi, chars: speakableLen(chunk) }],
          text: chunk,
        });
      }
    }
  }
  flushPending();

  // 相邻的旁白单元（如上一段旁白 + 本段“某某道：”引导语）合并成一次合成，减少请求数
  for (const u of units) {
    const last = mergedUnits[mergedUnits.length - 1];
    if (last && last.role === 'narrator' && u.role === 'narrator'
        && speakableLen(last.text) + speakableLen(u.text) <= 170) {
      last.text += '\n' + u.text;
      for (const pa of u.paras) last.paras.push(pa);
    } else {
      mergedUnits.push(u);
    }
  }

  // 分配音色：旁白固定；有名字的角色固定；未识别说话人的对白按对白顺序轮流用不同音色，
  // 这样没有“某某说”的来回对话也能听出两个人交替说话。
  const usedByRoles = new Set([narrator]);
  for (const u of mergedUnits) {
    if (u.role && u.role !== 'narrator' && u.voice) usedByRoles.add(u.voice);
  }
  const pool = require('./voices').ROLE_POOL;
  let anonPool = [anon].concat(pool.filter((v) => v !== anon && v !== narrator && !usedByRoles.has(v)));
  anonPool = Array.from(new Set(anonPool.filter(Boolean)));
  if (anonPool.length < 2) anonPool = pool.filter((v) => v !== narrator);
  if (!anonPool.length) anonPool = [anon || narrator];
  let anonIdx = 0;
  for (const u of mergedUnits) {
    if (u.role === 'narrator') u.voice = narrator;
    else if (u.role === '') u.voice = anonPool[anonIdx++ % anonPool.length];
    else u.voice = roles[u.role] || anon;
    if (!u.voice) u.voice = anon;
  }
  return { units: mergedUnits, speakerNames };
}

/** 按字数把单元拼成分段（part） */
function assembleParts(units, partChars) {
  const target = Math.max(120, Number(partChars) || 360);
  const parts = [];
  let cur = [];
  let curChars = 0;
  const pushPart = () => {
    if (!cur.length) return;
    const paras = [];
    const seen = new Set();
    for (const u of cur) {
      for (const pa of u.paras) {
        if (!seen.has(pa.pi)) { seen.add(pa.pi); paras.push(pa.pi); }
      }
    }
    parts.push({ i: parts.length, chars: curChars, paras, units: cur });
    cur = [];
    curChars = 0;
  };
  for (const u of units) {
    const c = speakableLen(u.text);
    if (cur.length && curChars + c > target) pushPart();
    cur.push(u);
    curChars += c;
    if (curChars >= target) pushPart();
  }
  pushPart();
  return parts;
}

module.exports = {
  speakableLen,
  collectNameCandidates,
  detectSpeaker,
  splitParagraph,
  splitLong,
  buildUnits,
  assembleParts,
};
