/**
 * v1.9.2 — Dream must not be starved of output budget.
 *
 * 1.9.1 made the Host model reachable, and the live profile immediately showed the
 * next problem: 20 runs, 1 success, 19 fallbacks, every one of them
 * `dream LLM answer is not a JSON object`. The cause is arithmetic, not phrasing —
 * the engine derived its output budget from the summary length alone
 * (`maxSummaryChars*2+64` = 464 tokens), and a reasoning model spends that on
 * reasoning before it ever writes a brace.
 *
 * What is locked here:
 *   1. `dream.llm.maxTokens` exists, defaults to 1200, is fail-fast and is what the
 *      engine actually asks the model for;
 *   2. a call that hits the output ceiling is reported as `llm-truncated` with a
 *      diagnostic the operator can act on, NOT as a generic `llm-error`;
 *   3. an answer that DOES contain JSON survives a `max-tokens` finish (the model
 *      finished thinking, answered, then stopped) — truncation is a diagnosis, not
 *      a blanket failure;
 *   4. the fallback record never stores the model's text: it is derived from
 *      memory content and must not reach a panel or a log.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { Memory } from '../src/memory.js';
import { resolveDreamConfig, DEFAULT_DREAM_CONFIG } from '../src/dream.js';
import { resolveConfig } from '../src/config.js';
import { DAY_MS, T0, tempDir } from './helpers.js';

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

/** A host seam that returns { text, finish } the way the real adapter can. */
function seam({ text = '', finish = 'stop', reasoningChars = 0, onCall = null } = {}) {
  const calls = [];
  return {
    calls,
    available: () => true,
    chat: async ({ system, user, maxTokens, signal }) => {
      calls.push({ system, user, maxTokens, hasSignal: Boolean(signal) });
      if (onCall) return onCall({ maxTokens, calls });
      return { text, finish, reasoningChars };
    },
  };
}

async function openMemory({ hostLlm, dream = {} } = {}) {
  const dir = tempDir('dream-budget');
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

async function seed(memory, tag, count = 3) {
  for (let index = 0; index < count; index += 1) {
    await memory.remember({
      content: `${tag} 第 ${index + 1} 次：发布门禁里 upstream timed out`,
      tags: [tag],
      salience: 0.9,
      eventTime: T0 + index * 1000,
    });
  }
}

function collectingLogger() {
  const lines = [];
  return { lines, info() {}, warn: (line) => lines.push(String(line)), error: (line) => lines.push(String(line)) };
}

/* ------------------------------------------------------------------ */
/* 1. the budget itself                                                */
/* ------------------------------------------------------------------ */

test('v192 config: dream.llm.maxTokens defaults to 1200 and is fail-fast', () => {
  assert.equal(DEFAULT_DREAM_CONFIG.llm.maxTokens, 1200);
  assert.equal(resolveDreamConfig({}).llm.maxTokens, 1200);
  assert.equal(resolveDreamConfig({ llm: { maxTokens: 2400 } }).llm.maxTokens, 2400);
  // Out of range is a config error, never a silent clamp.
  assert.equal(resolveDreamConfig({ llm: { maxTokens: 1 } }).llm.maxTokens, 128, 'embedders get a bounded default');
  assert.throws(
    () => resolveConfig({ dream: { llm: { maxTokens: 10 } } }),
    (error) => error.code === 'MEM_E_CONFIG_OUT_OF_RANGE',
  );
  assert.throws(
    () => resolveConfig({ dream: { llm: { maxTokens: 'many' } } }),
    (error) => error.code === 'MEM_E_CONFIG_INVALID_TYPE',
  );
  assert.equal(resolveConfig({}).dream.llm.maxTokens, 1200);
});

test('v192 budget: the engine ASKS for the configured budget, not summaryChars*2+64', async () => {
  const hostLlm = seam({ text: '{"summary":"预算生效","confidence":0.8}' });
  const fixture = await openMemory({ hostLlm, dream: { maxSummaryChars: 200 } });
  try {
    await seed(fixture.memory, 'error:budget');
    await fixture.memory.executeDream({ now: T0 + DAY_MS, logger: collectingLogger() });
    assert.equal(hostLlm.calls.length, 1);
    // The old derivation would have been 464; the configured default is 1200.
    assert.equal(hostLlm.calls[0].maxTokens, 1200);
  } finally {
    fixture.cleanup();
  }
});

test('v192 budget: a configured budget below the summary floor is raised, never silently obeyed', async () => {
  const hostLlm = seam({ text: '{"summary":"小预算也够","confidence":0.8}' });
  const fixture = await openMemory({ hostLlm, dream: { llm: { maxTokens: 128 }, maxSummaryChars: 900 } });
  try {
    await seed(fixture.memory, 'error:floor');
    await fixture.memory.executeDream({ now: T0 + DAY_MS, logger: collectingLogger() });
    // 900 chars * 2 + 64 = 1864 wins over the 128 floor.
    assert.ok(hostLlm.calls[0].maxTokens >= 1864, `asked for ${hostLlm.calls[0].maxTokens}`);
  } finally {
    fixture.cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 2. truncation is its own diagnosis                                  */
/* ------------------------------------------------------------------ */

test('v192 truncation: a max-tokens answer with no JSON is reported as llm-truncated', async () => {
  const hostLlm = seam({ text: '我需要先分析这几条记录的共性，然后再输出结论……', finish: 'max-tokens', reasoningChars: 900 });
  const fixture = await openMemory({ hostLlm });
  try {
    await seed(fixture.memory, 'error:cut');
    const logger = collectingLogger();
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS, logger });

    assert.equal(report.results[0].distilledBy, 'local', 'the run still completes');
    assert.equal(
      report.results[0].fallbackReason,
      'llm-truncated',
      'a cut-off answer is not the same failure as a badly formed one',
    );

    const status = fixture.memory.dreamStatus();
    assert.equal(status.lastFallback.reason, 'llm-truncated');
    assert.equal(status.lastFallback.diagnostic.phase, 'truncated');
    assert.equal(status.lastFallback.diagnostic.transport, 'host');
    assert.equal(status.lastFallback.diagnostic.maxTokens, 1200);
    assert.ok(status.lastFallback.diagnostic.chars > 0, 'the answer length is recorded');
    assert.ok(logger.lines.some((line) => line.includes('llm-truncated')));
  } finally {
    fixture.cleanup();
  }
});

test('v192 truncation: a max-tokens answer that DOES contain JSON is accepted', async () => {
  // The model finished its answer and then simply stopped on the ceiling; there is
  // no reason to throw that away.
  const hostLlm = seam({ text: '{"summary":"预算刚好够用","confidence":0.71}', finish: 'max-tokens' });
  const fixture = await openMemory({ hostLlm });
  try {
    await seed(fixture.memory, 'error:tight');
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS, logger: collectingLogger() });
    assert.equal(report.results[0].distilledBy, 'llm', 'a complete answer is used even at the ceiling');
    assert.equal(report.results[0].fallbackReason, null);
  } finally {
    fixture.cleanup();
  }
});

