/** v1.11.21 — P8.2 收口：graph 规模 + 原生窗口迁入 schema 表；重复控件删除。 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { EDITABLE_CONFIG_KEYS } from '../src/webRoutes.js';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');
const PATHS = ['graphMaxNodes', 'graphMaxEdges', 'context.nativeTokenLimit'];

test('v11058 graph size and the native window are schema-driven', () => {
  for (const path of PATHS) {
    assert.ok(EDITABLE_CONFIG_KEYS.includes(path), `${path} editable`);
    assert.ok(source.includes(`'${path}': {`), `${path} has UI metadata`);
    assert.ok(source.includes(`draft: '${path}'`), `${path} binds its draft path`);
    assert.equal(source.includes(`edit('${path}'`), false, `${path} must not keep a hand-written edit()`);
  }
  assert.match(source, /paths: \['graphMaxNodes', 'graphMaxEdges'\]/);
  assert.match(source, /paths: \['context\.nativeTokenLimit'\]/);
});

test('v11058 the duplicated graphMaxEdges control is gone (one owner)', () => {
  assert.equal(source.split("draft: 'graphMaxEdges'").length - 1, 1, 'exactly one UI-table entry');
  assert.equal(source.includes("label: '图谱最大边数（graphMaxEdges）'"), false, 'space-group copy removed');
  assert.match(source, /duplicate graphMaxEdges control removed/);
});
