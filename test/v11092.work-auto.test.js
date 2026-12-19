/** v1.17.11 (P0-4) — auto work dossier from code-edit tool calls; code pointers in L0 outline. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { getWorkDoc, renderWorkOutline, updateWorkDoc } from '../src/workMode.js';
import { extractEditedPaths, isCodeEditTool, recordCodeActivity, toCodeRef } from '../src/workAuto.js';

function toolCall(name, args) {
  return { type: 'tool/call', data: { name, arguments: JSON.stringify(args), turn: 1 } };
}

test('v11092 edit tools and their edited paths are extracted from DSH tool/call events', () => {
  assert.equal(isCodeEditTool('write'), true);
  assert.equal(isCodeEditTool('edit'), true);
  assert.equal(isCodeEditTool('apply_patch'), true);
  assert.equal(isCodeEditTool('pwsh'), false);
  assert.deepEqual(extractEditedPaths(toolCall('write', { file_path: 'D:\\repo\\src\\a.js', content: 'x' })), ['D:\\repo\\src\\a.js']);
  assert.deepEqual(extractEditedPaths(toolCall('edit', { path: 'src/b.js' })), ['src/b.js']);
  const patch = [ '*** Begin Patch', '*** Update File: src/c.js', '@@', '*** Add File: test/c.test.js', '*** End Patch' ].join('\n');
  assert.deepEqual(extractEditedPaths(toolCall('apply_patch', { input: patch })).sort(), ['src/c.js', 'test/c.test.js'].sort());
  assert.deepEqual(extractEditedPaths(toolCall('pwsh', { command: 'echo' })), []);
});

test('v11092 toCodeRef relativizes files inside the session cwd and keeps others', () => {
  assert.equal(toCodeRef('D:\\repo\\src\\a.js', 'D:\\repo'), 'src/a.js');
  assert.equal(toCodeRef('/repo/src/a.js', '/repo'), 'src/a.js');
  assert.equal(toCodeRef('D:\\elsewhere\\x.js', 'D:\\repo'), 'D:/elsewhere/x.js');
  assert.equal(toCodeRef('src/already.js', 'D:\\repo'), 'src/already.js');
});

test('v11092 recordCodeActivity creates a dossier on first edit and merges codeRefs afterwards', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-workauto-'));
  try {
    const first = recordCodeActivity({
      dataDir: dir, sessionId: 's1', cwd: 'D:\\repo', userText: '把折叠修好并验证', now: 1000,
      event: toolCall('write', { file_path: 'D:\\repo\\src\\a.js', content: 'x' }),
    });
    assert.equal(first.updated, true);
    assert.equal(first.created, true);
    let doc = getWorkDoc(dir, 's1');
    assert.equal(doc.goal, '把折叠修好并验证');
    assert.equal(doc.phase, '实现');
    assert.deepEqual(doc.files, ['src/a.js']);
    assert.deepEqual(doc.codeRefs, ['src/a.js']);
    assert.match(renderWorkOutline(doc), /代码指针：src\/a\.js/);

    const second = recordCodeActivity({
      dataDir: dir, sessionId: 's1', cwd: 'D:\\repo', now: 2000,
      event: toolCall('edit', { file_path: 'D:\\repo\\src\\a.js', old_string: 'a', new_string: 'b' }),
    });
    assert.equal(second.created, false);
    doc = getWorkDoc(dir, 's1');
    assert.deepEqual(doc.codeRefs, ['src/a.js'], 'deduped pointer');
    assert.equal(doc.goal, '把折叠修好并验证', 'existing goal is never overwritten by auto build');

    const third = recordCodeActivity({
      dataDir: dir, sessionId: 's1', cwd: 'D:\\repo', now: 3000,
      event: toolCall('apply_patch', { input: '*** Update File: test/a.test.js\n*** End Patch' }),
    });
    assert.equal(third.updated, true);
    doc = getWorkDoc(dir, 's1');
    assert.deepEqual(doc.codeRefs, ['src/a.js', 'test/a.test.js']);

    // non-edit tool / no session / no paths → no-op, never throws
    assert.equal(recordCodeActivity({ dataDir: dir, sessionId: 's1', event: toolCall('pwsh', { command: 'x' }) }).updated, false);
    assert.equal(recordCodeActivity({ dataDir: dir, sessionId: '', event: toolCall('write', { file_path: 'a.js' }) }).updated, false);
    assert.equal(recordCodeActivity({ dataDir: dir, sessionId: 's1', event: toolCall('write', {}) }).updated, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v11092 memory_work code_refs and auto record share the same codeRefs field', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-workauto-manual-'));
  try {
    const doc = updateWorkDoc(dir, 's2', { goal: '手动', codeRefs: ['src/x.js:10'] }, 1);
    assert.deepEqual(doc.codeRefs, ['src/x.js:10']);
    assert.match(renderWorkOutline(doc), /代码指针：src\/x\.js:10/);
    const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
    assert.match(plugin, /isCodeEditTool\(event\?\.data\?\.name\)/);
    assert.match(plugin, /recordCodeActivity\(\{/);
    assert.match(plugin, /code_refs: \{ type: 'array'/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
