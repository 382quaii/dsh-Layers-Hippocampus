/**
 * v1.14.3 — hard-lesson gates evaluated by `ctx.tools.guard()`.
 *
 * A guard is synchronous and monotonic: returning a reason denies the call AFTER
 * `tools/pre-execute` and approval, and no later listener can turn it into permission.
 * Only deterministic checks belong here — a lesson becomes code only when its
 * trigger is unambiguous (npm publish with a guessed OTP or a cache override).
 */

const SHELL_TOOL = /^(?:pwsh|powershell|bash|sh|cmd|shell|terminal|run_code|execute_code)$/i;

function commandText(execution) {
  const args = execution?.arguments ?? execution?.args ?? {};
  if (typeof args === 'string') return args;
  const parts = [];
  for (const key of ['command', 'script', 'cmd', 'code', 'input', 'content']) {
    if (typeof args?.[key] === 'string') parts.push(args[key]);
  }
  if (parts.length === 0 && args && typeof args === 'object') {
    for (const value of Object.values(args)) if (typeof value === 'string') parts.push(value);
  }
  return parts.join('\n');
}

export function evaluateHardLessonGate(execution, hardTags = null) {
  try {
    const has = (tag) => (hardTags instanceof Set ? hardTags.has(tag) : Boolean(hardTags && hardTags[tag]));
    if (!has('lesson:npm-publish')) return undefined;
    const name = String(execution?.name ?? execution?.tool ?? '');
    if (!SHELL_TOOL.test(name) && !/(shell|pwsh|bash|terminal)/i.test(name)) return undefined;
    const text = commandText(execution);
    if (!text) return undefined;
    // Only publish commands are in scope for this lesson.
    if (!/\b(?:npm|pnpm|yarn)\b[^\n;&|]{0,80}\bpublish\b/i.test(text)) return undefined;
    if (/--otp(?:=|\s|$)/i.test(text)) {
      return 'lesson:npm-publish：禁止自行填写/猜测 OTP —— 让用户在浏览器完成安全密钥认证（npm login --auth-type=web）。';
    }
    if (/--cache(?:=|\s|$)/i.test(text) || /NPM_CONFIG_CACHE\s*=/i.test(text)) {
      return 'lesson:npm-publish：不要覆盖 NPM_CONFIG_CACHE / --cache。';
    }
    return undefined;
  } catch {
    return undefined;
  }
}
