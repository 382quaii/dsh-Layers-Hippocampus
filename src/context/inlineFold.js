/**
 * B 批（2026-12-02）—— 折叠从"请求路径"搬到事件与空闲两条通道。
 *
 * 这两条通道各自只需要一个纯决策：
 *   - 事件驱动（模块二）：一条 tool/result 超阈值就立刻原地折叠，不看整窗水位；
 *   - 空闲折叠（模块三）：没有新请求时，靠会话事件流把水位收敛回目标值，
 *     而不是"只在请求路径折"——闲置会话永远卡在超额，活跃会话每 4.5 分钟卡一次。
 *
 * 决策是纯函数：接线（surface replace / setImmediate / backoff 写入）在 index.js，
 * 这样"该不该折"可以脱离浏览器与宿主单测。
 */

export const INLINE_FOLD_DEFAULTS = Object.freeze({ enabled: false, thresholdChars: 8000 });

/**
 * 一条工具结果是否该被立即折叠？
 *
 * @param {{ enabled?: boolean, type?: string|null, chars?: number, thresholdChars?: number }} input
 * @returns {{ fold: boolean, reason: string, chars?: number, thresholdChars?: number }}
 */
export function shouldInlineFold({ enabled = false, type = null, chars = 0, thresholdChars = 0 } = {}) {
  if (enabled !== true) return { fold: false, reason: 'disabled' };
  if (type !== 'tool/result') return { fold: false, reason: 'not-a-tool-result' };
  const size = Number.isFinite(chars) && chars > 0 ? chars : 0;
  const limit =
    Number.isFinite(thresholdChars) && thresholdChars > 0 ? thresholdChars : INLINE_FOLD_DEFAULTS.thresholdChars;
  if (size < limit) return { fold: false, reason: 'below-threshold' };
  return { fold: true, reason: 'oversized-tool-result', chars: size, thresholdChars: limit };
}

/** How old a host pressure reading may be and still justify an idle fold. */
export const PRESSURE_FRESH_MS = 5 * 60_000;

/**
 * 空闲折叠的门：忙、读数不新、有 backoff、低于阈值，都不折。
 *
 * @param {{ ratio?: number|null, threshold?: number, backoffUntil?: number|null, now?: number,
 *           busy?: boolean, pressureFresh?: boolean }} input
 * @returns {{ fold: boolean, reason: string }}
 */
export function idleFoldPlan({
  ratio = null,
  threshold = 0.85,
  backoffUntil = null,
  now = 0,
  busy = false,
  pressureFresh = false,
} = {}) {
  if (busy) return { fold: false, reason: 'busy' };
  if (pressureFresh !== true) return { fold: false, reason: 'stale-pressure' };
  if (!Number.isFinite(ratio)) return { fold: false, reason: 'no-pressure' };
  if (backoffUntil !== null && Number.isFinite(Number(backoffUntil)) && Number(backoffUntil) > Number(now)) {
    return { fold: false, reason: 'backoff' };
  }
  const limit = Number.isFinite(threshold) && threshold > 0 ? threshold : 0.85;
  if (ratio < limit) return { fold: false, reason: 'below-threshold' };
  return { fold: true, reason: 'idle-fold-due' };
}
