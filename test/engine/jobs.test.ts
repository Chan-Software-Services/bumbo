import { expect, test } from "vitest";
import { jobQueue } from "../../src/engine/jobs.ts";
import { openStore } from "../../src/store/store.ts";
import { fakeClock } from "../support/clock.ts";
import { emptyDir } from "../support/home.ts";

/** A queue on a fresh store, and jobs that run until the test ends them. */
function queueOf(atOnce: number) {
  const store = openStore(emptyDir());
  const jobs = jobQueue(store, fakeClock("2026-12-23T01:00:00Z"), () => atOnce);
  const started: string[] = [];
  const gates = new Map<string, () => void>();
  const ends: Promise<void>[] = [];

  function add(name: string, priority: number, key = name): void {
    const gate = Promise.withResolvers<void>();
    gates.set(name, gate.resolve);
    const job = { kind: "test", priority, key, payload: {} };
    ends.push(
      jobs.add(job, () => {
        started.push(name);
        return gate.promise;
      }),
    );
  }

  /** Ends a job that runs, and waits for the next to start. */
  async function end(name: string): Promise<void> {
    gates.get(name)?.();
    await new Promise((resolve) => setImmediate(resolve));
  }

  async function close(): Promise<void> {
    await Promise.all(ends);
    store.close();
  }

  return { add, end, close, started };
}

test("waiting jobs run by priority, then in the order they came", async () => {
  const { add, end, close, started } = queueOf(1);

  add("running", 5);
  add("late", 9);
  add("first", 1);
  add("second", 1);
  for (const name of ["running", "first", "second", "late"]) await end(name);

  expect(started).toEqual(["running", "first", "second", "late"]);
  await close();
});

test("no more than the cap run at once, and never two of one key", async () => {
  const { add, end, close, started } = queueOf(2);

  add("a1", 0, "a");
  add("a2", 0, "a");
  add("b", 0);
  add("c", 0);
  expect(started).toEqual(["a1", "b"]);
  await end("b");
  expect(started).toEqual(["a1", "b", "c"]);
  await end("a1");
  expect(started).toEqual(["a1", "b", "c", "a2"]);
  await end("c");
  await end("a2");

  await close();
});

test("a job the engine stopped in the middle of is left with the payload it last kept", async () => {
  const dir = emptyDir();
  const clock = fakeClock("2026-12-23T01:00:00Z");
  const store = openStore(dir);
  const jobs = jobQueue(store, clock, () => 1);
  const job = { kind: "test", priority: 0, payload: { step: 0 } };
  void jobs.add({ ...job, key: "begun" }, (keep) => {
    keep({ step: 1 });
    // Never ends: the engine stops first.
    return new Promise(() => {});
  });
  void jobs.add({ ...job, key: "waiting" }, () => Promise.resolve());
  store.close();

  const again = openStore(dir);
  const left = jobQueue(again, clock, () => 1).takeLeft("test");
  again.close();

  expect(left).toEqual([
    { payload: { step: 1 }, begun: true },
    { payload: { step: 0 }, begun: false },
  ]);
});
