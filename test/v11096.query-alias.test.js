/** v1.17.16 — context association through the existing alias dictionary only. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { expandWithAliasDictionary } from '../src/queryAlias.js';

test('v11096 alias dictionary expands phrasing without touching tags/graph/ngram', () => {
  const aliases = { '红盾': 'Hard Lessons', '示例': 'example' };
  const hit = expandWithAliasDictionary('那个红盾是怎么拦的', aliases);
  assert.equal(hit.applied, true);
  assert.deepEqual(hit.added, [{ alias: '红盾', canonical: 'Hard Lessons' }]);
  assert.equal(hit.text, '那个红盾是怎么拦的 Hard Lessons');

  const noHit = expandWithAliasDictionary('普通查询', aliases);
  assert.equal(noHit.applied, false);
  assert.equal(noHit.text, '普通查询');
  assert.deepEqual(noHit.added, []);

  // canonical already present → don't append twice
  assert.equal(expandWithAliasDictionary('红盾 Hard Lessons', aliases).applied, false);
  // one pass only: canonical is never re-expanded as an alias
  const chain = expandWithAliasDictionary('A', { A: 'B', B: 'C' });
  assert.equal(chain.text, 'A B');
  assert.deepEqual(chain.added, [{ alias: 'A', canonical: 'B' }]);
  // empty / null inputs are harmless
  assert.equal(expandWithAliasDictionary('', aliases).applied, false);
  assert.equal(expandWithAliasDictionary('x', null).applied, false);
  // ASCII alias matching is case-insensitive
  assert.equal(expandWithAliasDictionary('OTP', { otp: 'one time password' }).applied, true);
});

test('v11096 recall uses entityAliases.list() and reports aliasExpansion, nothing else persisted', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /import \{ expandWithAliasDictionary \} from '\.\/src\/queryAlias\.js';/);
  assert.match(plugin, /runtime\.memory\?\.entityAliases\?\.list\?\.\(\) \?\? \{\}/);
  assert.match(plugin, /aliasExpansion = expandWithAliasDictionary\(baseText, aliasDictionary\)/);
  assert.match(plugin, /result\.aliasExpansion = \{/);
  assert.match(plugin, /'alias-expanded:' \+ aliasExpansion\.added\.map/);
  // The dictionary expansion must not add associations/tag-graph mutations in query path.
  const snippet = plugin.slice(plugin.indexOf('aliasExpansion = expandWithAliasDictionary'));
  assert.equal(/graphAssociations|addTag|graph\.add/.test(snippet.slice(0, 200)), false);
});
