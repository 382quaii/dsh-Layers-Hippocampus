/** v1.11.28 — P13.3 sentence windows: recall hits point at the exact sentence. */

import assert from 'node:assert/strict';
import test from 'node:test';

import { sentenceWindows } from '../src/sentences.js';
import { makeMemory, T0 } from './helpers.js';

test('v11066 sentenceWindows: splits on sentence enders and covers the whole text', () => {
  const text = '第一句介绍背景。第二句是重点！第三句收尾；换行也算\n最后一行';
  const windows = sentenceWindows(text);
  assert.ok(windows.length >= 4);
  assert.equal(windows[0].charStart, 0);
  assert.equal(windows[windows.length - 1].charEnd, text.length);
  // Every offset pair slices back to the window text.
  for (const window of windows) assert.equal(text.slice(window.charStart, window.charEnd), window.text);

  // A single long sentence is hard-cut into bounded windows, no gap and no overlap.
  const long = '说明'.repeat(60);
  const parts = sentenceWindows(long, { maxChars: 40 });
  assert.ok(parts.length > 1);
  let cursor = 0;
  for (const part of parts) {
    assert.equal(part.charStart, cursor);
    assert.ok(part.charEnd - part.charStart <= 40);
    cursor = part.charEnd;
  }
  assert.equal(cursor, long.length);
});

test('v11066 recall hits carry charStart/charEnd that contain the query', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    const content =
      '背景：这个仓库长期维护，样式与国际化已收敛。' +
      '关键改动：发布门禁要加退避，避免高峰期把主库打满。' +
      '后续：观察一周再决定是否推广到其他服务。';
    await memory.remember({ content, tags: ['lesson:deploy'], salience: 0.7, eventTime: T0 });
    const result = await memory.recall({ text: '发布门禁要加退避', topK: 3 });
    assert.ok(result.hits.length >= 1);
    const hit = result.hits[0];
    assert.equal(typeof hit.charStart, 'number');
    assert.equal(typeof hit.charEnd, 'number');
    assert.ok(hit.charEnd > hit.charStart);
    const span = content.slice(hit.charStart, hit.charEnd);
    assert.ok(span.includes('发布门禁要加退避'), `span should contain the query: ${span}`);
    assert.ok(hit.windowText.includes('发布门禁要加退避'));
  } finally {
    cleanup();
  }
});
