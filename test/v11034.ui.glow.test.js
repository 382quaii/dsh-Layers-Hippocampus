/**
 * v1.10.34 — UI 阶段 3：图谱光效的颜色跟随主题 token，而不是写死深色 hex。
 *
 * 方案原文（session-8d8bc7a6）：「图谱与光效的色是硬编码冷色，不跟主题」——
 * `#0a1b3d`、`#ffe3b0`、`#ffb481`、`#5a2b00` 写在 JS 里，浅色主题下与暖橙撞色。
 *
 * SVG 的 presentation attribute 不解析 `var()`（源码注释也写了这一点），但这里的光效不是
 * attribute：preset 的值被写进 `--hip-glow-*` 自定义属性，再由 GRAPH_STYLE 的 CSS 规则消费，
 * 所以 `var(--mem-*)` 与 `color-mix()` 在这里都能正常解析。
 *
 * 锁三件事：
 *   1. 三个 preset 里没有 hex；
 *   2. 每个 preset 都引用 `var(--mem-` 与 `color-mix(`；
 *   3. 用户自定义 glow 色那条 hex 路径仍然保留（mixHex 还在）。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'ui', 'client.js'), 'utf8');

test('v11034 ui: glow presets are token expressions, not hardcoded hex', () => {
  const block = source.match(/const GLOW_PRESETS = \{[\s\S]*?\n      \};/)?.[0] ?? '';
  assert.ok(block.length > 0, 'GLOW_PRESETS must exist');
  assert.doesNotMatch(block, /#[0-9a-fA-F]{6}/, 'no hex literal may remain in the presets');
  for (const token of ['var(--mem-accent)', 'var(--mem-ok)', 'var(--mem-warn)']) {
    assert.ok(block.includes(token), `missing ${token}`);
  }
  const mixes = block.match(/color-mix\(in oklab, var\(--mem-[a-z]+\) [0-9]+%, transparent\)/g) ?? [];
  assert.ok(mixes.length >= 6, `every weak/capture needs a color-mix (got ${mixes.length})`);
});

test('v11034 ui: the custom-hex path is still supported', () => {
  assert.match(source, /function glowColors\(\{ preset = 'accent', custom = null \}/);
  assert.match(source, /if \(normalizeHex\(custom\)\)/);
  assert.ok(source.includes('mixHex(base'), 'custom colours are still mixed from the given hex');
});

test('v11034 ui: graph edges and frame already read palette tokens', () => {
  assert.match(source, /stroke: edge\.ghost \? palette\.warn : palette\.border/);
  assert.match(source, /stroke: palette\.border,\n\s+strokeDasharray: '6 6'/);
});
