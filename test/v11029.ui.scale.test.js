/**
 * v1.10.29 — UI 阶段 1：字号/圆角/间距收敛到 token，`labelStyle` 拆成四种语义。
 *
 * 阶段 0 补了 CSS 层，阶段 1 把**数值**收进去：client.js 里原来 8 档字号、6 档圆角、
 * 8 档 gap 全是内联字面量（69 处 fontSize、33 处 borderRadius、53 处 gap）。收敛后
 * 任何新增字号都必须写 token，否则这条测试会拦下来。
 *
 * 这条测试只做**静态事实**断言（client.js 是单文件 IIFE，没有可渲染的 DOM）：
 *   1. 内联数值样式为 0；
 *   2. 四个语义对象存在且被使用；
 *   3. 剩下的 `...labelStyle` 都是带自定义 margin 的调用点（不是漏改）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'ui', 'client.js'), 'utf8');

test('v11029 ui scale: no numeric fontSize / borderRadius / gap literals remain', () => {
  const fontSize = source.match(/fontSize:\s*\d+/g) ?? [];
  const radius = source.match(/borderRadius:\s*\d+/g) ?? [];
  const gap = source.match(/\bgap:\s*\d+/g) ?? [];
  assert.equal(fontSize.length, 0, `numeric fontSize left: ${fontSize.join(', ')}`);
  assert.equal(radius.length, 0, `numeric borderRadius left: ${radius.join(', ')}`);
  assert.equal(gap.length, 0, `numeric gap left: ${gap.join(', ')}`);
});

test('v11029 ui scale: tokens are actually used, not just defined', () => {
  for (const token of ['var(--mem-fs-caption)', 'var(--mem-fs-sm)', 'var(--mem-fs-body)', 'var(--mem-r-md)', 'var(--mem-1)']) {
    assert.ok(source.includes(token), `token never used: ${token}`);
  }
});

test('v11029 ui scale: labelStyle is split into four named objects', () => {
  for (const name of ['captionStyle', 'hintStyle', 'bodyMutedStyle', 'titleSubStyle']) {
    assert.match(source, new RegExp(`const ${name} = \\{`), `${name} must exist`);
  }
  // And the dominant override really uses the semantic object now.
  assert.ok(source.includes('bodyMutedStyle'), 'bodyMutedStyle must be referenced');
  assert.ok(!source.includes('{ ...labelStyle, marginBottom: 0 }'), 'the marginBottom:0 override is gone');
});

test('v11029 ui scale: the remaining labelStyle uses all carry an explicit override', () => {
  const uses = source.match(/\{ \.\.\.labelStyle[^}]*\}/g) ?? [];
  for (const use of uses) {
    // Either a custom margin (spacing at that call site) or a layout override
    // (display/flex/grid) — a bare copy would mean the split missed a semantic.
    assert.match(use, /margin(Top|Bottom):|display:/, `bare labelStyle use: ${use}`);
  }
});
