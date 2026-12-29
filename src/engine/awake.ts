// What a sleep of the host is, which nothing else decides. It is told by the wall clock, since a
// host's timers may or may not count the time it slept.
import { MINUTE } from "../updater/start.ts";
import type { Clock } from "./clock.ts";

/** How much further than a wait the wall clock runs on before the host counts as having slept. */
const SLEPT_FROM_MS = 30_000;

/**
 * Called as a wait of `ms` begins. What it returns is called as the wait is over, and says whether
 * the host slept meanwhile. A wall clock that was set forward counts as a sleep, and one that was
 * set back does not.
 */
export function overslept(clock: Clock, ms: number): () => boolean {
  const began = clock.now().getTime();
  return () => clock.now().getTime() - began - ms > SLEPT_FROM_MS;
}

/**
 * Runs `work` once the host was awake for `first` minutes in a row, and then after every `every`
 * such minutes. A minute in which it slept sets the count back to `first`. No minute is counted
 * while `work` runs, which handles its own failures. Returns what cancels it.
 */
export function whileAwake(
  clock: Clock,
  { first, every }: { first: number; every: number },
  work: () => Promise<void>,
): () => void {
  let left = first;
  let cancelled = false;
  let cancelMinute = () => {};
  const countMinute = () => {
    const slept = overslept(clock, MINUTE);
    cancelMinute = clock.after(MINUTE, async () => {
      if (slept()) {
        left = first;
      } else {
        left--;
        if (left <= 0) {
          await work();
          left = every;
        }
      }
      if (!cancelled) countMinute();
    });
  };
  countMinute();
  return () => {
    cancelled = true;
    cancelMinute();
  };
}
