/** v1.14.0 — 教训层：独立账本、派生记录不计证据、L3 永不收 lesson、hard 教训常驻注入。 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { buildLessonLedger, renderHardLessons, isLessonLike } from '../src/lessons.js';
import { makeMemory, T0 } from './helpers.js';

const root = (id, day, extra = {}) => ({
  event_id: id,
  type: 'episode',
  content: `教训内容 ${id}：npm publish 禁止编 OTP`,
  event_time: Date.parse(`${day}T08:00:00Z`),
  tags: [{ tag: 'lesson:npm-publish' }],
  meta: {},
  ...extra,
});

test('v11076 ledger counts only independent root evidence; derived records do not inflate strength', () => {
  const ledger = buildLessonLedger([
    root('e1', '2026-11-22'),
    root('e2', '2026-11-29'),
    { ...root('m1', '2026-11-30'), meta: { l2_merged: true, merged_pinned: true } },
    { ...root('d1', '2026-11-30'), meta: { dream: true } },
  ]);
  const npm = ledger.rules.find((rule) => rule.tag === 'lesson:npm-publish');
  assert.equal(npm.evidenceCount, 2, 'derived L2/Dream rows are not evidence');
  assert.equal(npm.derivedRecords, 2);
  assert.equal(npm.evidenceDays, 2);
  assert.equal(npm.status, 'hard');
  assert.equal(isLessonLike([{ tag: 'lesson:npm-publish' }]), true);
  assert.equal(isLessonLike([{ tag: 'project:dsh' }]), false);
});

test('v11076 single-day lesson stays candidate unless explicitly crowned hard', () => {
  const ledger = buildLessonLedger([
    root('n1', '2026-11-22'),
    { ...root('a1', '2026-12-01'), tags: [{ tag: 'lesson:diagnosis' }] },
    { ...root('a2', '2026-12-01'), tags: [{ tag: 'lesson:diagnosis' }] },
    { ...root('b1', '2026-12-01'), tags: [{ tag: 'lesson:react-render' }] },
  ]);
  const diag = ledger.rules.find((rule) => rule.tag === 'lesson:diagnosis');
  assert.equal(diag.status, 'confirmed');
  assert.equal(diag.hard, false, 'two same-day roots are not cross-day hard evidence');
  const react = ledger.rules.find((rule) => rule.tag === 'lesson:react-render');
  assert.equal(react.status, 'candidate');
  const block = renderHardLessons(ledger);
  assert.ok(block.includes('lesson:npm-publish'), 'explicitly hard tag appears in the always-on block');
  assert.equal(block.includes('lesson:diagnosis'), false, 'soft lessons are not force-injected');
});

test('v11076 memory builds the ledger and exposes the hard-rule block', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    await memory.remember({
      content: 'npm publish 不要编 OTP，Security key 走浏览器验证',
      tags: ['lesson:npm-publish'],
      salience: 0.9,
      eventTime: T0,
    });
    const ledger = memory.lessonLedger();
    const npm = ledger.rules.find((rule) => rule.tag === 'lesson:npm-publish');
    assert.ok(npm, 'ledger has the npm rule');
    assert.equal(npm.status, 'hard');
    const text = memory.hardLessonsText();
    assert.ok(text.includes('lesson:npm-publish'));
    assert.ok(text.includes('Hard Lessons'));
  } finally {
    cleanup();
  }
});

test('v11076 L2.5 never promotes lesson tags into L3; plugin injects hard lessons', () => {
  const temp = fs.readFileSync(new URL('../src/semantic/tempSemantic.js', import.meta.url), 'utf8');
  assert.match(temp, /lessons have their own procedural layer/);
  assert.match(temp, /if \(lessonTags\.length > 0\) \{\s*purged\.push\(entry\.tempId\);\s*continue;\s*\}/);
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /runtime\.memory\.hardLessonsText\?\.\(\)/);
});
