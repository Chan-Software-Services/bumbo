import { describe, expect, it } from "vitest";
import { overslept, whileAwake } from "../../src/engine/awake.ts";
import { fakeClock } from "../support/clock.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const clockAt = () => fakeClock("2026-01-02T00:00:00Z");

/** Whether the timers count a sleep: a host's may or may not. */
const TIMERS = [
  ["count a sleep", true],
  ["do not count a sleep", false],
] as const;

describe.each(TIMERS)("a wait, by timers that %s", (_name, timersCount) => {
  it("is overslept once the wall clock ran on more than 30 seconds further", async () => {
    const clock = clockAt();
    const within = overslept(clock, MINUTE);
    const past = overslept(clock, MINUTE - 1);

    clock.sleep(30 * SECOND, { timersCount });
    await clock.advance(MINUTE);

    expect(within()).toBe(false);
    expect(past()).toBe(true);
  });
});

describe("a wait whose wall clock is set", () => {
  it("counts as overslept when it is set forward, and not when it is set back", () => {
    const clock = clockAt();
    const forward = overslept(clock, MINUTE);
    clock.set("2026-01-02T01:00:00Z");
    const back = overslept(clock, MINUTE);
    clock.set("2026-01-02T00:00:00Z");

    expect(back()).toBe(false);
    clock.set("2026-01-02T01:00:00Z");
    expect(forward()).toBe(true);
  });
});

describe.each(TIMERS)(
  "work done while the host is awake, by timers that %s",
  (_name, timersCount) => {
    /** Work first after 10 awake minutes and then after every 30, and how often it ran. */
    function working() {
      const clock = clockAt();
      const work = { runs: 0 };
      const cancel = whileAwake(clock, { first: 10, every: 30 }, async () => {
        work.runs++;
      });
      return { clock, work, cancel };
    }

    it("runs after the first minutes, and then after every so many", async () => {
      const { clock, work } = working();

      await clock.advance(10 * MINUTE - 1);
      expect(work.runs).toBe(0);
      await clock.advance(1);
      expect(work.runs).toBe(1);
      await clock.advance(30 * MINUTE - 1);
      expect(work.runs).toBe(1);
      await clock.advance(1);
      expect(work.runs).toBe(2);
      await clock.advance(30 * MINUTE);
      expect(work.runs).toBe(3);
    });

    it("waits the first minutes again after a sleep a minute before its first run", async () => {
      const { clock, work } = working();
      await clock.advance(9 * MINUTE);

      clock.sleep(HOUR, { timersCount });
      // The minute in which it slept ends, at once or after what its timer has left.
      await clock.advance(timersCount ? 0 : MINUTE);

      await clock.advance(10 * MINUTE - 1);
      expect(work.runs).toBe(0);
      await clock.advance(1);
      expect(work.runs).toBe(1);
    });

    it("waits the first minutes again after a sleep a minute before a later run", async () => {
      const { clock, work } = working();
      await clock.advance(39 * MINUTE);
      expect(work.runs).toBe(1);

      clock.sleep(HOUR, { timersCount });
      await clock.advance(timersCount ? 0 : MINUTE);

      await clock.advance(10 * MINUTE - 1);
      expect(work.runs).toBe(1);
      await clock.advance(1);
      expect(work.runs).toBe(2);
      await clock.advance(30 * MINUTE - 1);
      expect(work.runs).toBe(2);
      await clock.advance(1);
      expect(work.runs).toBe(3);
    });

    it("runs no more once it is cancelled", async () => {
      const { clock, work, cancel } = working();
      await clock.advance(10 * MINUTE);

      cancel();

      await clock.advance(HOUR);
      expect(work.runs).toBe(1);
    });
  },
);

describe("work that takes its time", () => {
  it("is over before the next minute is counted, and is not begun again when cancelled meanwhile", async () => {
    const clock = clockAt();
    let runs = 0;
    let finish = () => {};
    const cancel = whileAwake(clock, { first: 1, every: 1 }, () => {
      runs++;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const minute = clock.advance(MINUTE);
    await clock.advance(HOUR);
    expect(runs).toBe(1);
    finish();
    await minute;

    const next = clock.advance(MINUTE);
    expect(runs).toBe(2);
    cancel();
    finish();
    await next;
    await clock.advance(HOUR);

    expect(runs).toBe(2);
  });
});
