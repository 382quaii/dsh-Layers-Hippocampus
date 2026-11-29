/**
 * v1.9.1 — Dream gets a real LLM on a fresh install.
 *
 * The problem this locks down: Dream used to require `dream.llm.{baseUrl,model}`
 * in the profile (plus an `apiKey` that the UI deliberately refuses to accept), so
 * on every stock install it silently ran the deterministic local merge — 59 runs,
 * 59 `llmFallback`, `llmConfigured:false`. DSH ALREADY has a signed-in model, so
 * the fix is a transport, not a credential: call `ctx.get('llm')` with the default
 * model selection.
 *
 * What is asserted here:
 *   1. `llmPath()` chooses host > http > null, and `useHost:false` really disables
 *      the host leg (a user must be able to keep offline work off their quota);
 *   2. a Host call distils WITHOUT any fetch — the old code would have thrown
 *      `llm-not-configured` here;
 *   3. the transport is shared with the failure discipline: a throwing host model
 *      degrades locally, warns, and counts toward the circuit breaker exactly the
 *      way an HTTP failure does;
 *   4. the runtime wires a real `llm` service into the memory engine, so
 *      `dreamStatus().llmPath === 'host'` on a profile with no dream.llm config.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { apply, getRuntime } from '../index.js';
import { Memory } from '../src/memory.js';
import { DREAM_FALLBACK_CODE, resolveDreamConfig, resolveUseHost, llmPath, isLlmConfigured } from '../src/dream.js';
import { resolveConfig } from '../src/config.js';
import { DAY_MS, T0, logRecords, tempDir } from './helpers.js';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** A host-model seam that answers with fixed text and records what it was asked. */
function hostStub({ text = '```json\n{"summary":"宿主模型提炼出的结论","confidence":0.9}\n```', fail = null } = {}) {
  const calls = [];
  return {
    calls,
    available: () => true,
    describe: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
    chat: async ({ system, user, maxTokens, signal }) => {
      calls.push({ system, user, maxTokens, hasSignal: Boolean(signal) });
      if (fail) throw fail;
      return text;
    },
  };
}

/** `fetch` that fails the test if the host path ever reaches the network. */
function forbiddenFetch() {
  return async () => {
    throw new Error('the host transport must not call fetch');
  };
}

async function seed(memory, tag, count = 3) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const result = await memory.remember({
      content: `${tag} 第 ${index + 1} 次：发布门禁里 upstream timed out`,
      tags: [tag],
      salience: 0.9,
      eventTime: T0 + index * 1000,
    });
    ids.push(result.eventId);
  }
  return ids;
}

function collectingLogger() {
  const lines = [];
  return { lines, info() {}, warn: (line) => lines.push(String(line)), error: (line) => lines.push(String(line)) };
}

