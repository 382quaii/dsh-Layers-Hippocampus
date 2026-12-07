/**
 * v1.11.11 — 用户不要抽屉/启动器：入口只剩侧栏图标 + 主栏面板，设置页是唯一配置面。
 *
 * 同时锁住这次踩过的两个真实坑：
 *   1. 设置页 occupant 必须能渲染（hook 放错组件导致 `mainPanelEnabled is not defined` 白屏）；
 *   2. 主栏面板必须是真正的滚动视口（内容比容器高却滚不动）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');

test('v11049 surfaces: icon + main panel only; no footer launcher, no drawer', () => {
  for (const symbol of ['SidebarMemoryAction', 'MemoryOverlay', 'memoryPanelStore', 'readMainPanelEnabled', 'MAIN_PANEL_KEY']) {
    assert.equal(source.includes(symbol), false, `${symbol} must not exist`);
  }
  assert.equal(/mount\('sidebar\.footer\.action'/.test(source), false);
  assert.equal(/mount\('shell\.overlay'/.test(source), false);
  assert.match(source, /mount\('main', \{ key: MEMORY_PANEL_ID \}/);
  assert.match(source, /mount\('sidebar\.panellist', \{ id: MEMORY_PANEL_ID/);
  assert.match(source, /mount\('settings\.section'[^;]*\);/);
});

test('v11049 scroll: the main host is a real viewport, not a fixed-height box', () => {
  const hostStart = source.indexOf('function MemoryPanelHost');
  const hostBody = source.slice(hostStart, source.indexOf('function ', hostStart + 10));
  // v1.11.13: the slot wrapper has no reliable height chain, so the host measures the
  // viewport and sets an explicit pixel height before letting overflow-y scroll.
  assert.match(hostBody, /overflowY: 'auto'/);
  assert.match(hostBody, /minHeight: 0/);
  assert.match(hostBody, /window\.innerHeight - top/);
  assert.match(hostBody, /node\.style\.height = `\$\{available\}px`/);
  assert.match(hostBody, /addEventListener\('resize', fit\)/);
});

test('v11049 settings: the section is behind an error boundary and its hooks live inside MemorySettings', () => {
  assert.match(source, /function MemorySettingsHost\(props\)/);
  assert.match(source, /PanelErrorBoundary \? h\(PanelErrorBoundary, null, h\(MemorySettings, props\)\)/);
  // The v1.11.9 blank-page bug: the surface hook was anchored into SpaceSelector.
  const settingsStart = source.indexOf('function MemorySettings(');
  assert.ok(settingsStart > 0);
  assert.equal(source.includes('mainPanelEnabled'), false, 'the surface switch is gone with the drawer');
});

test('v11049 settings: every bag-read the groups use is actually in the bag (foldOrder regression)', () => {
  // v1.10.38 put the fold-order line inside SettingsIngestGroup, which read `foldOrder`
  // as a free variable -> "foldOrder is not defined" and a blank settings page.
  const ingestStart = source.indexOf('function SettingsIngestGroup(bag)');
  const ingestHead = source.slice(ingestStart, source.indexOf('return [', ingestStart));
  assert.match(ingestHead, /foldOrder\b/, 'the ingest group must destructure foldOrder');
  assert.match(source, /const foldOrder = validateFoldOrdering\(\{/);
  const bagStart = source.indexOf('const settingsBag = {');
  const bagBlock = source.slice(bagStart, source.indexOf('};', bagStart));
  assert.match(bagBlock, /foldOrder,/, 'the bag must carry foldOrder');
});

test('v11049 P8.3 IA: four key cards stay, the diagnostic three live behind a toggle', () => {
  assert.match(source, /const \[statDetails, setStatDetails\] = React\.useState\(false\);/);
  // The three secondary cards are only rendered inside the statDetails branch.
  assert.match(source, /\.\.\.\(statDetails\s*\n?\s*\? \[/);
  assert.match(source, /显示详情（标签树 \/ raw 覆盖 \/ 冷归档）/);
  assert.match(source, /收起详情（只留 4 张关键卡）/);
  // The key four are unconditional.
  for (const label of ['总记忆数', '活跃标签', '累计节省 Token', '图谱']) {
    assert.ok(source.includes(`label: '${label}'`), `${label} must stay unconditional`);
  }
});

test('v11049 P8.1: one shared GET channel, hidden pause, cursor ref', () => {
  assert.match(source, /const GET_CACHE_MS = 750;/);
  assert.match(source, /if \(hit\.pending\) return hit\.pending;/);
  assert.match(source, /document\.visibilityState === 'hidden'/);
  assert.match(source, /const cursorRef = React\.useRef\(0\);/);
  assert.equal(source.includes('feed.cursor]);'), false, 'the cursor must not restart the timer');
});