test('v192 truncation: a prose answer with the stop reason is still llm-error, not llm-truncated', async () => {
  const hostLlm = seam({ text: '这几条记录讲的是同一件事，我建议合并。', finish: 'stop' });
  const fixture = await openMemory({ hostLlm });
  try {
    await seed(fixture.memory, 'error:prose');
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS, logger: collectingLogger() });
    assert.equal(report.results[0].fallbackReason, 'llm-error', 'not-truncated means the model chose not to answer in JSON');
    const diagnostic = fixture.memory.dreamStatus().lastFallback.diagnostic;
    assert.equal(diagnostic.phase, 'format');
    assert.equal(diagnostic.hasBrace, false, 'no brace at all is recorded');
    assert.ok(diagnostic.chars > 0);
  } finally {
    fixture.cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 3. the answer text never leaks into state                           */
/* ------------------------------------------------------------------ */

test('v192 privacy: lastFallback carries diagnostics, never the model text', async () => {
  const secretAnswer = '用户说他住在某某路 12 号，模型把这段复述了一遍但没有输出 JSON';
  const hostLlm = seam({ text: secretAnswer, finish: 'max-tokens' });
  const fixture = await openMemory({ hostLlm });
  try {
    await seed(fixture.memory, 'error:private');
    await fixture.memory.executeDream({ now: T0 + DAY_MS, logger: collectingLogger() });
    const serialised = JSON.stringify(fixture.memory.dreamStatus());
    assert.equal(serialised.includes('某某路'), false, 'the answer text must not be stored');
    assert.equal(serialised.includes(secretAnswer.slice(0, 8)), false);
    // ... but the operator still gets something actionable.
    assert.equal(fixture.memory.dreamStatus().lastFallback.diagnostic.phase, 'truncated');
  } finally {
    fixture.cleanup();
  }
});

/* ------------------------------------------------------------------ */
/* 4. a plain string seam still works (1.9.1 contract)                 */
/* ------------------------------------------------------------------ */

test('v192 compatibility: a seam that returns a bare string keeps working', async () => {
  const hostLlm = {
    available: () => true,
    chat: async () => '{"summary":"老接缝照样能用","confidence":0.66}',
  };
  const fixture = await openMemory({ hostLlm });
  try {
    await seed(fixture.memory, 'error:legacy');
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS, logger: collectingLogger() });
    assert.equal(report.results[0].distilledBy, 'llm');
  } finally {
    fixture.cleanup();
  }
});
