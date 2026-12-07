/**
 * v1.11.6（P9）— 设置页字段级红字。
 *
 * 现状（v1.10.44）：保存失败时错误只出现在顶部横幅，靠 `scrollIntoView` + 高亮把用户带到控件；
 * 用户还得把视线从横幅挪回控件。P9 要求错误直接挂在**出错的控件下面**。
 *
 * 实现约束：不引入 React Context 重排（30+ 个控件），复用已有的
 * `[data-setting-key]` 定位，在 status 变化时把红字节点挂到该控件末尾，并在下次
 * status 变化/卸载时清掉——不能让上一轮的红字残留到别的字段。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');

test('v11047 P9: the error line is attached to the named control, not only the banner', () => {
  // The named control is still the anchor.
  assert.match(source, /document\.querySelector\(`\[data-setting-key="\$\{String\(status\.key\)\}"\]`\)/);
  // A field-level line is created and appended to that anchor.
  assert.match(source, /const line = document\.createElement\('div'\);/);
  assert.match(source, /line\.className = 'mem-field-error';/);
  assert.match(source, /line\.textContent = status\.fieldMessage \|\| status\.text;/);
  assert.match(source, /node\.appendChild\(line\);/);
  // The control itself is marked invalid, not just flashed.
  assert.match(source, /node\.classList\.add\('mem-setting-hit', 'mem-setting-invalid'\);/);
});

test('v11047 P9: switching the failing field never leaves a stale red line behind', () => {
  assert.match(source, /document\.querySelectorAll\('\.mem-field-error'\)\.forEach\(\(node\) => node\.remove\(\)\);/);
  assert.match(source, /document\.querySelectorAll\('\.mem-setting-invalid'\)\.forEach\(/);
  assert.match(source, /line\.remove\(\);/);
  assert.match(source, /node\.classList\.remove\('mem-setting-invalid'\);/);
});

test('v11047 P9: the save error carries a concise fieldMessage', () => {
  assert.match(source, /fieldMessage: error\.message \|\| '保存失败'/);
  assert.match(source, /key: error\.key \?\? null, fieldMessage:/);
});

test('v11047 P9: the field error uses the danger token and the caption size', () => {
  assert.match(source, /\.mem-setting-invalid \{ outline: 1px solid var\(--mem-danger\);/);
  assert.match(source, /\.mem-field-error \{ margin-top: 4px; color: var\(--mem-danger\); font-size: var\(--mem-fs-caption\);/);
  assert.match(source, /--mem-fs-caption: 11px;/);
});
