/**
 * v1.11.7 — `ownership: lone` 的卸载安全提示。
 *
 * 背景（用户原话）：把折叠交回海马体（lone）之后，要小心“插件被市场禁用/删除 + 宿主
 * compaction 也被关掉 = 上下文无限增长（billion-context）”的组合。
 *
 * 这条不算软件 bug，而是部署约束，所以：界面上把“lone 前请确认宿主 compaction 仍启用”
 * 写进 hint；ownership 判定在探测到宿主压缩没开时，把 reason 标成
 * `lone(no-host-fallback)`，让状态行能直接看出“现在没有兜底”。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { decideOwnership } from '../src/context/ownership.js';

const OWNER = 'hippocampus';

test('v11048 ownership: lone keeps folding on, and names the missing host fallback', () => {
  const withFallback = decideOwnership({ owner: OWNER, mode: 'lone', foreign: [], peers: { probed: true, hostCompaction: 'enabled' } });
  assert.equal(withFallback.smartPrune, 'on');
  assert.equal(withFallback.reason, 'lone');

  const withoutFallback = decideOwnership({ owner: OWNER, mode: 'lone', foreign: [], peers: { probed: true, hostCompaction: 'disabled' } });
  assert.equal(withoutFallback.smartPrune, 'on');
  assert.equal(withoutFallback.reason, 'lone(no-host-fallback)', 'the status line must say there is no safety net');

  const unknown = decideOwnership({ owner: OWNER, mode: 'lone', foreign: [], peers: null });
  assert.equal(unknown.reason, 'lone', 'an unreadable probe is not a detected missing fallback');
});

test('v11048 ownership: the settings hint warns before unlone/uninstall trouble', () => {
  const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');
  assert.match(source, /选 lone 前请确认宿主 compaction 仍然启用/);
  assert.match(source, /插件被市场禁用\/删除后，它是唯一的兜底/);
});
