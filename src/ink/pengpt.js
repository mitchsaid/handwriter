// PenGPT ink backend: same generate(word, hand, seed) shape as the
// placeholder backend, backed by the model running in a Web Worker.
//
// Generation is one word at a time. Requests are served newest first, so the
// word being typed is inked before older ones, and requests nobody has asked
// for again in a while (a word that was typed past) are dropped. Document
// words (priority 1) go before hand-picker previews (priority 0).

const STALE_MS = 4000;

export function createPenGPT({ url, onStatus = () => {} }) {
  const worker = new Worker(new URL('./pengpt-worker.js', import.meta.url), { type: 'module' });
  const jobs = new Map(); // key -> {msg, resolve, reject, stamp}
  const running = new Map(); // id -> job
  let busy = false, nextId = 1;

  const backend = {
    id: 'pengpt',
    label: 'PenGPT',
    state: 'loading',
    writers: [],
    simd: false,

    generate(word, hand, seed, key, priority = 1) {
      return new Promise((resolve, reject) => {
        jobs.set(key, {
          msg: { type: 'write', word, writer: hand.writer, anchor: hand.anchors?.[0] || '', seed, temperature: hand.temperature ?? 0.25 },
          resolve, reject, stamp: performance.now(), priority,
        });
        pump();
      });
    },

    /** Called when a pending word is asked for again: keeps it fresh. */
    touch(key) {
      const job = jobs.get(key);
      if (job) job.stamp = performance.now();
    },
  };

  function pump() {
    if (busy || backend.state !== 'ready' || !jobs.size) return;
    const now = performance.now();
    let best = null, bestKey = null;
    for (const [key, job] of jobs) {
      if (now - job.stamp > STALE_MS) { jobs.delete(key); job.reject(new Error('stale')); continue; }
      if (!best || job.priority > best.priority || (job.priority === best.priority && job.stamp > best.stamp)) { best = job; bestKey = key; }
    }
    if (!best) return;
    jobs.delete(bestKey);
    const id = nextId++;
    running.set(id, best);
    busy = true;
    worker.postMessage({ ...best.msg, id });
  }

  worker.onmessage = ({ data: m }) => {
    if (m.type === 'progress') onStatus({ state: 'loading', got: m.got, total: m.total });
    else if (m.type === 'ready') {
      Object.assign(backend, { state: 'ready', writers: m.writers, simd: m.simd });
      onStatus({ state: 'ready', simd: m.simd, writers: m.writers.length });
      pump();
    } else if (m.type === 'ink' || m.type === 'error') {
      if (m.id === undefined || !running.has(m.id)) {
        backend.state = 'failed';
        onStatus({ state: 'failed', error: m.error });
        for (const job of jobs.values()) job.reject(new Error(m.error));
        jobs.clear();
        return;
      }
      const job = running.get(m.id);
      running.delete(m.id);
      busy = false;
      m.type === 'ink' ? job.resolve(m.ink) : job.reject(new Error(m.error));
      pump();
    }
  };
  worker.onerror = (e) => {
    backend.state = 'failed';
    onStatus({ state: 'failed', error: e.message || 'worker failed to start' });
  };

  worker.postMessage({ type: 'load', url: String(url) });
  return backend;
}
