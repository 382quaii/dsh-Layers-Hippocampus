/**
 * v1.9.10 — handoff visibility and contract (C3 / C4).
 *
 * The 2026-12-01 incident was diagnosed four times as a crash, a deadlock and a network
 * problem, because a handoff is INVISIBLE: the only observable was "it stopped replying".
 * This release makes three facts durable:
 *
 *   1. the marker says the conversation is EXPECTED to move (`nextSessionRequired`),
 *   2. the person is actually told, through the one legal channel (`agent.inject()`),
 *   3. a missing `commands` service is reported instead of swallowed.
 *
 * Legal-channel note (dsh-doc `practices.md` §21): a plugin may NOT append a
 * `system/message`; `agent.inject()` is the supported way in, and it is recorded as
 * `agent/inbox/spliced`. The model reads it too, which is why the policy forbids echoing.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { fakeCtx, makeMemory, tempDir } from './helpers.js';

const WINDOW = 1_000_000;

// ---------------------------------------------------------------------------
// 1. marker v2 (engine level)
// ---------------------------------------------------------------------------

async function withMemory(body) {
  const fixture = await makeMemory({ dir: tempDir('v1100') });
  try {
    return await body(fixture);
  } finally {
    fixture.cleanup();
  }
}

test('v1100 a successful handoff writes marker v2 with the contract fields', async () => {
  await withMemory(async ({ memory, clock }) => {
    const now = clock.now();
    // A handoff with nothing to distil degrades by design; give it one eligible event so
    // this test exercises the SUCCESS shape.
    await memory.remember({
      content: 'fixture: an eligible episode for the handoff tail',
      tags: ['test:handoff'],
      salience: 0.9,
      eventTime: now,
    });
    await memory.checkHandoff({
      now,
      force: true,
      reason: 'hard-stop',
      visibleNotice: { sent: true, channel: 'inject', at: now },
    });
    const marker = JSON.parse(fs.readFileSync(memory.handoffPath(), 'utf8'));
    assert.equal(marker.schema, 2);
    assert.equal(marker.nextSessionRequired, true, 'a summary exists: move on');
    assert.equal(marker.reason, 'hard-stop');
    assert.match(marker.handoffEpoch, /:\d+$/, 'epoch = session + pressure band');
    assert.deepEqual(
      { sent: marker.visibleNotice.sent, channel: marker.visibleNotice.channel },
      { sent: true, channel: 'inject' },
      'the marker records whether the person was actually told',
    );
  });
});

test('v1100 a FAILED distillation must not claim the conversation was handed off', async () => {
  await withMemory(async ({ memory, clock }) => {
    await memory.checkHandoff({ now: clock.now(), force: true, distill: false });
    const marker = JSON.parse(fs.readFileSync(memory.handoffPath(), 'utf8'));
    assert.equal(marker.degraded, true);
    assert.equal(marker.nextSessionRequired, false, 'nothing was distilled, so staying is correct');
    assert.equal(marker.visibleNotice, null);
  });
});

test('v1100 a v1 marker still reads, with the new fields defaulted', async () => {
  await withMemory(async ({ memory, clock }) => {
    const legacy = {
      schema: 1,
      active: true,
      state: 'active',
      at: clock.now(),
      sessionId: 'session-legacy',
      tokens: 700000,
      ratio: 0.7,
      summaryEventId: 'ev_legacy',
    };
    fs.mkdirSync(path.dirname(memory.handoffPath()), { recursive: true });
    fs.writeFileSync(memory.handoffPath(), JSON.stringify(legacy));
    const state = memory.handoffState();
    assert.equal(state.active, true);
    assert.equal(state.nextSessionRequired, false, 'unknown must never read as "true"');
    assert.equal(state.handoffEpoch, null);
    assert.equal(state.reason, null);
    assert.equal(state.visibleNotice, null);
  });
});

// ---------------------------------------------------------------------------
// 2. the notice (host level)
// ---------------------------------------------------------------------------

function pressureHost(tokens) {
  const host = fakeCtx();
  host.services.set('llm', {
    async resolveModelInfo() {
      return { context: { contextWindow: WINDOW }, defaultMaxTokens: 32_000 };
    },
  });
  host.services.set('tokenMeter', {
    contextPressure() {
      return { pressureTokens: tokens, projectedTokens: tokens, contextWindow: WINDOW };
    },
  });
  return host;
}

function noticeAgent(hooks = {}) {
  const injected = [];
  return {
    id: 'agent-v1100',
    session: { id: 'session-v1100', surface: { nodes: [] } },
    inject(blocks) {
      injected.push(blocks);
      hooks.onInject?.();
    },
    injected,
  };
}

async function withRuntime({ tokens, agent, mutateHost = null }, body) {
  const dir = tempDir('v1100h');
  const host = pressureHost(tokens);
  if (mutateHost) mutateHost(host);
  try {
    await apply(host.ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      context: { nativeTokenLimit: WINDOW, autoRolloverThreshold: 0.6, statePointer: { enabled: true } },
    });
    const runtime = getRuntime(host.ctx);
    await runtime.ready;
    const request = { agent, config: { provider: 'p', model: 'm', maxTokens: 32_000 } };
    return await body({ runtime, host, request });
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('v1100 the person is told BEFORE the blocking distillation, via agent.inject', async () => {
  const agent = noticeAgent();
  let injectedBeforeOutcome = null;
  await withRuntime({ tokens: 860_000, agent }, async ({ runtime, request }) => {
    agent.inject = (blocks) => {
      // The whole point of "before": the handoff must not have completed yet.
      if (injectedBeforeOutcome === null) injectedBeforeOutcome = runtime.lastForcedHandoff === undefined;
      agent.injected.push(blocks);
    };
    await runtime.guardRequest(request);
    assert.equal(injectedBeforeOutcome, true, 'the notice must land before the run, not after it');
    assert.ok(agent.injected.length >= 1);
    const text = agent.injected.map((block) => (typeof block === 'string' ? block : JSON.stringify(block))).join('\n');
    assert.match(text, /\[系统通知\]/);
    assert.ok(runtime.lastHandoffNotice?.sent, 'the notice outcome is recorded');
  });
});

test('v1100 the marker records the notice channel, so silence is visible', async () => {
  const agent = noticeAgent();
  await withRuntime({ tokens: 860_000, agent }, async ({ runtime, request }) => {
    await runtime.guardRequest(request);
    const marker = runtime.memory.handoffState();
    assert.equal(marker.visibleNotice?.sent, true);
    assert.equal(marker.visibleNotice?.channel, 'inject');
  });
});

test('v1100 an agent without inject() degrades to channel none instead of throwing', async () => {
  const agent = { id: 'plain', session: { id: 'session-v1100', surface: { nodes: [] } } };
  await withRuntime({ tokens: 860_000, agent }, async ({ runtime, request }) => {
    await runtime.guardRequest(request);
    const marker = runtime.memory.handoffState();
    assert.equal(marker.visibleNotice?.sent, false);
    assert.equal(runtime.lastHandoffNotice?.channel, 'none');
  });
});

test('v1100 the policy forbids echoing a system notice', async () => {
  await withRuntime({ tokens: 100_000, agent: noticeAgent() }, async ({ host }) => {
    const policy = host.sections.find((section) => section.name === 'memory:policy');
    assert.ok(policy, 'the policy section exists');
    const text = policy.text();
    assert.match(text, /\[系统通知\]/);
    assert.match(text, /不要复述/);
  });
});

// ---------------------------------------------------------------------------
// 3. a missing commands service is reported (C4)
// ---------------------------------------------------------------------------

test('v1100 without a commands service the loss is loud and visible in the state line', async () => {
  const warnings = [];
  const agent = noticeAgent();
  await withRuntime(
    {
      tokens: 100_000,
      agent,
      mutateHost: (host) => {
        host.services.delete('commands');
        host.ctx.logger.warn = (message) => warnings.push(String(message));
      },
    },
    async ({ runtime }) => {
      assert.equal(runtime.commandsAvailable, false);
      assert.ok(
        warnings.some((line) => line.includes('/memory is NOT registered')),
        'the warning names the actual consequence, not just the missing service',
      );
      assert.match(runtime.statePointerText(), /cmd=off/);
      const panel = await runtime.status();
      assert.equal(panel.commands.available, false);
    },
  );
});

test('v1100 with a commands service nothing is reported', async () => {
  await withRuntime({ tokens: 100_000, agent: noticeAgent() }, async ({ runtime, host }) => {
    assert.equal(runtime.commandsAvailable, true);
    assert.equal(runtime.statePointerText().includes('cmd=off'), false);
    const names = [...host.commands.list?.() ?? []].map((definition) => definition.name);
    const list = host.commands.list();
    assert.ok(list.length >= 1, 'at least the /memory command registered');
    assert.ok(names.length >= 1);
  });
});
