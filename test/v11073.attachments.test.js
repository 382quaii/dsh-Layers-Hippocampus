/** v1.12.5 — 附件描述符：图片、Agent 写的文件、Office、音视频都只存“描述”，不存字节。 */

import assert from 'node:assert/strict';
import test from 'node:test';

import { turnFromSessionEvent } from '../src/memory.js';
import { makeMemory, T0 } from './helpers.js';

const userEvent = (content) => ({ type: 'user/message', data: { content } });

test('v11073 images, files, office docs and video become descriptor lines (never bytes)', () => {
  const turn = turnFromSessionEvent(
    userEvent([
      { type: 'text', text: '看这些材料' },
      { type: 'image', mimeType: 'image/png', filename: '架构图.png', source: { type: 'base64', data: 'QUJDREVGRw==' } },
      {
        type: 'file',
        filename: '季度报告.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        url: 'file:///D:/docs/季度报告.docx',
      },
      { type: 'video', filename: 'demo.mp4', mimeType: 'video/mp4' },
    ]),
  );
  assert.ok(turn.text.includes('看这些材料'));
  assert.ok(turn.text.includes('[附件:image, image/png, name=架构图.png]'));
  assert.ok(turn.text.includes('name=季度报告.docx'));
  assert.ok(turn.text.includes('name=demo.mp4'));
  assert.equal(turn.text.includes('QUJDREVGRw'), false, 'base64 payload is never persisted');
});

test('v11073 an attachment-only turn still produces a searchable line', () => {
  const turn = turnFromSessionEvent(
    userEvent([{ type: 'file', filename: '预算.xlsx', mimeType: 'application/vnd.ms-excel' }]),
  );
  assert.equal(turn.role, 'user');
  assert.equal(turn.text, '[附件:file, application/vnd.ms-excel, name=预算.xlsx]');
});

test('v11073 files the agent produced are captured as descriptors too', () => {
  const turn = turnFromSessionEvent({
    type: 'deliverables/presented',
    data: {
      files: [
        { path: 'D:/86135/Documents/dsh/workspace/docs/bilibili-notes.md', description: 'bilibili 通道实现笔记' },
        { path: 'D:/86135/Documents/dsh/workspace/docs/视觉方案.pptx' },
      ],
    },
  });
  assert.ok(turn);
  assert.equal(turn.role, 'assistant');
  assert.ok(turn.text.includes('name=bilibili-notes.md'));
  assert.ok(turn.text.includes('name=视觉方案.pptx'));
  assert.ok(turn.text.includes('desc=bilibili 通道实现笔记'));
});

test('v11073 a remembered media pointer comes back on recall', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    await memory.remember({
      content: '架构图里网关在中间，客户端直连边缘节点',
      tags: ['project:arch'],
      salience: 0.7,
      eventTime: T0,
      mediaUrl: 'D:/docs/架构图.png',
      mediaType: 'image',
    });
    await memory.maintain({ reason: 'media' });
    const result = await memory.recall({ text: '架构图', topK: 3 });
    const hit = result.hits.find((entry) => entry.media);
    assert.ok(hit, 'hit exposes media');
    assert.deepEqual(hit.media, { url: 'D:/docs/架构图.png', type: 'image' });
  } finally {
    cleanup();
  }
});

test('v11073 folding never replaces a message that carries an attachment', async () => {
  const { planSmartPrune } = await import('../src/context/smartPrune.js');
  const nodes = [1, 2, 3];
  const events = new Map([
    [1, { type: 'user/message', seq: 1, data: { message: { role: 'user', content: [{ type: 'text', text: 'x'.repeat(5_000) }] } } }],
    [
      2,
      {
        type: 'user/message',
        seq: 2,
        data: {
          message: {
            role: 'user',
            content: [
              { type: 'text', text: 'y'.repeat(5_000) },
              { type: 'image', filename: '架构图.png', mimeType: 'image/png' },
            ],
          },
        },
      },
    ],
    [3, { type: 'user/message', seq: 3, data: { message: { role: 'user', content: [{ type: 'text', text: 'z'.repeat(5_000) }] } } }],
  ]);
  const session = {
    surface: { nodes },
    eventAt: (seq) => events.get(seq) ?? null,
    deriveEventMessage: (event) => event?.data?.message ?? null,
  };
  const plan = planSmartPrune(session, { keepRecentTurns: 1, minChars: 1_000, maxNodes: 8 });
  const seqs = plan.candidates.map((candidate) => candidate.seq);
  assert.deepEqual(seqs, [1], 'only the attachment-free old message is a candidate');
});
