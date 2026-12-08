/** v1.11.25 — bigram + adjacency position weighting, and the optional dictionary segmenter. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createDictionarySegmenter, loadDictionarySegmenter } from '../src/segmenter.js';
import { getSegmenter, setSegmenter, textMatchScore } from '../src/retrieval.js';

const CONTENT = '发布门禁要加退避，避免高峰期把主库打满';

test('v11062 position weighting: contiguous phrase beats scattered characters', () => {
  const contiguous = textMatchScore('门禁要加退避', CONTENT);
  // Same characters, but broken apart: the bigrams exist, adjacency mostly does not.
  const scattered = textMatchScore('门禁 退避 发布', CONTENT);
  assert.ok(contiguous > scattered, `contiguous ${contiguous} should beat scattered ${scattered}`);
  assert.ok(contiguous >= 0.8, `contiguous score ${contiguous}`);
});

test('v11062 segmenter: dictionary segmentation is longest-match and optional', () => {
  const segmenter = createDictionarySegmenter(['发布门禁', '退避', '主库']);
  assert.equal(segmenter.size, 3);
  assert.deepEqual(segmenter.segment('发布门禁要加退避'), ['发布门禁', '要', '加', '退避']);
  assert.equal(createDictionarySegmenter(['']), null);
});

test('v11062 segmenter: loading a dictionary is fail-open and scoring only improves', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-seg-'));
  try {
    const file = path.join(dir, 'dict.txt');
    fs.writeFileSync(file, '# comment\n发布门禁\n退避\n主库\n', 'utf8');
    const { segmenter, reason } = loadDictionarySegmenter(file);
    assert.equal(reason, null);
    assert.ok(segmenter, 'dictionary loads');
    const before = textMatchScore('门禁 退避', CONTENT);
    setSegmenter(segmenter);
    const after = textMatchScore('门禁 退避', CONTENT);
    assert.equal(getSegmenter(), segmenter);
    assert.ok(after >= before, `segmenter must not lower the score (${before} -> ${after})`);
    setSegmenter(null);
    assert.equal(getSegmenter(), null);

    const missing = loadDictionarySegmenter(path.join(dir, 'nope.txt'));
    assert.equal(missing.segmenter, null);
    assert.equal(missing.reason, 'unreadable');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
