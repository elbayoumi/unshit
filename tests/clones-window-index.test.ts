import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WindowIndex } from '../src/detectors/clones-windows.js';

const stream = (text: string): Array<{ norm: string }> => text.split(' ').map((norm) => ({ norm }));

/** The straightforward grouping the index must match: one string key per window. */
function naiveGroups(streams: string[], size: number): string[][] {
  const buckets = new Map<string, string[]>();
  streams.forEach((text, file) => {
    const words = text.split(' ');
    for (let i = 0; i + size <= words.length; i += 1) {
      const key = words.slice(i, i + size).join(' ');
      const list = buckets.get(key) ?? [];
      list.push(`${file}:${i}`);
      buckets.set(key, list);
    }
  });
  return [...buckets.values()];
}

function indexGroups(streams: string[], size: number, hashBase?: number): string[][] {
  const index = new WindowIndex<string>(size, hashBase);
  streams.forEach((text, file) => index.addStream(stream(text), (i) => `${file}:${i}`));
  return [...index.groups()];
}

function randomStreams(): string[] {
  let seed = 7;
  const next = (max: number): number => (seed = (seed * 48271) % 2147483647) % max;
  return Array.from({ length: 6 }, () => Array.from({ length: 200 }, () => `t${next(4)}`).join(' '));
}

test('window index groups the same windows in the same order as string keys', () => {
  const streams = randomStreams();
  for (const size of [1, 2, 5, 12]) {
    assert.deepEqual(indexGroups(streams, size), naiveGroups(streams, size), `window size ${size}`);
  }
});

test('window index keeps different windows apart when their hashes collide', () => {
  // With base 0 the hash is only the last token, so unrelated windows collide.
  const streams = randomStreams();
  assert.deepEqual(indexGroups(streams, 5, 0), naiveGroups(streams, 5));
});

test('window index skips rejected windows and short streams', () => {
  const index = new WindowIndex<number>(3);
  index.addStream(stream('a b'), () => 99);
  index.addStream(stream('a b c a b c'), (i) => (i === 1 ? undefined : i));
  assert.deepEqual([...index.groups()], [[0, 3], [2]]);
});
