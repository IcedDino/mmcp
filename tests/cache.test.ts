import { it, expect, vi } from 'vitest';
import { Cache } from '../src/cache/cache.js';
it('expires cached values without serving stale data', () => {
  vi.useFakeTimers();
  try {
    const cache = new Cache(100);
    cache.set('a', { value: 1 });
    expect(cache.get('a')).toBeDefined();
    vi.advanceTimersByTime(101);
    expect(cache.get('a')).toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
});
it('bounds entry count and total serialized bytes', () => {
  const cache = new Cache(1000, 2, 12);
  cache.set('a', 'aa');
  cache.set('b', 'bb');
  cache.set('c', 'cc');
  expect(cache.get('a')).toBeUndefined();
  expect(cache.get('b')).toBeDefined();
  cache.set('big', '0123456789012345');
  expect(cache.get('big')).toBeUndefined();
  cache.set('d', '123456');
  expect(cache.get('b')).toBeUndefined();
  expect(cache.get('d')).toBeDefined();
  cache.clear();
  expect(cache.get('d')).toBeUndefined();
});
