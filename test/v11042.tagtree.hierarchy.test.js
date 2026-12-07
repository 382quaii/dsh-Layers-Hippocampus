/**
 * v1.10.42 — 标签树的 mid 层：默认设计正确，缺的是“冒号命名空间”这条读法。
 *
 * 现场：`tag-tree.json` 106 root / 0 mid / 0 leaf。不是 bug——现有标签几乎都是
 * `project:dsh`、`lesson` 这类**扁平**标签（没有 `/`），而 `parseTagPath` 只按斜杠拆层，
 * 所以它们全部成为受保护的扁平 root，mid 永远为 0。
 *
 * 处理：新增配置 `tagTree.hierarchy`：
 *   - 'slash'（默认）保持原行为，树逐字节不变；
 *   - 'slash+colon' 额外把 `namespace:name` 读成 root/mid 两级（`project:dsh` →
 *     root 'project' + mid 'dsh'），mid 层才会真正长出来。
 *
 * 这里锁三件事：两种模式的分层结果、配置枚举、以及可编辑/可保存的接线。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { resolveConfig } from '../src/config.js';
import { parseTagPath, rebuildTree } from '../src/tagTreeRebuild.js';
import { EDITABLE_CONFIG_KEYS, validatePatch } from '../src/webRoutes.js';

const root = path.join(import.meta.dirname, '..');
const client = fs.readFileSync(path.join(root, 'ui', 'client.js'), 'utf8');

const EVENTS = [
  { eventId: 'ev_1', eventTime: 1000, tags: ['project:dsh', 'lesson'] },
  { eventId: 'ev_2', eventTime: 2000, tags: ['project:dsh', 'tech/frontend/vue3'] },
];

test('v11042 hierarchy: slash mode keeps colon tags flat (byte-identical default)', () => {
  assert.equal(parseTagPath('project:dsh'), null);
  assert.deepEqual(parseTagPath('tech/frontend/vue3'), { root: 'tech', mid: 'frontend', leaf: 'vue3' });

  const tree = rebuildTree({ events: EVENTS, now: 5000, config: { hierarchy: 'slash' } });
  const flat = tree.nodes.get('root:project:dsh');
  assert.ok(flat && flat.flat === true, 'colon tag stays a flat root');
  assert.equal([...tree.nodes.values()].filter((node) => node.level === 'mid').length, 1, 'only the slash tag has a mid');
});

test('v11042 hierarchy: slash+colon gives namespace:name a root and a mid', () => {
  assert.deepEqual(parseTagPath('project:dsh', { colon: true }), { root: 'project', mid: 'dsh', leaf: null });

  const tree = rebuildTree({ events: EVENTS, now: 5000, config: { hierarchy: 'slash+colon' } });
  assert.equal(tree.nodes.has('root:project'), true);
  assert.equal(tree.nodes.has('mid:dsh'), true);
  assert.equal(tree.nodes.get('mid:dsh').parentId, 'root:project');
  assert.equal(tree.nodes.has('root:project:dsh'), false, 'the flat duplicate is gone in this mode');

  const mids = [...tree.nodes.values()].filter((node) => node.level === 'mid');
  assert.equal(mids.length, 2, 'dsh + frontend');
});

test('v11042 hierarchy: the config accepts the two modes and rejects anything else', () => {
  assert.equal(resolveConfig({ dataDir: 'x' }).tagTree.hierarchy, 'slash');
  assert.equal(resolveConfig({ dataDir: 'x', tagTree: { hierarchy: 'slash+colon' } }).tagTree.hierarchy, 'slash+colon');
  assert.throws(
    () => resolveConfig({ dataDir: 'x', tagTree: { hierarchy: 'colon-only' } }),
    (error) => error.code === 'MEM_E_CONFIG_UNKNOWN_ENUM',
  );
});

test('v11042 hierarchy: it is editable over HTTP and wired into the settings page', () => {
  assert.ok(EDITABLE_CONFIG_KEYS.includes('tagTree.hierarchy'));
  assert.deepEqual(validatePatch({ 'tagTree.hierarchy': 'slash+colon' }), {
    tagTree: { hierarchy: 'slash+colon' },
  });
  assert.match(client, /hierarchy: config\.tagTree\?\.hierarchy/);
  assert.ok(/'(?:tagTree\.hierarchy)': (?:draft|source)\.tagTree\.hierarchy/.test(client), 'save() sends it');
  assert.ok(client.includes('标签层级解析（tagTree.hierarchy）'), 'the settings control exists');
});
