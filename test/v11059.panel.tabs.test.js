/**
 * v1.11.22 — P8.3 tab 化：总览 / 图谱 / 记忆。
 *
 * 面板此前是一条长列（存储环 → 4+3 卡 → 归档明细 → 搜索 → 图谱 → 记忆列表 → 维护）。
 * 现在三块内容各包一个 `data-panel-tab` 容器，用 display 切换而不是卸载组件——hooks 顺序
 * 与滚动位置保持稳定，也避免切 tab 时重新请求。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');

test('v11059 the panel has three tabs and one display-only wrapper each', () => {
  assert.match(source, /const \[panelTab, setPanelTab\] = React\.useState\('overview'\);/);
  for (const tab of ['overview', 'graph', 'memories']) {
    assert.ok(source.includes(`'data-panel-tab': '${tab}'`), `${tab} wrapper exists`);
    assert.match(
      source,
      new RegExp(`display: panelTab === '${tab}' \\? 'block' : 'none'`),
      `${tab} toggles by display`,
    );
  }
  for (const label of ["{ id: 'overview', label: '总览' }", "{ id: 'graph', label: '图谱' }", "{ id: 'memories', label: '记忆' }"]) {
    assert.ok(source.includes(label), `${label} present`);
  }
});

test('v11059 the wrappers enclose the expected sections, in order', () => {
  const overviewAt = source.indexOf("'data-panel-tab': 'overview'");
  const graphAt = source.indexOf("'data-panel-tab': 'graph'");
  const memoriesAt = source.indexOf("'data-panel-tab': 'memories'");
  const maintenanceAt = source.indexOf("}, '维护'),");
  assert.ok(overviewAt > 0 && graphAt > overviewAt && memoriesAt > graphAt && maintenanceAt > memoriesAt);
  // TagSearch/KnowledgeGraph live inside the graph wrapper; the memories card inside its own.
  const graphSlice = source.slice(graphAt, memoriesAt);
  assert.ok(graphSlice.includes('h(TagSearch'), 'search belongs to the graph tab');
  const memorySlice = source.slice(memoriesAt, maintenanceAt);
  assert.ok(memorySlice.includes('记忆详情'), 'the memories card belongs to the memories tab');
});
