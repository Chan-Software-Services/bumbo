import type { Door } from "../door/port.ts";
import { assertHome, openHome } from "../home/home.ts";
import type { SettingsInput } from "../home/settings.ts";
import { openStore, type Store } from "../store/store.ts";
import { activityLog } from "./activity.ts";
import type { Clock } from "./clock.ts";
import { sweeper } from "./sweep.ts";

const SWEEP_EVERY = 60_000;

const CHECK_CLOCK_EVERY = 5000;
const SAY_WAITING_EVERY = 60_000;
const WAIT_FOR_CLOCK = 10 * 60_000;

export interface BumboOptions {
  homeDir: string;
  door: Door;
  /** Makes the harness that answers in `#chat`. */
  harnessFactory: () => unknown;
  clock: Clock;
  /** Read over the home's settings file. */
  settings?: SettingsInput;
}

/** A running engine. */
export interface Bumbo {
  /** Stops the sweeps, lets the one under way end, and lets go of the home. */
  close(): Promise<void>;
}

/**
 * Starts the engine on a home: the one seam it is built and tested through. It resolves once the
 * door is connected and, when the clock is already confirmed, the first sweep has run.
 */
export async function startBumbo(options: BumboOptions): Promise<Bumbo> {
  // Before the store is opened, which would make a database wherever it is pointed.
  assertHome(options.homeDir);
  const store = openStore(options.homeDir);
  try {
    return await run(store, options);
  } catch (error) {
    store.close();
    throw error;
  }
}

async function run(store: Store, { homeDir, door, clock, settings }: BumboOptions): Promise<Bumbo> {
  // Under the store's lock, as `openHome` asks.
  const home = openHome(homeDir, settings);
  await door.connect(async () => {});
  const log = activityLog(store, door, clock);
  const sweep = sweeper({ store, home, door, clock, log });

  let closed = false;
  let cancel: (() => void) | undefined;
  let working: Promise<void> = Promise.resolve();

  // One step at a time, each setting the timer for the next.
  function step(work: () => Promise<void>): Promise<void> {
    working = work();
    return working;
  }

  function later(ms: number, work: () => Promise<void>): void {
    if (!closed) cancel = clock.after(ms, () => step(work));
  }

  async function sweepOn(): Promise<void> {
    // A sweep that failed says so, and the next one still runs.
    try {
      await sweep();
    } catch (error) {
      console.error(`The sweep failed: ${(error as Error).message}`);
    }
    later(SWEEP_EVERY, sweepOn);
  }

  const started = clock.monotonic();
  let sayAt = 0;

  // NTP may still be about to step the clock, and a trigger fired by the old time stays fired.
  async function awaitClock(): Promise<void> {
    if (await clock.synchronized()) return sweepOn();
    const waited = clock.monotonic() - started;
    if (waited >= WAIT_FOR_CLOCK) {
      await log("clock-unconfirmed", "The clock was not confirmed synchronized at start.");
      return sweepOn();
    }
    if (waited >= sayAt) {
      console.log("Waiting for the clock to be confirmed synchronized.");
      sayAt += SAY_WAITING_EVERY;
    }
    later(CHECK_CLOCK_EVERY, awaitClock);
  }

  await log("start", "Bumbo started.");
  await step(awaitClock);

  return {
    close: async () => {
      if (closed) return;
      closed = true;
      cancel?.();
      await working;
      try {
        await door.close();
      } finally {
        store.close();
      }
    },
  };
}
