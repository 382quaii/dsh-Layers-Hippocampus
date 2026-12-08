/** v1.11.29 — P13.5 graph edges: co-occurrence + temporal adjacency, capped. */

import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGraph, GRAPH_SCHEMA, GRAPH_TEMPORAL_PER_TAG, GRAPH_TEMPORAL_WEIGHT } from '../src/graph.js';

const tag = (name) => ({ tag: name, strength: 1 });

test('v11067 same-event tags are cooccur edges; adjacent-day tags are temporal edges', () => {
  const graph = buildGraph([
    { eventId: 'e1', day: '2026-12-01', salience: 0.7, tags: [tag('topic:a')] },
    { eventId: 'e2', day: '2026-12-02', salience: 0.6, tags: [tag('topic:b')] },
    { eventId: 'e3', day: '2026-12-02', salience: 0.8, tags: [tag('topic:a'), tag('topic:c')] },
  ]);
  assert.equal(graph.schema, GRAPH_SCHEMA);
  const find = (a, b) =>
    graph.edges.find((edge) => (edge.source === a && edge.target === b) || (edge.source === b && edge.target === a));

  const cooccur = find('topic:a', 'topic:c');
  assert.ok(cooccur, 'same-event pair exists');
  assert.equal(cooccur.kind, 'cooccur');
  assert.ok(cooccur.weight >= 0.8);

  const temporal = find('topic:a', 'topic:b');
  assert.ok(temporal, 'adjacent-day pair exists');
  assert.equal(temporal.kind, 'temporal');
  assert.equal(temporal.weight, GRAPH_TEMPORAL_WEIGHT);
});

test('v11067 temporal degree per tag is capped so a busy day cannot swallow the graph', () => {
  const many = Array.from({ length: 8 }, (_, index) => tag(`topic:t${index}`));
  const graph = buildGraph([
    { eventId: 'day1', day: '2026-12-01', salience: 0.5, tags: many },
    { eventId: 'day2', day: '2026-12-02', salience: 0.5, tags: [tag('topic:hub')] },
  ]);
  const hubEdges = graph.edges.filter(
    (edge) => (edge.source === 'topic:hub' || edge.target === 'topic:hub') && edge.kind === 'temporal',
  );
  assert.ok(hubEdges.length > 0);
  assert.ok(hubEdges.length <= GRAPH_TEMPORAL_PER_TAG, `hub temporal degree ${hubEdges.length}`);
});

test('v11067 co-occurrence wins over adjacency for the same pair (no double counting)', () => {
  const graph = buildGraph([
    { eventId: 'e1', day: '2026-12-01', salience: 0.9, tags: [tag('topic:x'), tag('topic:y')] },
  ]);
  const edge = graph.edges.find((entry) => [entry.source, entry.target].sort().join(',') === 'topic:x,topic:y');
  assert.ok(edge);
  assert.equal(edge.kind, 'cooccur');
  assert.equal(edge.weight, 0.9);
  assert.equal(graph.edges.filter((entry) => [entry.source, entry.target].sort().join(',') === 'topic:x,topic:y').length, 1);
});
