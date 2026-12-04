/**
 * v1.10.14 —— 交接标记的「归属」判定。
 *
 * 现场（2026-12-04）：`state/handoff.json` 里躺着一张 12-02 的标记 ——
 * `sessionId: session-341231cd`、`nextSessionRequired: true`、`ratio: 0.63`、
 * `state: consumed`。它是持久文件，会被**任何**一条会话的 prompt 组装读到；而用户观察到的
 * 触发条件是「上下文到 50–60%」，正好是这条旧标记自称的压力档。
 *
 * 规则只有一条：**写给别的会话的标记不许在本会话里开口**。缺少任何一侧的 id 时按
 * “未知”处理并放行（宁可少拦一次，也不要在会话 id 尚未落定时吞掉真正的交接提示）。
 */

/**
 * @param {unknown} markerSessionId 标记里的会话 id
 * @param {unknown} currentSessionId 当前会话 id
 * @returns {boolean} true = 这个标记有权在本会话的 prompt 里出现
 */
export function markerBelongsToConversation(markerSessionId, currentSessionId) {
  const marker = typeof markerSessionId === 'string' && markerSessionId.length > 0 ? markerSessionId : null;
  const current = typeof currentSessionId === 'string' && currentSessionId.length > 0 ? currentSessionId : null;
  if (marker === null || current === null) return true;
  return marker === current;
}
