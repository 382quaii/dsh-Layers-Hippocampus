/**
 * v1.10.30 — UI 阶段 2：三级层级里的“数据卡”这一级 + 窄容器断点。
 *
 * 阶段 2 的核心不是配色，而是**布局能否自适应宿主槽位**：
 *   - 8 张指标卡原来是 `flex: 1 1 120px`，抽屉（≈360px）里挤成两列且高度参差；
 *   - 现在由 `.mem-statgrid` 的 `auto-fit minmax(132px, 1fr)` 决定列数，窄容器自动两列；
 *   - 断点用**容器查询**（宽度取决于槽位，不是视口），所以 `.mem-ui--box` 必须提供
 *     `container-type: inline-size` 的真实盒子；侧栏图标仍用 `display:contents`。
 *   - 长说明（图谱操作说明 200 字）在窄容器里隐藏，避免占掉半屏。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'ui', 'client.js'), 'utf8');

test('v11030 ui: the stat grid is auto-fit and its cards no longer carry a flex basis', () => {
  assert.match(source, /\.mem-statgrid \{[^}]*grid-template-columns: repeat\(auto-fit, minmax\(132px, 1fr\)\)/);
  assert.ok(source.includes("className: 'mem-statgrid'"), 'the stats container uses the grid class');
  assert.ok(!source.includes("flex: '1 1 120px'"), 'StatCard must not carry its own flex basis');
});

test('v11030 ui: the grid keeps its own basis as the flex item of the ring+stats row', () => {
  // Live regression (2026-12-06): dropping the basis made the grid shrink to content, so
  // auto-fit could only ever produce one column. The basis belongs to the container, not
  // to the cards. The inline grid is also a fallback for a host that blocks <style>.
  assert.ok(source.includes("className: 'mem-statgrid'"));
  assert.match(source, /flex: '1 1 320px'/);
  assert.match(source, /display: 'grid'/);
  assert.match(source, /gridTemplateColumns: 'repeat\(auto-fit, minmax\(132px, 1fr\)\)'/);
  assert.match(source, /display: 'flex', gap: 'var\(--mem-5\)', flexWrap: 'wrap', alignItems: 'flex-start'/);
});

test('v11030 ui: the narrow breakpoint is a container query on a real box', () => {
  assert.match(source, /\.mem-ui--box \{[^}]*container-type: inline-size/);
  assert.match(source, /@container \(max-width: 480px\)/);
  assert.match(source, /\.mem-statgrid \{ grid-template-columns: repeat\(2, 1fr\)/);
  assert.match(source, /\.mem-hide-narrow \{ display: none; \}/);
});

test('v11030 ui: content surfaces opt into the box scope; sidebar icons do not', () => {
  const main = source.match(/mount\('main'[^;]*\);/)?.[0] ?? '';
  const overlay = source.match(/mount\('shell\.overlay'[^;]*\);/)?.[0] ?? '';
  const settings = source.match(/mount\('settings\.section'[^;]*\);/)?.[0] ?? '';
  assert.match(main, /\{ box: true \}/);
  assert.match(overlay, /\{ box: true \}/);
  assert.match(settings, /\{ box: true \}/);
  const sidebar = source.match(/mount\('sidebar\.panellist'[^;]*\);/)?.[0] ?? '';
  assert.ok(!sidebar.includes('box: true'), 'sidebar icon must stay display:contents');
});

test('v11030 ui: the long graph hint is marked mem-hide-narrow', () => {
  assert.ok(source.includes("className: 'mem-hide-narrow'"), 'at least one long hint is guarded');
});
