/**
 * v1.10.39 — 设置页 P1/P2 收尾：
 *   1. 「高级与危险」折叠区：逃生舱默认收起（不改变行为，只改暴露面）；
 *   2. 窄容器下设置页导轨横过来（容器查询，和阶段 2 的 `.mem-ui--box` 同一套机制）；
 *   3. 保存失败的提示带上服务端返回的字段名（`error.key`）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'ui', 'client.js'), 'utf8');

test('v11039 settings: the escape hatch lives inside a collapsed danger zone', () => {
  assert.match(source, /function DangerZone\(props\)/);
  assert.match(source, /const \[open, setOpen\] = React\.useState\(false\)/, 'collapsed by default');
  assert.match(source, /'aria-expanded': open/);
  assert.match(source, /h\(DangerZone, null,/, 'the escape hatch is wrapped');
  assert.match(source, /高级与危险（默认收起）/);
  // The behaviour itself must be untouched: the original handler still exists.
  assert.match(source, /onClick: resetHandoffState, disabled: escapeBusy/);
});

test('v11039 settings: the rail turns horizontal in a narrow container', () => {
  assert.match(source, /className: 'mem-settings-nav'/);
  assert.match(source, /\.mem-settings-nav \{[\s\S]*?flex-direction: row !important;/);
  assert.match(source, /\.mem-settings-nav \{[\s\S]*?overflow-x: auto;/);
});

test('v11039 settings: a rejected key is named in the save error banner', () => {
  assert.match(source, /error\.key \? `（字段 \$\{error\.key\}）` : ''/);
});
