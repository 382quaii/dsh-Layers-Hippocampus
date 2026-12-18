/** v1.17.6 — memory text with {{…}} must not break DSH prompt-variable assembly. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { neutralizeTemplateBraces } from '../src/utils/promptLayout.js';

const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');

test('v11087 neutralizeTemplateBraces defuses invalid and valid prompt variables in memory text', () => {
  assert.equal(neutralizeTemplateBraces('见 {{输入}} 模板'), '见 { {输入} } 模板');
  assert.equal(neutralizeTemplateBraces('{{name}}'), '{ {name} }');
  assert.equal(neutralizeTemplateBraces('plain {x} text'), 'plain {x} text');
  assert.equal(neutralizeTemplateBraces(null), null);
  assert.ok(plugin.includes('neutralizeTemplateBraces(text)'));
  assert.ok(plugin.includes('return neutralizeTemplateBraces(text);'));
});
