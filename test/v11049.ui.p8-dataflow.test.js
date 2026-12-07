/**
 * v1.11.8 — P8.0 + P8.1（第一刀）：一入口、一实例、一条数据流。
 *
 * P8.0：侧栏图标打开 `main` 面板；footer 兜底与它的抽屉副本（`shell.overlay`）都删除，
 *       同时删掉 `markPanelSeat`/`usePanelSeat` 那套"渲染期隐藏"探针。
 * P8.1：客户端只有一条共享的 GET 通道（同 URL 并发合并 + 750ms 结果缓存）；隐藏标签页
 *       的 stats 轮询暂停；activity 的 cursor 不再进 effect 依赖（否则每批数据重启 1s 定时器）；
 *       config 轮询默认从 3s 降到 15s。
 *
 * 这条测试锁的是**结构**，不是像素：删除某个补丁却把测试留在原地，正是这次重构最容易
 * 回归的形态。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');

test('v11049 P8.0: one entry, one instance — no footer fallback, no drawer copy', () => {
  for (const symbol of ['markPanelSeat', 'usePanelSeat', 'panelSeatStore', 'SidebarMemoryAction', 'memoryPanelStore', 'MemoryOverlay']) {
    assert.equal(source.includes(symbol), false, `${symbol} must not exist`);
  }
  assert.equal(/mount\('sidebar\.footer\.action'/.test(source), false);
  assert.equal(/mount\('shell\.overlay'/.test(source), false);
  // The icon is the only entry; the main panel is the only surface.
  assert.match(source, /mount\('sidebar\.panellist', \{ id: MEMORY_PANEL_ID/);
  assert.match(source, /mount\('main', \{ key: MEMORY_PANEL_ID \}/);
});

test('v11049 P8.1: one shared GET channel (in-flight merge + short cache)', () => {
  assert.match(source, /const GET_CACHE_MS = 750;/);
  assert.match(source, /const getCache = new Map\(\)/);
  assert.match(source, /function getJson\(url, init\) \{/);
  assert.match(source, /return fetchJson\(url, init\);/);
  assert.match(source, /if \(hit\.pending\) return hit\.pending;/);
  assert.match(source, /async function fetchJson\(url, init\) \{/);
});

test('v11049 P8.1: hidden tabs stop polling; activity cursor lives in a ref', () => {
  assert.match(source, /document\.visibilityState === 'hidden'/);
  assert.match(source, /const cursorRef = React\.useRef\(0\);/);
  assert.match(source, /query\.set\('since', String\(cursorRef\.current \|\| 0\)\)/);
  assert.equal(source.includes('feed.cursor]);'), false, 'the cursor must not restart the timer');
  assert.match(source, /function useConfig\(\{ pollMs = 15000 \} = \{\}\)/);
});
