/**
 * v1.11.9 — P8.3（第一刀）：抽屉常驻、主栏可选，以及"面板本身可滚动"。
 *
 * 现场（2026-12-07）：P8.0 删掉抽屉后，主栏面板**无法滚动**；同时用户明确要求
 * "抽屉常驻，主栏可选（省渲染）"，代价是同一面板存在两份渲染。
 *
 * 结构：
 *   - `shell.overlay`（抽屉）+ `sidebar.footer.action`（打开按钮）+ `settings` 永远注册；
 *   - `main` / `sidebar.panellist` 只在浏览器标志 `hippocampus:main-panel` !== 'off' 时注册；
 *   - 抽屉正文与主栏宿主都是独立滚动容器（height 链 + overflowY + overscroll）。
 *
 * 这条测试锁结构，不锁像素；真正的滚动行为用 Windows-MCP 在浏览器里验收。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');

test('v11049 P8.3: the drawer is always registered; the main copy is behind a browser flag', () => {
  assert.match(source, /const MAIN_PANEL_KEY = 'hippocampus:main-panel';/);
  assert.match(source, /function readMainPanelEnabled\(\)/);
  assert.match(source, /function writeMainPanelEnabled\(on\)/);
  assert.match(source, /mount\('sidebar\.footer\.action'[^;]*\);/);
  assert.match(source, /mount\('shell\.overlay'[^;]*\);/);
  assert.match(source, /if \(readMainPanelEnabled\(\)\) \{/);
  // no render-time probe
  for (const symbol of ['markPanelSeat', 'usePanelSeat', 'panelSeatStore']) {
    assert.equal(source.includes(symbol), false, `${symbol} must not exist`);
  }
});

test('v11049 P8.3: both surfaces are real scroll viewports', () => {
  const overlayStart = source.indexOf('function MemoryOverlay');
  const overlayBody = source.slice(overlayStart, source.indexOf('function ', overlayStart + 10));
  assert.match(overlayBody, /overflowY: 'auto'/);
  assert.match(overlayBody, /overscrollBehavior: 'contain'/);

  const hostStart = source.indexOf('function MemoryPanelHost');
  const hostBody = source.slice(hostStart, source.indexOf('function ', hostStart + 10));
  assert.match(hostBody, /overflowY: 'auto'/);
  assert.match(hostBody, /display: 'flex'/);
});

test('v11049 P8.1: one shared GET channel, hidden pause, cursor ref', () => {
  assert.match(source, /const GET_CACHE_MS = 750;/);
  assert.match(source, /if \(hit\.pending\) return hit\.pending;/);
  assert.match(source, /document\.visibilityState === 'hidden'/);
  assert.match(source, /const cursorRef = React\.useRef\(0\);/);
  assert.match(source, /query\.set\('since', String\(cursorRef\.current \|\| 0\)\)/);
  assert.equal(source.includes('feed.cursor]);'), false, 'the cursor must not restart the timer');
});

test('v11049 P8.3: the settings page exposes the main-panel switch', () => {
  assert.match(source, /主栏面板（侧栏图标直达）/);
  assert.match(source, /writeMainPanelEnabled\(value\)/);
  assert.match(source, /切换后刷新页面生效/);
  // The state hook must live INSIDE MemorySettings. It was first anchored on the wrong
  // component (SpaceSelector), which produced "mainPanelEnabled is not defined" and a
  // blank settings page at runtime.
  const settingsStart = source.indexOf('function MemorySettings(');
  const hookIndex = source.indexOf('const [mainPanelEnabled, setMainPanelEnabled] = React.useState(readMainPanelEnabled());');
  assert.ok(settingsStart > 0, 'MemorySettings exists');
  assert.ok(hookIndex > settingsStart, 'the hook must be declared after MemorySettings starts');
  const spaceStart = source.indexOf('function SpaceSelector(');
  assert.ok(!(hookIndex > spaceStart && hookIndex < settingsStart), 'the hook must not sit in SpaceSelector');
});
