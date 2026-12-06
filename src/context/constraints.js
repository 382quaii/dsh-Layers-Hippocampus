/**
 * v1.10.26 — 交接骨架里的「硬约束」保留（借鉴 dsh-compaction-weave 的 A1 思路，
 * 但只借**确定性提取**，不借它“重写摘要 / 再审一遍”的实现）。
 *
 * 现场教训：压缩之后最容易被丢掉的不是“聊了什么”，而是“不能再做什么” ——
 * 端口、profile 名、插件目录、`禁止强推` 这类一句话。它们一旦丢，下一个会话会
 * 自信地做错事。所以骨架里单列一行 `约束：`，由**正则逐字提取**，不经过任何模型。
 *
 * 有界：每条 ≤120 字，最多 6 条，按“禁令 > 命令/开关 > 路径 > 端口”排序后截断。
 */

/** 一句“别做/必须做”。中英文都要，因为现场两种都有。 */
const NEGATION = /(?:不要|禁止|切勿|严禁|不许|别再|不得|必须|务必|千万|\bnever\b|\bmust not\b|\bdo not\b|\bdon't\b)/i;
/** `--profile web` / `--access public` / `-c core.quotepath=false` */
const FLAG = /(?:^|\s)(--?[A-Za-z][\w-]*(?:[= ]\S+)?)/g;
/** `127.0.0.1:54362` / `localhost:8080` / `port 3000` */
const HOST_PORT = /\b(?:[A-Za-z0-9.-]+\.)?(?:localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})\b/g;
/** `D:\a\b\c` / `src/context/x.js` / `/usr/local/bin` */
const ABS_PATH = /\b[A-Za-z]:\\[^\s"'`，。；、）)]{2,}/g;
const REL_PATH = /\b(?:src|test|docs|scratch|ui|scripts)\/[^\s"'`，。；、）)]{2,}/g;

const MAX_ITEMS = 6;
const MAX_CHARS = 120;

function clamp(text) {
  const oneLine = String(text ?? '').replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX_CHARS ? `${oneLine.slice(0, MAX_CHARS - 1)}…` : oneLine;
}

/**
 * Pull the hard constraints out of a body of text.
 *
 * @param {string|string[]} input
 * @returns {string[]} de-duplicated, ordered, bounded
 */
export function extractConstraints(input) {
  const text = Array.isArray(input) ? input.filter(Boolean).join('\n') : String(input ?? '');
  if (!text.trim()) return [];
  const found = [];
  const seen = new Set();
  const push = (candidate) => {
    const value = clamp(candidate);
    if (value.length < 3) return;
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push(value);
  };

  // 1) “别做/必须做”的整句：最高优先级，因为它承载的是意图而不是参数。
  for (const line of text.split('\n')) {
    for (const sentence of line.split(/[。；;!?！？]/)) {
      const trimmed = sentence.trim();
      if (trimmed.length >= 6 && trimmed.length <= 160 && NEGATION.test(trimmed)) push(trimmed);
    }
  }
  // 2) 命令行开关：`--profile web` 这种一旦丢，下一个会话就会对着错的 profile 干活。
  for (const match of text.matchAll(FLAG)) push(match[1]);
  // 3) 绝对路径（插件目录、数据目录）与仓库内相对路径。
  for (const match of text.matchAll(ABS_PATH)) push(match[0]);
  for (const match of text.matchAll(REL_PATH)) push(match[0]);
  // 4) 端口：本机调试最常丢的一个数字。
  for (const match of text.matchAll(HOST_PORT)) push(`端口 ${match[1]}`);

  return found.slice(0, MAX_ITEMS);
}

/**
 * Assemble the handoff summary body. Pure so it can be asserted without a session.
 *
 * @param {{ header: string, points?: string[], names?: string[], tasks?: string[],
 *           constraints?: string[], session?: string|null, maxChars?: number }} input
 * @returns {string}
 */
export function composeHandoffSummary({
  header,
  points = [],
  names = [],
  tasks = [],
  constraints = [],
  session = null,
  maxChars = 1200,
} = {}) {
  return [
    header,
    // Constraints sit SECOND, right behind the header: the 1200-char cap truncates the
    // TAIL, and a hard constraint must never be what gets cut.
    constraints.length ? `约束：${constraints.join('；')}` : null,
    points.length ? `要点：${points.join('；')}` : '要点：无',
    names.length ? `人名：${names.join('、')}` : null,
    tasks.length ? `任务：${tasks.join('、')}` : null,
    session ? `会话：${session}` : null,
  ]
    .filter(Boolean)
    .join('；')
    .slice(0, maxChars);
}
