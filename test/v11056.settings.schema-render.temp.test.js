/** v1.11.19 — P8.2 逐组迁移第二组：L2.5 隔离期/晋升窗口。 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { EDITABLE_CONFIG_KEYS } from '../src/webRoutes.js';

const source = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');
const PATHS = ['temp.ttlDays', 'temp.promotionWindowDays'];

test('v11056 L2.5 knobs are schema-driven', () => {
  for (const path of PATHS) {
    assert.ok(EDITABLE_CONFIG_KEYS.includes(path), `${path} editable`);
    assert.ok(source.includes(`'${path}': {`), `${path} has UI metadata`);
    assert.ok(source.includes(`draft: '${path}'`), `${path} binds its draft path`);
    assert.equal(source.includes(`edit('${path}'`), false, `${path} must not keep a hand-written edit()`);
  }
  assert.match(source, /paths: \['temp\.ttlDays', 'temp\.promotionWindowDays'\]/);
});
