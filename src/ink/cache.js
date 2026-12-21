// Per-word ink cache keyed by (word, hand, seed).
//
// Words are generated independently and conditioned only on the hand's fixed
// anchor words, so a cached entry never goes stale when neighbours change.

export const inkKey = (word, handId, seed) => `${handId}\u0001${seed}\u0001${word}`;

export class InkCache {
  constructor(backend, { limit = 4000, onReady = () => {} } = {}) {
    this.backend = backend;
    this.limit = limit;
    this.onReady = onReady;
    this.map = new Map(); // key -> ink
    this.pending = new Map(); // key -> promise
  }

  /** Returns cached ink synchronously, or null and starts generating it. */
  get(word, hand, seed, { priority = 1 } = {}) {
    const key = inkKey(word, hand.id, seed);
    const hit = this.map.get(key);
    if (hit) {
      // refresh LRU position
      this.map.delete(key);
      this.map.set(key, hit);
      return hit;
    }
    if (this.pending.has(key)) {
      this.backend.touch?.(key);
    } else {
      const p = this.backend.generate(word, hand, seed, key, priority).then(
        (ink) => {
          this.pending.delete(key);
          ink.key = key;
          this.map.set(key, ink);
          while (this.map.size > this.limit) this.map.delete(this.map.keys().next().value);
          this.onReady(key);
          return ink;
        },
        () => { this.pending.delete(key); return null; }, // dropped or failed: asked again later
      );
      this.pending.set(key, p);
    }
    return null;
  }

  /** Await all in-flight generations (used by export and tests). */
  async settle() {
    while (this.pending.size) await Promise.all([...this.pending.values()]);
  }
}
