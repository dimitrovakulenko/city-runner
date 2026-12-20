import assert from 'node:assert/strict';
import test from 'node:test';
import { changedFeatures, type KeyedFeature } from '../src/mapFeatures';

const point = (id: string, longitude: number): KeyedFeature => ({
  type: 'Feature', id, properties: {}, geometry: { type: 'Point', coordinates: [longitude, 51] },
});

test('viewport changes preserve unchanged features and replace only changed or newly visible geometry', () => {
  const previous = new Map([['same', point('same', 3.7)], ['moved', point('moved', 3.71)], ['exited', point('exited', 3.72)]]);
  const next = new Map([['same', point('same', 3.7)], ['moved', point('moved', 3.73)], ['entered', point('entered', 3.74)]]);
  const diff = changedFeatures(previous, next);
  assert.deepEqual(diff.remove, ['exited', 'moved']);
  assert.deepEqual(diff.add.map(feature => feature.id), ['moved', 'entered']);
  assert.deepEqual(changedFeatures(next, next), { remove: [], add: [] });
});
