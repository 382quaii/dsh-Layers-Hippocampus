/** v1.17.0 — work mode task dossier: storage, merge, outline rendering, plugin wiring. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { getWorkDoc, updateWorkDoc, removeWorkDoc, renderWorkOutline } from '../src/workMode.js';

const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-work-'));
}

test('v11082 work dossier roundtrip: update merges, omitted fields unchanged, remove clears', () => {
  const dir = tmpDir();
  assert.equal(getWorkDoc(dir, 'session-a'), null);

  let doc = updateWorkDoc(dir, 'session-a', { goal: '完成工作模式', phase: '实现', next: ['补测试'] }, 1000);
  assert.equal(doc.goal, '完成工作模式');
  assert.equal(doc.phase, '实现');
  assert.deepEqual(doc.next, ['补测试']);
  assert.equal(doc.createdAt, 1000);

  doc = updateWorkDoc(dir, 'session-a', { done: ['模型层'], decisions: ['L0 一律注入；详情靠 recall'] }, 2000);
  assert.equal(doc.goal, '完成工作模式', 'omitted goal kept');
  assert.deepEqual(doc.next, ['补测试'], 'omitted list kept');
  assert.deepEqual(doc.done, ['模型层']);
  assert.equal(doc.updatedAt, 2000);

  // arrays may arrive as newline-separated strings; they replace the field wholesale
  doc = updateWorkDoc(dir, 'session-a', { next: '写文档\n发版本', risks: ['可能忘更新'] }, 3000);
  assert.deepEqual(doc.next, ['写文档', '发版本']);
  assert.deepEqual(doc.done, ['模型层']);

  // another session has its own dossier
  updateWorkDoc(dir, 'session-b', { goal: '另一个任务' }, 4000);
  assert.equal(getWorkDoc(dir, 'session-b').goal, '另一个任务');
  assert.equal(getWorkDoc(dir, 'session-a').goal, '完成工作模式');

  assert.equal(removeWorkDoc(dir, 'session-a'), true);
  assert.equal(getWorkDoc(dir, 'session-a'), null);
  assert.equal(getWorkDoc(dir, 'session-b').goal, '另一个任务');
});

test('v11082 outline is the compact L0 big picture (bounded, no raw dump)', () => {
  const doc = updateWorkDoc(tmpDir(), 's', {
    goal: '让 AI 干活时有大局图',
    phase: '实现',
    done: ['模型层'],
    next: ['补测试', '更新 CHANGELOG'],
    decisions: ['L0 常驻，细节靠 recall'],
    risks: ['旧快照可能过时'],
    files: ['plugin.js', 'src/workMode.js'],
  });
  const text = renderWorkOutline(doc);
  assert.ok(text.startsWith('[工作模式 · 任务大局图]'));
  for (const needle of ['目标：让 AI 干活时有大局图', '阶段：实现', '已完成：模型层', '下一步：补测试；更新 CHANGELOG', '关键决定：', '风险/未决：', '相关文件：plugin.js']) {
    assert.ok(text.includes(needle), needle);
  }
  assert.ok(text.length <= 1200);
  assert.ok(text.includes('memory_recall'));

  const huge = renderWorkOutline({ goal: 'x'.repeat(500), next: Array.from({ length: 50 }, (_, i) => `步骤 ${i}：${'y'.repeat(300)}`) });
  assert.ok(huge.length <= 1201, 'outline is bounded');
});

test('v11082 plugin wires work mode into the prompt and exposes memory_work', () => {
  assert.match(plugin, /from '\.\/src\/workMode\.js'/);
  assert.ok(plugin.includes('const workDoc = getWorkDoc(config.dataDir, sessionId)'));
  assert.ok(plugin.includes('(workOutline ? `\\n${workOutline}` : \'\') +'));
  assert.ok(plugin.includes('name: `${config.toolPrefix}_work`'));
  assert.ok(plugin.includes('updateWorkDoc(config.dataDir, sid, patch)'));
  assert.ok(plugin.includes('removeWorkDoc(config.dataDir, sid)'));
});
