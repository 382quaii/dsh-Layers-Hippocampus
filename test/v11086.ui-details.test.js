/** v1.17.5 — WorkModeCard can edit L1 details (details map) and clears them with null. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const client = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');

test('v11086 the work card edits L1 details per section and sends null when cleared', () => {
  assert.ok(client.includes("const DETAIL_FIELDS = [['goal', '目标'], ['phase', '阶段'], ['done', '已完成'], ['next', '下一步'], ['decisions', '关键决定'], ['risks', '风险 / 未决'], ['files', '相关文件']];"));
  assert.ok(client.includes("else if (existing[key]) detailsPatch[key] = null;"));
  assert.ok(client.includes('details: detailsPatch,'));
  assert.ok(client.includes("field('详情 · ' + label, 'detail_' + key, true)"));
  assert.ok(client.includes('展开详情（L1 · 选填）'));
  assert.ok(client.includes("details[key] || ''"));
});
