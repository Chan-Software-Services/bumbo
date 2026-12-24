import { conversation } from "../conversation/conversation.ts";
import { COMMANDS } from "../door/commands.ts";
import type { Door } from "../door/port.ts";
import { guardDoor } from "../door/wrap.ts";
import type { HarnessFactory } from "../harness/port.ts";
import { removeTurnDirectories } from "../harness/process.ts";
import { assertHome, openHome } from "../home/home.ts";
import type { SettingsInput } from "../home/settings.ts";
import { openStore, type Store } from "../store/store.ts";
import { openTodo } from "../todo/todo.ts";
import { toolServer } from "../tools/server.ts";
import { activityLog } from "./activity.ts";
import { board } from "./board.ts";
import type { Clock } from "./clock.ts";
import { handlers } from "./handlers.ts";
import { jobQueue } from "./jobs.ts";
import { pinger } from "./ping.ts";
import type { SessionPaths } from "./prune.ts";
import { selfChecker } from "./selfcheck.ts";
import { sweeper } from "./sweep.ts";

const SWEEP_EVERY = 60_000;

const CHECK_CLOCK_EVERY = 5000;
const SAY_WAITING_EVERY = 60_000;
const WAIT_FOR_CLOCK = 10 * 60_000;

export interface BumboOptions {
  homeDir: string;
  door: Door;
  /** Makes the harness the settings name, which answers Daniel. */
  harnessFactory: HarnessFactory;
  /** Where the harnesses keep their sessions, which the daily prune deletes from. */
  sessions: SessionPaths;
  /**
   * Where the harnesses make their turn directories, and nothing else is kept. A start empties it:
   * what is there, an earlier one left when it was killed.
   */
  turns: string;
  clock: Clock;
  /** Read over the home's settings file. */
  settings?: SettingsInput;
}

/** A running engine. */
export interface Bumbo {
  /** Stops the sweeps, lets what is under way end, and lets go of the home. */
  close(): Promise<void>;
}

/**
 * Starts the engine on a home: the seam it is built and mostly tested through. It resolves once the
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

async function run(store: Store, options: BumboOptions): Promise<Bumbo> {
  const { homeDir, clock, settings } = options;
  const launched = clock.monotonic();
  // By the monotonic clock, so that a wall clock put right since the start moves this time with it.
  const startedAt = () => new Date(clock.now().getTime() - (clock.monotonic() - launched));
  // Under the store's lock, as `openHome` asks.
  const home = openHome(homeDir, settings);
  // Under the lock too: of two Bumbos started on one home, only the one that runs removes any.
  await removeTurnDirectories(options.turns);
  const door = guardDoor(options.door, { danielUserId: home.settings.danielUserId ?? "" });
  const log = activityLog(store, door, clock);
  // A day that a wrong clock ended would never come back, so no change ends one before the sweeps run.
  let trusted = false;
  const todo = openTodo(
    home,
    () => clock.now(),
    () => trusted,
  );
  const shown = board({ store, home, door, clock, todo });
  const jobs = jobQueue(store, clock, () => home.settings.maxModelSessions);
  const tools = await toolServer(() =>
    log("tool-refused", "Refused a tool call with no valid token."),
  );
  const talk = conversation({
    store,
    home,
    door,
    clock,
    log,
    todo,
    board: shown,
    jobs,
    tools,
    harnessFactory: options.harnessFactory,
  });
  const selfCheck = selfChecker({
    home,
    jobs,
    tools,
    harnessFactory: options.harnessFactory,
    log,
  });
  const handle = handlers({
    store,
    home,
    log,
    todo,
    board: shown,
    talk: talk.message,
    selfCheck,
  });
  // The events being answered, each of which may still have the store to write.
  const answering = new Set<Promise<unknown>>();
  function track<T>(work: Promise<T>): Promise<T> {
    const tracked: Promise<T> = work.finally(() => answering.delete(tracked));
    answering.add(tracked);
    return tracked;
  }
  await door.connect((event) => track(handle(event)));
  // At once, so that what was left is picked up or queued before any message that now arrives.
  track(talk.resume());
  // The commands of the last start stay registered, so a failure here must not stop this one.
  try {
    await door.registerCommands(COMMANDS);
  } catch (error) {
    console.error(`Could not register the commands: ${(error as Error).message}`);
  }
  const pings = pinger({ store, home, door, clock });
  const sweep = sweeper({
    store,
    home,
    door,
    clock,
    startedAt,
    log,
    todo,
    board: shown,
    pings,
    sessions: options.sessions,
  });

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
    trusted = true;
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

  try {
    await log("start", "Bumbo started.");
    await step(awaitClock);
  } catch (error) {
    // The caller gets no Bumbo to close, so the door is let go here, as `close` would.
    jobs.stop();
    await Promise.allSettled(answering);
    await tools.close();
    await door.close().catch((failure: Error) => {
      console.error(`Could not close the door: ${failure.message}`);
    });
    throw error;
  }

  return {
    close: async () => {
      if (closed) return;
      closed = true;
      cancel?.();
      // What waits for a model is left for the next start; what a model is working on is waited for.
      jobs.stop();
      await working;
      await Promise.all(answering);
      await tools.close();
      try {
        await door.close();
      } finally {
        store.close();
      }
    },
  };
}
