/**
 * 现场取证：把插件自己抛出的异常写成一个本地文件，而不是让宿主替我“猜”。
 *
 * 背景（2026-12-04）：一条会话在上下文到 50–60% 时开始吞输入（`turn/start` 写进去、
 * `user/message` 没写进去、`turn/end` 也没有），关掉海马体插件就消失。也就是说某个
 * 抛在 prompt 组装 / 事件监听 / request 网关里的异常，把宿主的一整轮带走了。DSH 的宿主
 * 日志我们看不到，所以这里留一个**有界**的落盘取证入口：文件名、行号、code 全记下来，
 * 下次复现就不需要再猜是哪一行。
 *
 * 三条硬约束（写日志的东西最容易自己变成故障源）：
 *   1. 永不抛错 —— 取证失败不能影响宿主；
 *   2. 有界 —— 最多 `maxBytes`，超了就改名成 `.1`（覆盖上一份），一个崩溃循环不能写满磁盘；
 *   3. 不写正文 —— 只记消息、code 与栈的前几行；记忆内容不进这个文件。
 */

import fs from 'node:fs';
import path from 'node:path';

export const CRASH_LOG_NAME = 'crash-log.jsonl';
export const CRASH_LOG_MAX_BYTES = 512 * 1024;
const STACK_LINES = 8;

/**
 * @param {string} dataDir 数据目录（写 `<dataDir>/state/crash-log.jsonl`）
 * @param {string} where   入口标识，例如 `systemPrompt/context:memory-state`
 * @param {unknown} error  被拦下的异常
 * @param {{now?: number, maxBytes?: number}} [options]
 * @returns {{ok: boolean, file?: string, reason?: string}}
 */
export function appendCrashLog(dataDir, where, error, { now = Date.now(), maxBytes = CRASH_LOG_MAX_BYTES } = {}) {
  try {
    if (typeof dataDir !== 'string' || dataDir.trim() === '') return { ok: false, reason: 'no-data-dir' };
    const file = path.join(dataDir, 'state', CRASH_LOG_NAME);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > maxBytes) fs.renameSync(file, `${file}.1`);
    } catch {
      /* no file yet, or the rename lost a race: appending is still better than throwing */
    }
    const record = {
      at: Number.isFinite(now) ? now : Date.now(),
      where: String(where ?? 'unknown'),
      code: error && typeof error === 'object' && typeof error.code === 'string' ? error.code : null,
      message: error instanceof Error ? error.message : String(error),
      stack:
        error instanceof Error && typeof error.stack === 'string'
          ? error.stack.split('\n').slice(0, STACK_LINES).join('\n')
          : null,
    };
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`, 'utf8');
    return { ok: true, file };
  } catch (cause) {
    return { ok: false, reason: cause instanceof Error ? cause.message : String(cause) };
  }
}