/** A Memory opened directly, with (or without) a host seam. */
async function openMemory({ hostLlm = null, dream = {} } = {}) {
  const dir = tempDir('dream-host');
  const memory = await Memory.open({
    dataDir: dir,
    config: { dream: { minGroupSize: 2, ...dream } },
    hostLlm,
  });
  return {
    dir,
    memory,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/* ------------------------------------------------------------------ */
/* 1. transport selection                                              */
/* ------------------------------------------------------------------ */

test('v191 config: useHost defaults on and DSH_DREAM_LLM_HOST can turn it off', () => {
  assert.equal(resolveDreamConfig({}).llm.useHost, true, 'a fresh install uses the host model');
  assert.equal(resolveDreamConfig({ llm: { useHost: false } }).llm.useHost, false);
  assert.equal(resolveDreamConfig({ llm: { useHost: true } }).llm.useHost, true);
  // env is the deployment seam (no profile edit) — the config key always wins.
  assert.equal(resolveUseHost(undefined, { DSH_DREAM_LLM_HOST: '0' }), false);
  assert.equal(resolveUseHost(undefined, { DSH_DREAM_LLM_HOST: 'false' }), false);
  assert.equal(resolveUseHost(undefined, { DSH_DREAM_LLM_HOST: '1' }), true);
  assert.equal(resolveUseHost(undefined, {}), true);
  assert.equal(resolveUseHost(true, { DSH_DREAM_LLM_HOST: '0' }), true, 'explicit config beats the env');

  // The resolved profile config carries the key, and a non-boolean is fail-fast.
  const resolved = resolveConfig({});
  assert.equal(resolved.dream.llm.useHost, true);
  assert.throws(
    () => resolveConfig({ dream: { llm: { useHost: 'yes' } } }),
    (error) => error.code === 'MEM_E_CONFIG_INVALID_TYPE',
  );
});

test('v191 config: llmPath prefers the host, falls back to http, then to null', () => {
  const hostOnly = { useLlm: true, llm: { useHost: true } };
  const httpOnly = { useLlm: true, llm: { useHost: true, baseUrl: 'https://llm.example/v1', model: 'm' } };
  const hostOff = { useLlm: true, llm: { useHost: false, baseUrl: 'https://llm.example/v1', model: 'm' } };
  const off = { useLlm: false, llm: { useHost: true } };

  assert.equal(llmPath(hostOnly, true), 'host', 'host model + host allowed');
  assert.equal(llmPath(hostOnly, false), null, 'no host seam and no endpoint');
  assert.equal(llmPath(httpOnly, true), 'host', 'host wins when both are available');
  assert.equal(llmPath(httpOnly, false), 'http', 'endpoint is the fallback');
  assert.equal(llmPath(hostOff, true), 'http', 'useHost:false really disables the host leg');
  assert.equal(llmPath(hostOff, false), 'http');
  assert.equal(llmPath(off, true), null, 'useLlm:false disables the whole LLM leg');

  // isLlmConfigured keeps its old, narrower meaning: an explicit endpoint exists.
  assert.equal(isLlmConfigured(hostOnly.llm), false);
  assert.equal(isLlmConfigured(httpOnly.llm), true);
});

/* ------------------------------------------------------------------ */
/* 2. the host path actually distils                                   */
/* ------------------------------------------------------------------ */

test('v191 host: a Dream run distils through the Host model with no fetch and no config', async () => {
  const hostLlm = hostStub();
  const fixture = await openMemory({ hostLlm });
  try {
    const sourceIds = await seed(fixture.memory, 'error:timeout');
    const logger = collectingLogger();
    // fetchImpl throws: reaching the network would be a bug in the host path.
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS, logger, fetchImpl: forbiddenFetch() });

    assert.equal(report.status, 'ok');
    assert.equal(report.merged, 1);
    assert.equal(report.results[0].distilledBy, 'llm', 'the host model did the distillation');
    assert.equal(report.results[0].fallbackReason, null);
    assert.equal(hostLlm.calls.length, 1, 'exactly one host call');
    assert.equal(hostLlm.calls[0].hasSignal, true, 'the host call carries a cancellable signal');
    assert.ok(hostLlm.calls[0].maxTokens > 0);
    assert.ok(hostLlm.calls[0].user.includes('error:timeout'), 'the prompt names the group tag');
    assert.deepEqual(logger.lines, [], 'a successful host call must not warn');

    const record = logRecords(fixture.dir).find((entry) => entry.meta?.dream === true);
    assert.equal(record.content, '宿主模型提炼出的结论');
    assert.equal(record.meta.distilled_by, 'llm');
    assert.equal(record.meta.confidence, 0.9);
    assert.deepEqual([...record.meta.source_event_ids].sort(), [...sourceIds].sort());

    // status tells the operator WHICH transport ran, not just "configured".
    const status = fixture.memory.dreamStatus();
    assert.equal(status.llmConfigured, true);
    assert.equal(status.llmPath, 'host');
    assert.equal(status.hostLlm, true);
    assert.equal(status.stats.llmSuccess, 1);
    assert.equal(status.stats.llmFallback, 0);
  } finally {
    fixture.cleanup();
  }
});

test('v191 host: useHost:false keeps offline work off the host model even when it is available', async () => {
  const hostLlm = hostStub();
  const fixture = await openMemory({ hostLlm, dream: { llm: { useHost: false } } });
  try {
    await seed(fixture.memory, 'error:oom');
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS, logger: collectingLogger() });
    assert.equal(report.results[0].distilledBy, 'local');
    assert.equal(report.results[0].fallbackReason, 'llm-not-configured');
    assert.equal(hostLlm.calls.length, 0, 'the host model must not be called');
    assert.equal(fixture.memory.dreamStatus().llmPath, null);
  } finally {
    fixture.cleanup();
  }
});

test('v191 host: no seam and no endpoint is reported as not-configured, not as an error', async () => {
  const fixture = await openMemory({ hostLlm: null });
  try {
    await seed(fixture.memory, 'error:rate');
    const logger = collectingLogger();
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS, logger });
    assert.equal(report.results[0].distilledBy, 'local');
    assert.equal(report.results[0].fallbackReason, 'llm-not-configured');
    const status = fixture.memory.dreamStatus();
    assert.equal(status.llmConfigured, false);
    assert.equal(status.llmPath, null);
    assert.equal(status.hostLlm, false);
    assert.ok(logger.lines.some((line) => line.includes(DREAM_FALLBACK_CODE)));
  } finally {
    fixture.cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 3. the host path shares the failure discipline                      */
/* ------------------------------------------------------------------ */

test('v191 host: a throwing host model degrades locally and counts toward the breaker', async () => {
  const hostLlm = hostStub({ fail: Object.assign(new Error('quota exceeded'), { code: 'insufficient_quota' }) });
  const fixture = await openMemory({ hostLlm, dream: { failureThreshold: 1, cooldownMinutes: 60 } });
  try {
    await seed(fixture.memory, 'error:quota');
    const logger = collectingLogger();
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS, logger });

    assert.equal(report.results[0].distilledBy, 'local', 'the run still completes');
    assert.equal(report.results[0].fallbackReason, 'llm-error');
    assert.ok(logger.lines.some((line) => line.includes(DREAM_FALLBACK_CODE)), 'the fallback warns');
    assert.ok(fixture.memory.dreamStatus().lastFallback, 'the reason is recorded');
    // failureThreshold:1 => the breaker is now open, exactly like an HTTP failure.
    assert.equal(fixture.memory.dreamStatus().circuit.state, 'open');

    // A second run inside the cooldown must not call the host again.
    const before = hostLlm.calls.length;
    await fixture.memory.executeDream({ now: T0 + 2 * DAY_MS, logger: collectingLogger() });
    assert.equal(hostLlm.calls.length, before, 'an open breaker does not call the model');
  } finally {
    fixture.cleanup();
  }
});

