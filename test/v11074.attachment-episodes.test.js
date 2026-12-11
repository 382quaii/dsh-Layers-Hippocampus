/** v1.12.6 — 附件描述符进入 L1 episode（按文件名/类型可直接 recall）。 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { attachmentEpisodesFrom } from '../src/attachments.js';
import { makeMemory, T0 } from './helpers.js';

const turn = {
  role: 'user',
  text: [
    '看材料',
    '[附件:image, image/png, name=架构图.png, src=D:/docs/架构图.png]',
    '[附件:file, application/vnd.openxmlformats-officedocument.wordprocessingml.document, name=季度报告.docx, src=D:/docs/季度报告.docx]',
    '[附件:image, image/png, name=remote.png, src=https://example.com/remote.png]',
    '[附件:video, video/mp4, name=demo.mp4]',
  ].join('\n'),
};

test('v11074 descriptors become episodes with file tags and media pointers', () => {
  const episodes = attachmentEpisodesFrom(turn, { sessionId: 'session-x', seq: 42, now: T0 });
  assert.equal(episodes.length, 4);
  const byName = (name) => episodes.find((episode) => episode.content.includes(name));

  const png = byName('架构图.png');
  assert.ok(png);
  assert.ok(png.tags.includes('attachment'));
  assert.ok(png.tags.includes('file:png'));
  assert.equal(png.mediaUrl, 'D:/docs/架构图.png');
  assert.equal(png.mediaType, 'image');
  assert.ok(png.content.includes('session=session-x'));

  const remote = byName('remote.png');
  assert.equal(remote.mediaUrl, 'https://example.com/remote.png');

  const docx = byName('季度报告.docx');
  assert.ok(docx.tags.includes('file:docx'));

  const video = byName('demo.mp4');
  assert.ok(video.tags.includes('file:mp4'));
  assert.equal(video.mediaUrl, undefined, 'no src => no media pointer');
});

test('v11074 recalling by filename finds the attachment episode', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    for (const episode of attachmentEpisodesFrom(turn, { sessionId: 'session-x', seq: 42, now: T0 })) {
      await memory.remember(episode);
    }
    await memory.maintain({ reason: 'attachments' });
    const result = await memory.recall({ text: '架构图.png', topK: 5 });
    assert.ok(result.hits.length >= 1);
    assert.ok(result.hits.some((hit) => hit.snippet.includes('架构图.png')));
  } finally {
    cleanup();
  }
});

test('v11074 the capture path projects attachment episodes', () => {
  const source = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(source, /import \{ attachmentEpisodesFrom \} from '\.\/src\/attachments\.js';/);
  assert.match(source, /const capturedTurn = turnFromSessionEvent\(event\);/);
  assert.match(source, /runtime\.memory\.remember\(episode\)/);
});
