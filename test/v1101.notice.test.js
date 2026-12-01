/**
 * v1.9.11 — the notice contract, verified against the INSTALLED Agent sources.
 *
 * 1.9.10 conflated three different outcomes into `channel: 'none'`:
 *   (a) `inject()` threw, (b) `inject()` succeeded but the message shape was wrong, and
 *   (c) `inject()` succeeded but the driver was idle and never claimed it.
 *
 * The installed contract (`@deepseek-ai/dsh-agent/src/runtime-types.ts`) settles all
 * three: `inject(message: UserMessage)` takes ONE message object; a running driver
 * claims it at the next step boundary; an IDLE driver leaves it pending until
 * `followup`/`steer` wakes it. `steer` is documented as "an idle driver starts a turn".
 *
 * These tests pin: the message shape, the running/idle channel choice, the split between
 * `injectThrew` and `claimed`, and the marker recording both.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { buildNoticeMessage, deliverNotice, NOTICE_ID_PREFIX } from '../src/handoff/notice.js';
import { fakeCtx, makeMemory, tempDir } from './helpers.js';

const WINDOW = 1_000_000;

// ---------------------------------------------------------------------------
// 1. the message shape (no guessing)
// ---------------------------------------------------------------------------

test('v1101 the notice is a UserMessage, not a string and not content blocks', () => {
  const message = buildNoticeMessage('[系统通知] hello', { id: 'fixed-id', now: 123 });
  assert.equal(message.id, 'fixed-id');
  assert.equal(message.role, 'user');
  assert.deepEqual(message.source, { kind: 'user' });
  assert.deepEqual(message.content, [{ type: 'text', text: '[系统通知] hello' }]);

  const generated = buildNoticeMessage('x');
  assert.match(generated.id, new RegExp(`^${NOTICE_ID_PREFIX}`));
  assert.equal(typeof generated.content[0].text, 'string');
});

// ---------------------------------------------------------------------------
// 2. channel choice: running -> inject, idle -> steer
// ---------------------------------------------------------------------------

function agentWith({ status = 'running', inject = null, steer = null } = {}) {
  const calls = [];
  const agent = { id: 'agent-v1101', status };
  if (inject !== null) agent.inject = (message) => { calls.push(['inject', message]); if (inject) throw inject; };
  if (steer !== null) agent.steer = (message) => { calls.push(['steer', message]); if (steer) throw steer; };
  return { agent, calls };
}

test('v1101 a RUNNING driver gets inject() and the call is reported as delivered-to-inbox', () => {
  const { agent, calls } = agentWith({ status: 'running', inject: false });
  const outcome = deliverNotice(agent, 'hello');
  assert.equal(outcome.channel, 'inject');
  assert.equal(outcome.sent, true);
  assert.equal(outcome.injectThrew, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'inject');
  assert.equal(calls[0][1].role, 'user', 'the injected value is a message object');
});

test('v1101 an IDLE driver gets steer(), because inject() would never be claimed', () => {
  const { agent, calls } = agentWith({ status: 'idle', inject: false, steer: false });
  const outcome = deliverNotice(agent, 'hello');
  assert.equal(outcome.channel, 'steer', 'an idle driver only wakes for followup/steer');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'steer');
  assert.equal(outcome.status, 'idle');
});

test('v1101 an idle driver WITHOUT steer() still injects (and says so)', () => {
  const { agent } = agentWith({ status: 'idle', inject: false });
  const outcome = deliverNotice(agent, 'hello');
  assert.equal(outcome.channel, 'inject', 'the only available channel is still tried');
  assert.equal(outcome.sent, true);
});

test('v1101 a throwing inject() is reported separately and falls back to steer()', () => {
  const { agent, calls } = agentWith({ status: 'running', inject: new TypeError('bad message'), steer: false });
  const outcome = deliverNotice(agent, 'hello');
  assert.equal(outcome.channel, 'steer', 'the fallback carried it');
  assert.equal(outcome.injectThrew, true, 'THE throw is its own signal');
  assert.match(outcome.error, /TypeError: bad message/);
  assert.deepEqual(calls.map((call) => call[0]), ['inject', 'steer']);
});

test('v1101 no inject and no steer is channel none, and that is NOT a throw', () => {
  const outcome = deliverNotice({ id: 'plain', status: 'running' }, 'hello');
  assert.equal(outcome.channel, 'none');
  assert.equal(outcome.sent, false);
  assert.equal(outcome.injectThrew, false, 'a missing method is not an error');
  assert.equal(outcome.error, null);
});

// ---------------------------------------------------------------------------
// 3. the marker records both signals
// ---------------------------------------------------------------------------

test('v1101 the marker carries injectThrew and an UNKNOWN claim, then the claim patches it', async () => {
  const fixture = await makeMemory({ dir: tempDir('v1101') });
  try {
    const { memory, clock } = fixture;
    const now = clock.now();
    await memory.remember({ content: 'eligible episode', tags: ['test:notice'], salience: 0.9, eventTime: now });
    await memory.checkHandoff({
      now,
      force: true,
      reason: 'hard-stop',
      visibleNotice: {
        sent: true,
        channel: 'inject',
        injectThrew: false,
        error: null,
        claimed: null,
        at: now,
      },
    });

    const written = JSON.parse(fs.readFileSync(memory.handoffPath(), 'utf8'));
    assert.equal(written.visibleNotice.injectThrew, false);
    assert.equal(written.visibleNotice.claimed, null, 'the claim arrives later; null means "not observed yet"');

    const patched = memory.updateHandoffVisibleNotice({ claimed: true, claimedAt: now + 5 });
    assert.equal(patched.visibleNotice.claimed, true);
    const onDisk = JSON.parse(fs.readFileSync(memory.handoffPath(), 'utf8'));
    assert.equal(onDisk.visibleNotice.claimed, true, 'the durable record is patched, not just memory');
    assert.equal(onDisk.nextSessionRequired, true, 'the rest of the marker survives the patch');
  } finally {
    fixture.cleanup();
  }
});

test('v1101 a marker without a notice is not patched into existence', async () => {
  const fixture = await makeMemory({ dir: tempDir('v1101b') });
  try {
    await fixture.memory.checkHandoff({ now: fixture.clock.now(), force: true, distill: false });
    assert.equal(fixture.memory.updateHandoffVisibleNotice({ claimed: true }), null);
  } finally {
    fixture.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 4. end to end: the handoff path delivers a real message object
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

test('v1101 the handoff notice reaches the inbox as a UserMessage and a claim is recorded', async () => {
  const dir = tempDir('v1101c');
  const host = pressureHost(860_000);
  const injected = [];
  const agent = {
    id: 'agent-v1101c',
    status: 'running',
    session: { id: 'session-v1101c', surface: { nodes: [] } },
    inject(message) {
      injected.push(message);
    },
  };
  try {
    await apply(host.ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      context: { nativeTokenLimit: WINDOW, autoRolloverThreshold: 0.6 },
    });
    const runtime = getRuntime(host.ctx);
    await runtime.ready;
    await runtime.guardRequest({
      agent,
      config: { provider: 'p', model: 'm', maxTokens: 32_000 },
    });

    assert.ok(injected.length >= 1);
    const first = injected[0];
    assert.equal(typeof first, 'object');
    assert.equal(first.role, 'user');
    assert.equal(Array.isArray(first.content), true);
    assert.match(first.content[0].text, /^\[系统通知\]/);

    // The claim arrives at the next step boundary. Simulate the host event for the
    // notice the MARKER recorded (the "starting" one fires before the distillation).
    const markerBefore = runtime.memory.handoffState();
    const claimedId = markerBefore.visibleNotice.messageId;
    assert.ok(claimedId, 'the marker records which inbox message carried the notice');
    runtime.hostBridge.onNoticeClaimed({ message: { id: claimedId } });
    assert.equal(runtime.noticeClaims.get(claimedId)?.claimed, true);
    const marker = runtime.memory.handoffState();
    assert.equal(marker.visibleNotice.claimed, true, 'the durable marker learns about the claim too');
  } finally {
    host.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
