import type { Clock } from "../../src/engine/clock.ts";

/** A clock that only a test moves. */
export interface FakeClock extends Clock {
  /** Puts the wall clock at `time`, as an NTP step does: no time passes, so no timer runs. */
  set(time: string): void;
  /** Lets `ms` pass, running each timer as it falls due and awaiting it. */
  advance(ms: number): Promise<void>;
  /** Lets time pass until the wall clock is at `time`. */
  advanceTo(time: string): Promise<void>;
  /**
   * Has the host sleep for `ms`: the wall clock runs on, and no timer runs. With `timersCount`, as
   * by default, `monotonic` and what the timers have waited run on too, and a timer due by then
   * runs at the next `advance`.
   */
  sleep(ms: number, how?: { timersCount?: boolean }): void;
}

export function fakeClock(time: string, synchronized = async () => true): FakeClock {
  let wall = Date.parse(time);
  let elapsed = 0;
  const timers = new Set<{ due: number; run: () => Promise<void> }>();

  /** Moves time on to `until`, and not back when a sleep has gone past it. */
  function pass(until: number): void {
    const to = Math.max(until, elapsed);
    wall += to - elapsed;
    elapsed = to;
  }

  async function advance(ms: number): Promise<void> {
    const end = elapsed + ms;
    for (;;) {
      const [next] = [...timers].sort((a, b) => a.due - b.due);
      if (!next || next.due > end) break;
      timers.delete(next);
      pass(next.due);
      await next.run();
    }
    pass(end);
  }

  return {
    now: () => new Date(wall),
    monotonic: () => elapsed,
    after: (ms, run) => {
      const timer = { due: elapsed + ms, run };
      timers.add(timer);
      return () => {
        timers.delete(timer);
      };
    },
    synchronized,
    set: (next) => {
      wall = Date.parse(next);
    },
    advance,
    advanceTo: (next) => advance(Date.parse(next) - wall),
    sleep: (ms, { timersCount = true } = {}) => {
      wall += ms;
      if (timersCount) elapsed += ms;
    },
  };
}
