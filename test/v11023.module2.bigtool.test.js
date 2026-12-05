/**
 * v1.10.23 — A 批模块二：`tool/result` 超过小阈值就折（不必等到 200k，也不必等压力）。
 *
 * 原文（2026-12-02 · 模块二）：“监听 tool/result 事件，当单次输出 > 8000 字符时立刻触发”。
 * 实现约束（本仓库 v1.10.12 R0 起）：不能在一轮请求进行中写 surface，所以“立刻”落在
 * **下一个请求边界**——不需要压力门槛，只要结果大于阈值、且不在最近 protectTurns 轮内，
 * 就把它折成“头 + 尾 + 指针”。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { resolveConfig } from '../src/config.js';
import { liveCompactSession } from '../src/context/liveCompact.js';
import { fakeCtx, tempDir } from './helpers.js';

const BIG = 9_000;

function toolResult(seq, turn, text, tool = 'bash') {
  const data = {
    turn,
    step: 1,
    message: {
      id: `tr-${seq}`,
      role: 'tool',
      source: { kind: 'tool', callId: `call-${seq}`, tool },
      content: [{ type: 'text', text }],
    },
  };
  return [seq, { type: 'tool/result', seq, data }];
}

function fakeSession(entries) {
  const appended = [];
  const events = new Map(entries);
  const nodes = entries.map(([seq]) => seq);
  return {
    appended,
    session: {
      surface: { nodes },
      eventAt: (seq) => events.get(seq) ?? null,
      deriveEventMessage: (event) => (event?.type === 'user/message' ? event.data : event?.data?.message ?? null),
      append(type, data, options) {
        appended.push({ type, data, options });
        return { seq: 20_000 + appended.length };
      },
    },
  };
}

test('v11023 module2: config defaults are 8000 chars with 2 protected turns', () => {
  const resolved = resolveConfig({});
  assert.equal(resolved.context.liveCompact.toolResultChars, 8_000);
  assert.equal(resolved.context.liveCompact.protectTurns, 2);
  assert.equal(resolveConfig({ context: { liveCompact: { toolResultChars: 0 } } }).context.liveCompact.toolResultChars, 0);
});

test('v11023 module2: an OLD big tool result folds at the 8k threshold', () => {
  const { session, appended } = fakeSession([
    toolResult(1, 1, 'x'.repeat(BIG)),
    toolResult(2, 2, 'y'.repeat(100)),
    toolResult(3, 3, 'z'.repeat(100)),
  ]);
  const report = liveCompactSession(session, { thresholdChars: 8_000, protectTurns: 2, maxNodesPerRequest: 4 });
  assert.equal(report.pruned, 1, 'the old result must be pointerized');
  const claim = appended.find((entry) => entry.type === 'compaction/prune');
  const replace = appended.find((entry) => entry.type === 'tool/result');
  assert.ok(claim && replace);
  assert.equal(replace.options.surfaceOp.startSeq, 1);
  const text = replace.data.message.content.map((block) => block.text ?? '').join('\n');
  assert.ok(text.includes('removed'), 'the replacement is the head/tail pointer');
  // head(4000) + tail(2000) + pointer line, i.e. meaningfully smaller than the 9k original.
  assert.ok(text.length < BIG, `pointerized result must shrink (got ${text.length})`);
  assert.ok(text.length <= 6_500, `head/tail/pointer bound exceeded: ${text.length}`);
});

test('v11023 module2: the NEWEST protected turns keep their tool output verbatim', () => {
  const { session, appended } = fakeSession([
    toolResult(1, 1, 'x'.repeat(100)),
    toolResult(2, 2, 'y'.repeat(BIG)),
    toolResult(3, 3, 'z'.repeat(BIG)),
  ]);
  const report = liveCompactSession(session, { thresholdChars: 8_000, protectTurns: 2, maxNodesPerRequest: 4 });
  assert.equal(report.pruned, 0, 'turns 2 and 3 are still live for the model');
  assert.equal(appended.length, 0);
});

test('v11023 module2: protectTurns=0 means even the current turn folds', () => {
  const { session } = fakeSession([toolResult(1, 5, 'x'.repeat(BIG))]);
  const report = liveCompactSession(session, { thresholdChars: 8_000, protectTurns: 0, maxNodesPerRequest: 4 });
  assert.equal(report.pruned, 1);
});

test('v11023 module2: at low pressure the request path still folds a big tool result', async () => {
  const dir = tempDir('v11023');
  const fixture = fakeCtx();
  fixture.services.set('llm', {
    async resolveModelInfo() {
      return { context: { contextWindow: 1_000_000 }, defaultMaxTokens: 32_000 };
    },
  });
  // 20% pressure: far below any fold threshold.
  fixture.services.set('tokenMeter', {
    contextPressure() {
      return { pressureTokens: 200_000, projectedTokens: 200_000, contextWindow: 1_000_000 };
    },
  });
  const surface = fakeSession([
    toolResult(1, 1, 'w'.repeat(BIG)),
    toolResult(2, 2, 'small'),
    toolResult(3, 3, 'small'),
  ]);
  try {
    await apply(fixture.ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      context: { nativeTokenLimit: 1_000_000, autoRolloverThreshold: 0.9, compaction: { mode: 'pointer' } },
    });
    const runtime = getRuntime(fixture.ctx);
    await runtime.ready;
    await runtime.guardRequest({
      agent: { session: surface.session },
      config: { provider: 'deepseek', model: 'deepseek-flash', maxTokens: 32_000 },
    });
    assert.ok((runtime.lastLiveCompact?.pruned ?? 0) > 0, 'live compact must run without waiting for pressure');
    assert.equal(surface.appended.filter((entry) => entry.type === 'tool/result').length, 1);
  } finally {
    fixture.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
