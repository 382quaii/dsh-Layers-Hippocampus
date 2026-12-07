/**
 * v1.10.21 — A 批模块五：逻辑接力（交接之后在同一会话里继续）。
 *
 * 原文要求“原子替换 transcript、清空旧消息”，这在 append-only 的 DSH 会话日志上不可行。
 * 修订版（与本仓库实现一致）：
 *   1. 历史由折叠/官方 compaction 折成锚点（surface replace，日志不动）；
 *   2. 摘要落库后，用**代码拼装**的三件套（L1.5 eventId + 最近真实对话 + 当前任务）
 *      通过 `agent.inject()`/`steer()` 送进下一轮；
 *   3. marker 的 `nextSessionRequired` 清掉，prompt 不再要求“新建对话”；
 *   4. 不调 startSession、不改 sessionId。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { resolveConfig } from '../src/config.js';
import { fakeCtx, tempDir } from './helpers.js';

function seedMarker(dir, overrides = {}) {
  fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'state', 'handoff.json'),
    JSON.stringify({
      schema: 2,
      active: true,
      state: 'active',
      at: Date.now(),
      sessionId: 'session-relay',
      ratio: 0.8,
      threshold: 0.75,
      summaryEventId: 'ev_relay_seeded',
      nextSessionRequired: true,
      tailTurns: [],
      ...overrides,
    }),
  );
}

async function withRuntime(config, body) {
  const dir = tempDir('v11021');
  const fixture = fakeCtx();
  try {
    await apply(fixture.ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      context: { nativeTokenLimit: 1_000_000, autoRolloverThreshold: 0.75, ...(config.context ?? {}) },
      ...Object.fromEntries(Object.entries(config).filter(([key]) => key !== 'context')),
    });
    const runtime = getRuntime(fixture.ctx);
    await runtime.ready;
    return await body({ runtime, dir, fixture });
  } finally {
    fixture.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('v11021 config: handoff.mode defaults to relay (v1.11.5), new-session still accepted, typos rejected', () => {
  assert.equal(resolveConfig({}).handoff.mode, 'relay');
  assert.equal(resolveConfig({ handoff: { mode: 'new-session' } }).handoff.mode, 'new-session');
  assert.throws(
    () => resolveConfig({ handoff: { mode: 'bogus' } }),
    (error) => error.code === 'MEM_E_CONFIG_UNKNOWN_ENUM',
  );
});

test('v11021 relay injects the skeleton and stops asking for a new conversation', async () => {
  await withRuntime({}, async ({ runtime, dir }) => {
    seedMarker(dir);
    const sent = [];
    const agent = {
      status: 'running',
      inject(message) {
        sent.push(message);
      },
    };
    const result = runtime.relayHandoff({ agent });
    assert.equal(result.relayed, true);
    assert.equal(sent.length, 1, 'the skeleton must reach the agent inbox');
    const text = sent[0].content[0].text;
    assert.match(text, /交接骨架/);
    assert.match(text, /ev_relay_seeded/);
    assert.match(text, /不要另开新对话/);
    // The marker stops claiming a new session is required.
    const marker = JSON.parse(fs.readFileSync(path.join(dir, 'state', 'handoff.json'), 'utf8'));
    assert.equal(marker.nextSessionRequired, false);
    assert.equal(marker.relayed, true);
  });
});

test('v11021 the prompt says "continue here" in relay mode and "new conversation" otherwise', async () => {
  await withRuntime({ handoff: { mode: 'relay' } }, async ({ runtime, dir }) => {
    seedMarker(dir);
    runtime.lastPressure = { ratio: 0.8, tokens: 800_000, at: runtime.memory.clock.now() };
    const relay = runtime.promptState();
    assert.match(relay, /就地压缩/);
    assert.doesNotMatch(relay, /请提示用户新建对话续接/);
  });
  // Explicit new-session still keeps the old prompt.
  await withRuntime({ handoff: { mode: 'new-session' } }, async ({ runtime, dir }) => {
    seedMarker(dir);
    runtime.lastPressure = { ratio: 0.8, tokens: 800_000, at: runtime.memory.clock.now() };
    const legacy = runtime.promptState();
    assert.match(legacy, /请提示用户新建对话续接|新建对话续接/);
  });
});

test('v11021 relay: the skeleton message never claims a plugin source kind', async () => {
  // v1.10.15 的宿主崩溃来自第三方插件写 `source.kind = 'plugin'`。relay 注入必须始终
  // 是 `user`，否则默认开启 relay 等于把这个崩溃重新引入。
  const { buildNoticeMessage } = await import('../src/handoff/notice.js');
  const message = buildNoticeMessage('hello');
  assert.equal(message.source.kind, 'user');
  assert.equal(message.role, 'user');
});

test('v11021 relay refuses without an active marker', async () => {
  await withRuntime({}, async ({ runtime }) => {
    const result = runtime.relayHandoff({ agent: { status: 'running', inject() {} } });
    assert.equal(result.relayed, false);
    assert.equal(result.reason, 'no-active-marker');
  });
});
