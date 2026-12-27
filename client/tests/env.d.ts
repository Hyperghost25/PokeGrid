/** Minimal Node test-runner typings so tests typecheck without @types/node. */
declare module 'node:test' {
  export function test(name: string, fn: () => void | Promise<void>): void;
  export default test;
  export function describe(name: string, fn: () => void): void;
  export function it(name: string, fn: () => void | Promise<void>): void;
  export function beforeEach(fn: () => void | Promise<void>): void;
}

declare module 'node:assert/strict' {
  const assert: {
    equal(actual: unknown, expected: unknown, message?: string): void;
    notEqual(actual: unknown, expected: unknown, message?: string): void;
    deepEqual(actual: unknown, expected: unknown, message?: string): void;
    ok(value: unknown, message?: string): asserts value;
    match(value: string, regexp: RegExp, message?: string): void;
    doesNotMatch(value: string, regexp: RegExp, message?: string): void;
    throws(fn: () => unknown, expected?: unknown): void;
  };
  export default assert;
}

declare module 'node:fs' {
  export function readFileSync(path: string | URL, encoding: string): string;
  export function readFileSync(path: string | URL): Uint8Array<ArrayBuffer>;
}
