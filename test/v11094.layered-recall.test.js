/** v1.17.13 (O-2) — layered recall routing (orchestrator recallView). */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { recallViewIntoRuntime } from '../src/layeredRecall.js';

test('v11094 layered recall asks recallView with sessionId + query and maps the layer report', async () => {
  const calls = [];
  const orchestrator = {
    recallView: async (request) => {
      calls.push(request);
      return {
        ok: true,
        hits: [{ eventId: 'ev_1', content: 'x', tags: ['t'], score: 0.9, layer: 'project' }],
        total: 1,
        byLayer: { project: 1 },
        layers: [
          { layer: 'session', dataDir: '/x', hits: 0, scanned: 2, error: null },
          { layer: 'project', dataDir: '/y', hits: 1, scanned: 5, error: null },
          { layer: 'public', dataDir: '/z', hits: 0, scanned: 0, error: 'disk boom' },
        ],
      };
    },
  };
  const out = await recallViewIntoRuntime({ orchestrator, sessionId: 'sid-1', query: { text: 'alpha', tags: ['t'], topK: 4 } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionId, 'sid-1');
  assert.deepEqual(calls[0].query, { text: 'alpha', tags: ['t'], topK: 4 });
  assert.equal(calls[0].topK, 4);
  assert.equal(out.hits.length, 1);
  assert.equal(out.hits[0].layer, 'project');
  assert.deepEqual(out.byLayer, { project: 1 });
  assert.deepEqual(out.layersUsed, ['session', 'project', 'public']);
  // per-layer dataDir stays out of the prompt payload; errors are kept visible.
  assert.equal(out.layers[0].dataDir, undefined);
  assert.deepEqual(out.layerErrors, [{ layer: 'public', hits: 0, scanned: 0, error: 'disk boom' }]);
});

test('v11094 layered recall returns null on zero hits / thrown / missing orchestrator so classic recall stays authoritative', async () => {
  const zero = { recallView: async () => ({ ok: true, hits: [], total: 0, byLayer: {}, layers: [] }) };
  assert.equal(await recallViewIntoRuntime({ orchestrator: zero, sessionId: 's', query: { text: 'x' } }), null);
  const boom = { recallView: async () => { throw new Error('ORCH_E_NOT_READY'); } };
  assert.equal(await recallViewIntoRuntime({ orchestrator: boom, sessionId: 's', query: { text: 'x' } }), null);
  const notOk = { recallView: async () => ({ ok: false }) };
  assert.equal(await recallViewIntoRuntime({ orchestrator: notOk, sessionId: 's', query: { text: 'x' } }), null);
  assert.equal(await recallViewIntoRuntime({ orchestrator: null, sessionId: 's', query: { text: 'x' } }), null);
  assert.equal(await recallViewIntoRuntime({}), null);
});

test('v11094 hippocampus service exposes pureApi (the store API orchestrator LayeredView needs) and runtime wires recallView', () => {
  const plugin = fs.readFileSync(new URL('../plugin.js', import.meta.url), 'utf8');
  assert.match(plugin, /import \* as pureApi from '\.\/src\/db\/pureApi\.js';/);
  // O-3: the store API also carries the mailbox functions DropboxPipeline requires.
  assert.match(plugin, /import \* as dropboxApi from '\.\/src\/db\/dropbox\.js';/);
  assert.match(plugin, /const storeApi = \{ \.\.\.pureApi, \.\.\.dropboxApi \};/);
  assert.match(plugin, /const hippocampusService = \{\s*\n\s*apiVersion: 1,\s*\n\s*pureApi: storeApi,/);
  assert.match(plugin, /recallViewIntoRuntime\(\{/);
  assert.match(plugin, /if \(!wantsSingle && runtime\.layersAvailable\(\)\)/);
  // fallback: classic recall still follows the layered attempt in the same ready block.
  assert.ok(plugin.indexOf('await recallViewIntoRuntime({') < plugin.indexOf('const result = await memory.recall(query);'));
});
