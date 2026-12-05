/**
 * v1.10.20 — A 批模块四：交接骨架的“最近 N 轮”只收人说的话。
 *
 * 2026-12-05 现场：`state/handoff.json` 的 tailTurns 是
 *   - git 提交回显
 *   - 两段 <system-reminder>（runtime-context / 目录注入）
 * 新会话按“最近几轮”接上下文时，接到的就是这些噪声。
 *
 * 规则：`source.kind === 'user'` 的 user/message 与 assistant/message 才进 tailTurns；
 * skill-catalog、runtime-context、mcp 目录等注入一律不进。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createOrchestratorStub, FakeClock } from './helpers.js';

const { createRuntime } = await import('../index.js');
const { resolveConfig, toMemoryOptions } = await import('../src/config.js');

const T0 = Date.parse('2026-12-05T12:00:00.000Z');

async function withRuntime(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-tail-'));
  const config = resolveConfig({ dataDir: dir, autoMaintainOnBoot: false });
  const runtime = createRuntime({
    config,
    options: toMemoryOptions(config),
    clock: new FakeClock(T0),
    orchestrator: createOrchestratorStub(),
  });
  runtime.start();
  await runtime.ready;
  try {
    return await fn({ runtime, memory: runtime.memory, session: { id: 'session-tail' } });
  } finally {
    await runtime.dispose?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function userEvent(text, kind) {
  return {
    type: 'user/message',
    seq: 1,
    time: T0,
    data: { id: `u-${kind}-${text.length}`, role: 'user', source: { kind }, content: [{ type: 'text', text }] },
  };
}

function assistantEvent(text) {
  return {
    type: 'assistant/message',
    seq: 2,
    time: T0,
    data: {
      turn: 1,
      step: 1,
      message: { id: 'a-1', role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }] },
    },
  };
}

test('v11020 tailTurns records a real user message', async () => {
  await withRuntime(async ({ memory, session }) => {
    await memory.captureSessionEvent(session, userEvent('请把交接阈值改成 75%', 'user'));
    const turns = memory.recentTurns(5);
    assert.equal(turns.length, 1);
    assert.equal(turns[0].role, 'user');
    assert.match(turns[0].text, /75%/);
  });
});

test('v11020 tailTurns ignores catalog / runtime-context injections', async () => {
  await withRuntime(async ({ memory, session }) => {
    await memory.captureSessionEvent(session, userEvent('skill catalog body'.repeat(200), 'skill-catalog'));
    await memory.captureSessionEvent(session, userEvent('<system-reminder>runtime context</system-reminder>', 'runtime-context'));
    await memory.captureSessionEvent(session, userEvent('目录注入：工作区文件列表', 'catalog'));
    assert.deepEqual(memory.recentTurns(5), [], 'injections must never become "the last things said"');
  });
});

test('v11020 tailTurns still records assistant replies', async () => {
  await withRuntime(async ({ memory, session }) => {
    await memory.captureSessionEvent(session, assistantEvent('好，阈值已改到 75%。'));
    const turns = memory.recentTurns(5);
    assert.equal(turns.length, 1);
    assert.equal(turns[0].role, 'assistant');
  });
});
