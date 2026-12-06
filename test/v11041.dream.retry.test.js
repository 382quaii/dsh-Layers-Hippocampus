/**
 * v1.10.41 — Dream 的“非 JSON 回复”只重试一次，而不是直接降级。
 *
 * 现场：`state/dream.json` 的 `lastFallback` 是
 *   MEM_E_DREAM_LLM_FALLBACK · "dream LLM answer is not a JSON object"
 * 117 次 Dream 里有 19 次因此退回本地规则拼文本。规则不变（结构化输出仍然强制），
 * 只是把“模型这次说了人话”当成可纠正的格式错误：追加一条更硬的系统提示再问一次。
 * 传输错误/超时/熔断路径保持原样，不重试。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { T0, DAY_MS, makeMemory } from './helpers.js';

function jsonResponse(content) {
  return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) };
}

async function seed(memory, tag, count = 2) {
  const ids = [];
  for (let index = 0; index < count; index += 1) {
    const result = await memory.remember({
      content: `${tag} 第 ${index + 1} 次：upstream timed out in release gate`,
      tags: [tag],
      salience: 0.9,
      eventTime: T0 + index * 1000,
    });
    ids.push(result.eventId);
  }
  return ids;
}

const LLM_CONFIG = {
  useLlm: true,
  minGroupSize: 2,
  llm: { baseUrl: 'https://llm.example/v1', model: 'distill-1', apiKey: 'test-key' },
};

test('v11041 dream: a prose first answer is retried once with a stricter prompt', async () => {
  const fixture = await makeMemory({ config: { dream: LLM_CONFIG } });
  try {
    await seed(fixture.memory, 'error:timeout');
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push(JSON.parse(init.body));
      if (calls.length === 1) return jsonResponse('这是摘要：发布门禁要加退避，置信度 0.8。');
      return jsonResponse('{"summary":"发布门禁要加退避重试","confidence":0.8}');
    };
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS, fetchImpl });

    assert.equal(calls.length, 2, 'exactly one corrective retry');
    assert.ok(calls[1].messages[0].content.includes('只输出一个 JSON 对象'), 'the retry prompt is stricter');
    assert.equal(report.llmSuccess, 1, 'the retry salvaged the run');
    assert.equal(report.llmFallback, 0);
    assert.equal(report.results[0].distilledBy, 'llm');
  } finally {
    fixture.cleanup();
  }
});

test('v11041 dream: a second prose answer still degrades to the local merge', async () => {
  const fixture = await makeMemory({ config: { dream: LLM_CONFIG } });
  try {
    await seed(fixture.memory, 'error:timeout');
    var calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return jsonResponse('仍然不是 JSON');
    };
    const report = await fixture.memory.executeDream({ now: T0 + DAY_MS, fetchImpl });
    assert.equal(calls, 2, 'no third attempt: one retry only');
    assert.equal(report.llmFallback, 1);
    assert.equal(report.results[0].distilledBy, 'local');
    assert.ok(report.fallbacks.some((entry) => entry.code === 'MEM_E_DREAM_LLM_FALLBACK'));
  } finally {
    fixture.cleanup();
  }
});
