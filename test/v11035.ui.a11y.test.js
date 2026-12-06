/**
 * v1.10.35 — UI 阶段 4：无障碍与降级（aria、reduced-motion、空/错态）。
 *
 * 方案原文（session-8d8bc7a6）：「aria 只有 10 处；图标按钮缺 aria-label；
 * prefers-reduced-motion 只覆盖 1 处；加载/失败态没有 role」。
 *
 * 本轮锁四件事：
 *   1. 全局 reduced-motion：所有动画/过渡都关，而不是只关我们记得的那三个；
 *   2. 图谱画布是 `role="img"` 且有描述节点/边数的 aria-label；
 *   3. 加载态 `role=status`、失败态 `role=alert`（读屏应当听得出区别）；
 *   4. 标签 chip 是 toggle：带 `aria-pressed`；空态带 `role=status`。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'ui', 'client.js'), 'utf8');

test('v11035 a11y: reduced motion turns off every animation and transition', () => {
  const block = source.match(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(block.includes('.mem-ui button { transition: none !important; }'), 'button transitions off');
  assert.match(block, /\.mem-ui \*, \.mem-ui \*::before, \.mem-ui \*::after \{/);
  assert.match(block, /animation-duration: 0\.001ms !important;/);
  assert.match(block, /transition-duration: 0\.001ms !important;/);
});

test('v11035 a11y: the graph canvas announces itself as an image with counts', () => {
  assert.match(source, /role: 'img',/);
  assert.match(source, /'aria-label': `知识图谱：\$\{nodes\.length\} 个节点、\$\{edges\.length\} 条边`/);
});

test('v11035 a11y: loading is a status, failure is an alert', () => {
  assert.match(source, /role: graphState\.error \? 'alert' : 'status'/);
  assert.match(source, /'aria-live': graphState\.error \? 'assertive' : 'polite'/);
});

test('v11035 a11y: tag chips expose their toggle state and the empty state is a status', () => {
  assert.match(source, /'aria-pressed': active/);
  assert.match(source, /role: 'status', style: \{ fontSize: 'var\(--mem-fs-caption\)', color: palette\.muted \} \}, '暂无标签'/);
});
