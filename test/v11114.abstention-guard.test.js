/** v1.19.0 (p5-abstain conservative) — evidence-support hint: anchors missing → warning, never drop hits. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { assessEvidenceSupport } from '../src/retrieval.js';

test('v11114 no latin/number anchors → no evidence-support hint (pure Chinese queries untouched)', () => {
  assert.equal(assessEvidenceSupport('日志报错了怎么处理？', ['HTTP 503 日志记录上游熔断状态']), null);
});

test('v11114 anchors matched after normalizing underscores/case → supported, not low', () => {
  const verdict = assessEvidenceSupport('上下文预算 budgetRatio 现在改为多少？', ['预算比例升级：DEFAULT_BUDGET_RATIO 最新调整为 0.90']);
  assert.equal(verdict.lowSupport, false);
  assert.deepEqual(verdict.missing, []);
  assert.ok(verdict.matched.includes('budgetratio'));
});

test('v11114 missing anchors → lowSupport true with the missing list (guard only annotates, caller keeps hits)', () => {
  const verdict = assessEvidenceSupport('PostgreSQL 主从复制延迟超过 10 秒如何排查？', ['排查记录 ECONNREFUSED 3002：本地网关反向代理未监听 3002 端口']);
  assert.equal(verdict.lowSupport, true);
  assert.ok(verdict.missing.includes('postgresql'));
  assert.deepEqual(verdict.matched, []);
});

test('v11114 recall wires the hint without changing noMatch logic', () => {
  const src = fs.readFileSync(new URL('../src/retrieval.js', import.meta.url), 'utf8');
  assert.match(src, /evidenceSupport = assessEvidenceSupport\(text, hitContents\)/);
  assert.match(src, /\.\.\.\(evidenceSupport\?\.lowSupport \? \{ needsMoreEvidence: true \} : \{\}\)/);
  assert.match(src, /low-support:missing-anchor:/);
  // the original noMatch expression is untouched: hint must not flip noMatch
  assert.match(src, /const noMatch =\n\s+text\.length > 0 && filtered\.length === 0 && scored\.length > 0 && bestLexical < NO_MATCH_LEXICAL_FLOOR;/);
});
