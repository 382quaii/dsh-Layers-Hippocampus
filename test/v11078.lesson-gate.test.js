/** v1.14.3 — hard lesson gate via ctx.tools.guard(): npm publish + guessed OTP / cache override is denied. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { evaluateHardLessonGate } from '../src/lessonGate.js';
import { makeMemory } from './helpers.js';

const HARD = new Set(['lesson:npm-publish']);
const shell = (command, name = 'pwsh') => ({ name, arguments: { command } });

test('v11078 npm publish with --otp or a cache override is denied; a normal publish passes', () => {
  assert.match(evaluateHardLessonGate(shell('npm publish --otp=123456'), HARD), /OTP/);
  assert.match(evaluateHardLessonGate(shell('npm publish --otp 123456 --access public'), HARD), /OTP/);
  assert.match(evaluateHardLessonGate(shell('NPM_CONFIG_CACHE=/tmp/x npm publish --access public'), HARD), /NPM_CONFIG_CACHE/);
  assert.match(evaluateHardLessonGate(shell('npm publish --cache D:/tmp/cache'), HARD), /NPM_CONFIG_CACHE|--cache/);
  assert.equal(evaluateHardLessonGate(shell('npm publish --access public'), HARD), undefined);
  assert.equal(evaluateHardLessonGate(shell('npm view dsh-layers-hippocampus version --otp=1'), HARD), undefined, 'non-publish commands are untouched');
});

test('v11078 the guard only acts for shell tools and only when the lesson is hard', () => {
  assert.equal(evaluateHardLessonGate({ name: 'memory_recall', arguments: { text: 'npm publish --otp=1' } }, HARD), undefined);
  assert.equal(evaluateHardLessonGate(shell('npm publish --otp=1'), new Set()), undefined);
  assert.equal(evaluateHardLessonGate(shell('npm publish --otp=1'), null), undefined);
  assert.equal(evaluateHardLessonGate(null, HARD), undefined);
});

test('v11078 memory exposes hardLessonTags and plugin registers the monotonic guard', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    await memory.remember({ content: 'npm publish 不要自己编 OTP', tags: ['lesson:npm-publish'], salience: 0.9 });
    const tags = memory.hardLessonTags();
    assert.equal(tags.has('lesson:npm-publish'), true);
  } finally {
    cleanup();
  }
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /ctx\.tools\.guard\(\(execution\) => \{/);
  assert.match(plugin, /evaluateHardLessonGate\(execution, runtime\.memory\.hardLessonTags\(\)\)/);
  assert.match(plugin, /if \(typeof ctx\.tools\?\.guard === 'function'\)/);
});
