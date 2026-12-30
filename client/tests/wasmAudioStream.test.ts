import test from 'node:test';
import assert from 'node:assert/strict';

import { WasmAudioStream } from '../src/audio/wasmAudioStream.ts';

function makeFakeAudioContext(initialState: 'suspended' | 'running') {
  const startedAt: number[] = [];
  let currentTime = 0;
  let state = initialState;

  const ctx = {
    sampleRate: 48000,
    destination: {},
    get currentTime() {
      return currentTime;
    },
    set currentTime(v: number) {
      currentTime = v;
    },
    get state() {
      return state;
    },
    set state(v: 'suspended' | 'running') {
      state = v;
    },
    createGain() {
      return {
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      };
    },
    createBuffer(_ch: number, len: number) {
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      return {
        getChannelData(idx: number) {
          return idx === 0 ? l : r;
        },
      };
    },
    createBufferSource() {
      return {
        buffer: null,
        onended: null as null | (() => void),
        connect() {},
        disconnect() {},
        start(when: number) {
          startedAt.push(when);
        },
        stop() {},
      };
    },
  };

  return { ctx, startedAt };
}

test('WasmAudioStream skips rendering while suspended and caps lookahead to <= 0.25s', () => {
  const origWindow = (globalThis as Record<string, unknown>).window;
  let tickFn: (() => void) | null = null;
  let cleared = false;

  (globalThis as Record<string, unknown>).window = {
    setInterval(fn: () => void) {
      tickFn = fn;
      return 42;
    },
    clearInterval() {
      cleared = true;
    },
  };

  try {
    const { ctx, startedAt } = makeFakeAudioContext('suspended');
    let renderCalls = 0;
    const fakeWasm = {
      renderAudio(_sr: number, numFrames: number) {
        renderCalls += 1;
        return new Float32Array(numFrames * 2);
      },
    };
    const fakeSound = {
      muted: false,
      getContext() {
        return ctx;
      },
    };

    const stream = new WasmAudioStream(fakeWasm as never, fakeSound as never);
    stream.start();

    // While suspended, nothing is rendered or scheduled.
    assert.equal(renderCalls, 0);
    assert.equal(startedAt.length, 0);

    // Once running, even if the timer fires 20 times without currentTime advancing,
    // lookahead stays bounded within 0.25s (instead of racing ahead at 2x speed).
    ctx.state = 'running';
    const runTick = tickFn as (() => void) | null;
    for (let i = 0; i < 20; i++) {
      runTick?.();
    }
    const maxScheduled = Math.max(...startedAt);
    assert.ok(maxScheduled <= 0.26, `expected maxScheduled <= 0.26, got ${maxScheduled}`);
    assert.ok(renderCalls <= 7, `expected bounded renderCalls, got ${renderCalls}`);

    stream.stop();
    assert.equal(cleared, true);
  } finally {
    (globalThis as Record<string, unknown>).window = origWindow;
  }
});