test('v191 host: an empty host answer is a format failure, not a silent empty summary', async () => {
  const hostLlm = hostStub({ text: '   ' });
  const fixture = await openMemory({ hostLlm });
  try {
    await seed(fixture.memory, 'error:empty');
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS, logger: collectingLogger() });
    assert.equal(report.results[0].distilledBy, 'local');
    assert.equal(report.results[0].fallbackReason, 'llm-error');
  } finally {
    fixture.cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 4. the runtime really wires it                                      */
/* ------------------------------------------------------------------ */

/** Fake Host context carrying an `llm` service and a default model selection. */
function fakeCtx({ llm, selection, dream = {} } = {}) {
  const services = new Map();
  if (llm) services.set('llm', llm);
  if (selection) services.set('agentDefaultModel', { currentSelection: () => selection });
  const effects = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    tools: { register: () => () => {} },
    systemPrompt: { section: () => () => {}, context: () => () => {} },
    effect(factory) {
      const disposer = factory();
      effects.push(disposer);
      return disposer;
    },
    get(name) {
      return services.get(name) ?? null;
    },
    inject(_deps, callback) {
      callback(ctx);
      return () => {};
    },
    async dispose() {
      for (const disposer of effects.reverse()) {
        if (typeof disposer === 'function') await disposer();
      }
    },
  };
  ctx.root = ctx;
  return ctx;
}

async function withRuntime(options, run) {
  const dir = tempDir('dream-host-runtime');
  const ctx = fakeCtx(options);
  try {
    await apply(ctx, {
      dataDir: dir,
      maintenanceCron: '0 */6 * * *',
      autoMaintainOnBoot: false,
      ...(options.dream ? { dream: options.dream } : {}),
    });
    const runtime = getRuntime(ctx);
    await runtime.ready;
    return await run({ ctx, runtime, dir });
  } finally {
    await ctx.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('v191 runtime: a stock profile (no dream.llm) reports the host transport as ready', async () => {
  const streamed = [];
  const llm = {
    stream(options) {
      streamed.push(options);
      return (async function* chunks() {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: '```json\n{"summary":"' };
        yield { type: 'text-delta', index: 0, text: 'host runtime summary","confidence":0.77}\n```' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ignored when deltas ran' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
    },
  };
  await withRuntime({ llm, selection: { provider: 'deepseek', model: 'deepseek-chat' } }, async ({ runtime }) => {
    const status = runtime.memory.dreamStatus();
    assert.equal(status.llmConfigured, true, 'no dream.llm config, yet the LLM leg is live');
    assert.equal(status.llmPath, 'host');
    assert.equal(status.hostLlm, true);

    await seed(runtime.memory, 'error:runtime');
    const report = await runtime.memory.executeDream({ now: T0 + DAY_MS, logger: collectingLogger() });

    assert.equal(report.results[0].distilledBy, 'llm');
    assert.equal(streamed.length, 1);
    assert.equal(streamed[0].provider, 'deepseek');
    assert.equal(streamed[0].model, 'deepseek-chat');
    assert.ok(Array.isArray(streamed[0].messages), 'the seam sends RequestMessage[]');
    assert.equal(streamed[0].messages[0].role, 'user');
    assert.equal(streamed[0].messages[0].source, undefined, 'RequestUserInput carries no source');
    assert.equal(streamed[0].messages[0].content[0].type, 'text');
  });
});

test('v191 runtime: a profile with no llm service and no endpoint stays local without throwing', async () => {
  await withRuntime({}, async ({ runtime }) => {
    const status = runtime.memory.dreamStatus();
    assert.equal(status.llmConfigured, false);
    assert.equal(status.llmPath, null);
    assert.equal(status.hostLlm, false);
    assert.doesNotThrow(() => runtime.capabilities());
  });
});

test('v191 runtime: a broken model selection is "no host model", never a crash', async () => {
  const llm = {
    stream() {
      throw new Error('must not be called without a selection');
    },
  };
  await withRuntime({ llm, selection: null }, async ({ runtime }) => {
    const status = runtime.memory.dreamStatus();
    assert.equal(status.llmPath, null, 'no selection means the host leg is unavailable');
    assert.equal(status.hostLlm, false);
  });
});
