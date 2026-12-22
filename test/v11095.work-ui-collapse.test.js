/** v1.17.15 — work-mode card: collapsed one-line summary + expand; reminder text no longer becomes the goal. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { cleanGoal } from '../src/workAuto.js';

test('v11095 work mode card starts collapsed: summary line + expand toggle, outline only when expanded', () => {
  const client = fs.readFileSync(new URL('../ui/client.js', import.meta.url), 'utf8');
  assert.match(client, /const \[expanded, setExpanded\] = React\.useState\(false\);/);
  assert.match(client, /expanded \? '收起详情 ▴' : '展开详情 ▾'/);
  assert.match(client, /target:?|'目标：' \+ \(\(state\.doc && state\.doc\.goal\) \|\| '—'\)/);
  assert.match(client, /expanded\s*\n\s*\? h\('pre',[\s\S]{0,200}state\.outline \|\| ''\)/);
});

test('v11095 cleanGoal strips system reminders (including a truncated unclosed one) and never returns the reminder body', () => {
  assert.equal(cleanGoal('<system-reminder> The following information describes your current session.</system-reminder> 帮我修复这个问题'), '帮我修复这个问题');
  assert.equal(cleanGoal('<system-reminder> The following information describes your current session. It is blah'), '');
  assert.equal(cleanGoal('The following information describes your current session. It is blah'), '');
  assert.equal(cleanGoal(''), '');
});
