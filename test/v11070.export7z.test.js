/** v1.12.2 — 冷档 7z 手动导出（可选外部工具，绝不进在线归档路径）。 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  SEVEN_ZIP_DEFAULT_DICTIONARY_MB,
  buildExportArgs,
  clampDictionaryMb,
  exportTo7z,
  find7z,
} from '../src/export7z.js';
import { find7z as memoryFind7z } from '../src/export7z.js';
import { makeMemory } from './helpers.js';

test('v11070 find7z: explicit env path, then PATH lookup; absent means null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-7z-'));
  try {
    const exe = path.join(dir, process.platform === 'win32' ? '7z.exe' : '7z');
    fs.writeFileSync(exe, '', 'utf8');
    assert.equal(find7z({ env: { sevenZipPath: exe }, platform: process.platform }), exe);
    assert.equal(find7z({ env: { PATH: dir }, platform: process.platform }), exe);
    assert.equal(find7z({ env: { PATH: path.join(dir, 'nope') }, platform: process.platform }), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v11070 args: LZMA2 ultra with -md/-mfb/-ms and a bounded dictionary', () => {
  assert.equal(clampDictionaryMb(999), 512);
  assert.equal(clampDictionaryMb(1), 16);
  assert.equal(clampDictionaryMb(undefined), SEVEN_ZIP_DEFAULT_DICTIONARY_MB);
  const args = buildExportArgs({ target: 'D:/backup/mem.7z', sources: ['D:/raw'], dictionaryMb: 256 });
  assert.deepEqual(args.slice(0, 7), ['a', '-m0=lzma2', '-mx=9', '-md=256m', '-mfb=273', '-ms=on', '-y']);
  assert.equal(args[7], 'D:/backup/mem.7z');
  assert.equal(args[8], 'D:/raw');
});

test('v11070 exportTo7z: creates, verifies, and reports; failure removes the partial volume', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hippo-7z-out-'));
  try {
    const target = path.join(dir, 'mem.7z');
    const calls = [];
    const run = async (args) => {
      calls.push(args);
      if (args[0] === 'a') fs.writeFileSync(target, 'fake-7z', 'utf8');
      return { code: 0 };
    };
    const report = await exportTo7z({ sources: ['D:/raw'], target, sevenZipPath: 'C:/fake/7z.exe', run });
    assert.equal(report.ok, true);
    assert.equal(report.verified, true);
    assert.equal(report.engine, '7z-lzma2');
    assert.deepEqual(calls[0].slice(0, 2), ['a', '-m0=lzma2']);
    assert.deepEqual(calls[1], ['t', path.resolve(target)]);

    const noVerifyCalls = [];
    const noVerify = await exportTo7z({
      sources: ['D:/raw'],
      target,
      sevenZipPath: 'C:/fake/7z.exe',
      verify: false,
      run: async (args) => {
        noVerifyCalls.push(args);
        return { code: 0 };
      },
    });
    assert.equal(noVerify.ok, true);
    assert.equal(noVerifyCalls.length, 1);

    const failing = await exportTo7z({
      sources: ['D:/raw'],
      target,
      sevenZipPath: 'C:/fake/7z.exe',
      run: async () => ({ code: 2 }),
    });
    assert.equal(failing.ok, false);
    assert.equal(failing.reason, '7z-failed');
    assert.equal(fs.existsSync(target), false);

    const missing = await exportTo7z({ sources: [], target });
    assert.equal(missing.reason, '7z-not-found');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v11070 memory.exportCold7z: validates target, degrades when 7z is absent', async () => {
  const { memory, cleanup } = await makeMemory();
  try {
    await assert.rejects(() => memory.exportCold7z({ target: 'x.txt' }), /\.7z/);
    if (memoryFind7z() === null) {
      const result = await memory.exportCold7z({ target: 'D:/backup/mem.7z' });
      assert.equal(result.ok, false);
      assert.equal(result.reason, '7z-not-found');
    }
  } finally {
    cleanup();
  }
});

test('v11070 the admin tool exposes action=export_7z with target/verify', () => {
  const source = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(source, /'health', 'export_7z'(?:, 'quarantine', 'restore')?\]/);
  assert.match(source, /if \(action === 'export_7z'\)/);
  assert.match(source, /runtime\.memory\.exportCold7z\(/);
});
