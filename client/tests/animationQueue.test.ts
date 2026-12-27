import test from 'node:test';
import assert from 'node:assert/strict';
import { AnimationQueue, type Scheduler } from '../src/presentation/animationQueue.ts';

interface Pending {
  fn: () => void;
  ms: number;
  cancelled: boolean;
}

function fakeScheduler(): { scheduler: Scheduler; pending: Map<number, Pending> } {
  const pending = new Map<number, Pending>();
  let nextHandle = 1;
  return {
    pending,
    scheduler: {
      schedule(fn, ms) {
        const handle = nextHandle++;
        const entry: Pending = {
          fn: () => { entry.cancelled = true; fn(); },
          ms,
          cancelled: false,
        };
        pending.set(handle, entry);
        return handle;
      },
      cancel(handle) {
        const entry = pending.get(handle);
        if (entry) entry.cancelled = true;
      },
    },
  };
}

function activeCalls(pending: Map<number, Pending>): Array<{ fn: () => void; ms: number }> {
  return [...pending.values()].filter((e) => !e.cancelled).map((e) => ({ fn: e.fn, ms: e.ms }));
}

test('AnimationQueue schedules, coalesces by key, cancels and clears deterministically', () => {
  const { scheduler, pending } = fakeScheduler();
  const queue = new AnimationQueue(scheduler);
  let calls = 0;

  queue.after('counter', 650, () => { calls += 1; });
  queue.after('counter', 650, () => { calls += 10; });
  assert.equal(activeCalls(pending).length, 1);
  assert.equal(activeCalls(pending)[0].ms, 650);
  activeCalls(pending)[0].fn();
  assert.equal(calls, 10);

  queue.after('particle', 850, () => { calls += 100; });
  queue.after('capture', 900, () => { calls += 1000; });
  assert.equal(activeCalls(pending).length, 2);
  queue.cancel('particle');
  assert.equal(activeCalls(pending).length, 1);
  queue.clearAll();
  assert.equal(activeCalls(pending).length, 0);
  assert.equal(calls, 10);
});
