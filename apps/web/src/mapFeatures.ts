import type { Feature } from 'geojson';

export type KeyedFeature = Feature & { id: string };

export function changedFeatures(previous: Map<string, KeyedFeature>, next: Map<string, KeyedFeature>) {
  const remove = [...previous.keys()].filter(id => !next.has(id));
  const add: KeyedFeature[] = [];
  for (const [id, feature] of next) {
    const old = previous.get(id);
    if (JSON.stringify(old) === JSON.stringify(feature)) continue;
    if (old) remove.push(id);
    add.push(feature);
  }
  return { remove, add };
}
