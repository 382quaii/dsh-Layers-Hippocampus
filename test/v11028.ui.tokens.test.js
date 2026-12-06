/**
 * v1.10.28 — UI 阶段 0：视觉 token + 按钮四态是**注入的 CSS**，而不是又一堆内联 style。
 *
 * 为什么要有这条测试：client.js 是单个 272KB 的 IIFE，任何“样式”都很容易退回内联对象；
 * 而内联 style 无法表达 :hover / :focus-visible / @container —— 这正是 8d8bc7a6 方案里
 * 体检出来的根因（hover 0 处、focus-visible 0 处）。这里锁住四个结构性事实：
 *
 *   1. 有一份内联 CSS 文本，含 token、四态选择器、prefers-reduced-motion；
 *   2. 注入是幂等的（data-mem-ui 去重）且失败不抛（硬规则 2：factory 不许炸 Web boot）；
 *   3. 每个 surface 都被 `.mem-ui` 作用域包住，display:contents 不改宿主布局；
 *   4. 注册时包的是 memSurface(component)，不是裸组件（否则 CSS 作用域不存在）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const file = path.join(import.meta.dirname, '..', 'ui', 'client.js');
const source = fs.readFileSync(file, 'utf8');

test('v11028 ui: the stylesheet carries tokens, the four button states and reduced motion', () => {
  assert.match(source, /const MEM_UI_CSS = String\.raw`/, 'the CSS must live in one inspectable string');
  for (const token of ['--mem-fs-body', '--mem-fs-caption', '--mem-r-lg', '--mem-mono', '--mem-focus', '--mem-sunken']) {
    assert.ok(source.includes(token), `missing token ${token}`);
  }
  assert.match(source, /button:hover:not\(\[disabled\]\)/, 'hover state selector');
  assert.match(source, /button:active:not\(\[disabled\]\)/, 'active state selector');
  assert.match(source, /button:focus-visible/, 'keyboard focus ring');
  assert.match(source, /prefers-reduced-motion: reduce/, 'reduced-motion guard');
});

test('v11028 ui: the scope is display:contents so the host layout does not change', () => {
  assert.match(source, /\.mem-ui \{ display: contents; \}/);
  assert.match(source, /const memSurface = \(Component/, 'surface wrapper helper');
  // v1.10.30 added the `--box` variant (a real box for container queries); the default
  // scope must still be display:contents.
  assert.match(
    source,
    /className: box \? 'mem-ui mem-ui--box' : 'mem-ui'/,
    'wrapper renders .mem-ui (plus --box for content surfaces)',
  );
});

test('v11028 ui: injection is idempotent, guarded, and runs at mount time', () => {
  assert.match(source, /style\[data-mem-ui\]/, 'dedupe selector');
  assert.match(source, /let memUiStyleInstalled = false;/);
  assert.match(source, /ensureMemUiStyles\(\);\s*\n\s*\n\s*const mount =/, 'apply installs the sheet before mounting');
});
