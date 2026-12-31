import type { ActorContext } from './context';

/** Deterministic context for tests. */
export function testContext(): ActorContext {
  let n = 0;
  let t = Date.UTC(2026, 0, 1);
  return {
    userId: 'test-user',
    now: () => new Date((t += 1000)).toISOString(),
    today: () => '2026-01-15',
    uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  };
}
