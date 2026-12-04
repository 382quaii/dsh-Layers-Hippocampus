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

/**
 * v1.10.15 —— 交接标记能不能「开口」的第二条判据：**新鲜度**。
 *
 * 只用 id 相等判归属有两个洞，2026-12-04 都撞上了：
 *   1. 重启后第一轮拿不到当前会话 id，`markerBelongsToConversation(null, id)` 放行 ——
 *      12-02 的旧标记就是在这一窗口里对 12-04 的会话开口的（“上下文接近上限”的假通知）；
 *   2. 真正的交接完成后，标记的 `sessionId` 仍是**旧**会话，新会话 id 天然不相等 ——
 *      于是该看到提示的新会话反而被挡。
 *
 * 规则：交接是一条**有时效的指令**，不是永久状态。
 *   - 标记属于本会话 → 永远可说（用户可能只是没照做，直到它被消费）；
 *   - 不属于本会话 → 只有在 `staleMs` 之内才算数；过期即静默（持久文件保留给 UI/续接按钮）。
 *
 * @param {object} options
 * @param {{sessionId?: unknown, at?: unknown}} marker 持久标记
 * @param {unknown} currentSessionId 当前会话 id（可能尚未落定 = null）
 * @param {number} now 当前毫秒时间
 * @param {number} staleMs 非本会话标记的最长可信年龄
 * @returns {boolean} true = 这个标记有权在本会话的 prompt 里出现
 */
export function markerMaySpeak({ marker, currentSessionId, now, staleMs }) {
  const markerId = typeof marker?.sessionId === 'string' && marker.sessionId.length > 0 ? marker.sessionId : null;
  const current = typeof currentSessionId === 'string' && currentSessionId.length > 0 ? currentSessionId : null;
  // A KNOWN different conversation never hears it, however fresh the marker is.
  if (markerId !== null && current !== null) return markerId === current;
  // Ownership is unknown (the marker's or this session's id has not landed): freshness
  // is the only evidence left, and an old marker has none.
  const at = Number(marker?.at);
  const age = Number.isFinite(at) ? Number(now) - at : Infinity;
  return Number.isFinite(staleMs) && age <= staleMs;
}
