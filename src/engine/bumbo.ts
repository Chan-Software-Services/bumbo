import { conversation } from "../conversation/conversation.ts";
import { COMMANDS } from "../door/commands.ts";
import type { Door } from "../door/port.ts";
import { guardDoor } from "../door/wrap.ts";
import type { HarnessFactory } from "../harness/port.ts";
import { assertHome, type Home, openHome } from "../home/home.ts";
import type { Settings, SettingsInput } from "../home/settings.ts";
import type { ServiceController } from "../host/port.ts";
import { openStore, type Store } from "../store/store.ts";
import { openTodo } from "../todo/todo.ts";
import { toolServer } from "../tools/server.ts";
import type { GitHubApi } from "../updater/github.ts";
import { activityLog } from "./activity.ts";
import { board } from "./board.ts";
import type { Clock } from "./clock.ts";
import { handlers } from "./handlers.ts";
import { jobQueue } from "./jobs.ts";
import { pinger } from "./ping.ts";
import type { SessionPaths } from "./prune.ts";
import { refusals } from "./refusals.ts";
import { type Release, runningRelease } from "./release.ts";
import { isAwaited, type SelfCheck, selfChecker } from "./selfcheck.ts";
import { sweeper } from "./sweep.ts";
import { type UpdateHost, updates, waitOutUpdate } from "./updates.ts";
import { walker } from "./walk.ts";

const SWEEP_EVERY = 60_000;

const CHECK_CLOCK_EVERY = 5000;
const SAY_WAITING_EVERY = 60_000;
const WAIT_FOR_CLOCK = 10 * 60_000;

export interface BumboOptions {
  homeDir: string;
  /** Throws when an id among the settings is none of the door's: asked before any are saved. */
  checkIds: (settings: Settings) => void;
  /** Makes the door, which may keep what it finds in the home's settings. */
  door: (home: Home) => Door;
  /** Makes the harness the settings name, which answers Daniel. */
  harnessFactory: HarnessFactory;
  /** Where the harnesses keep their sessions, which the daily prune deletes from. */
  sessions: SessionPaths;
  /** Where the self-check's file and its canary are written, and an update's file is read: outside the home. */
  state: string;
  /** The link that names the current release, which an update moves. */
  current: string;
  /** The release the engine says it is, when not the one its code runs from. */
  release?: Release;
  /** Starts an update's supervisor unit. */
  service: ServiceController;
  /** Where the repository the settings name publishes its releases. */
  github: (repo: string) => GitHubApi;
  /** What keeps an update from being made on this host. */
  host: UpdateHost;
  clock: Clock;
  /** Read over the home's settings file. */
  settings?: SettingsInput;
}

/** A running engine. */
export interface Bumbo {
  /** The start's self-check, over: nothing when Bumbo stopped before its turn came. */
  checked: Promise<SelfCheck | undefined>;
  /**
   * Settles when this Bumbo is to be started afresh: it waited out an update that had the service
   * down, which has now left those steps. One that runs on a home never settles it.
   */
  restart: Promise<void>;
  /** Stops the sweeps, lets what is under way end, and lets go of the home. */
  close(): Promise<void>;
}

/**
 * Starts the engine on a home: the seam it is built and mostly tested through. Unless it waits out
 * an update that has the service down, it resolves once the door is connected and, when the clock is
 * already confirmed, the first sweep has run. The self-check of such a start is by then asked for and
 * not waited on: a model's turn does not hold the sweeps, and a stop waits only for a turn that
 * already runs.
 */
export async function startBumbo(options: BumboOptions): Promise<Bumbo> {
  // First of all: an update that has the service down must find no engine on the database.
  const wait = waitOutUpdate(options);
  if (wait) {
    return {
      checked: Promise.resolve(undefined),
      restart: wait.over,
      close: async () => wait.close(),
    };
  }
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
  const home = openHome(homeDir, settings, options.checkIds);
  // As soon as the home is open, since it refuses an id among the settings that is none of the door's.
  const door = guardDoor(options.door(home), { danielUserId: home.settings.danielUserId ?? "" });
  // Under the lock too: of two Bumbos started on one home, only the one that runs removes any.
  await options.harnessFactory.removeTurnDirectories?.();
  const { log, report } = activityLog(store, door, clock);
  // A day that a wrong clock ended would never come back, so no change ends one before the sweeps run.
  let trusted = false;
  const todo = openTodo(
    home,
    () => clock.now(),
    () => trusted,
  );
  const shown = board({ store, home, door, clock, log, todo });
  const release = options.release ?? runningRelease();
  // An update waits only so long for its new release's self-check, so then no job starts before the
  // check is in the queue, ahead of every message.
  const awaited = isAwaited(options.state, release.tag);
  let held = awaited;
  const jobs = jobQueue(store, clock, () => (held ? 0 : home.settings.maxModelSessions));
  const refused = refusals(log, clock);
  const tools = await toolServer(refused.toolCall);
  const pings = pinger({ store, home, door, clock });
  const talk = conversation({
    store,
    home,
    door,
    clock,
    log,
    todo,
    board: shown,
    jobs,
    pings,
    tools,
    harnessFactory: options.harnessFactory,
  });
  const selfCheck = selfChecker({
    store,
    home,
    jobs,
    tools,
    harnessFactory: options.harnessFactory,
    log,
    todo,
    board: shown,
    pings,
    clock,
    state: options.state,
    release,
  });
  const walk = walker({
    store,
    home,
    jobs,
    tools,
    harnessFactory: options.harnessFactory,
    log,
    todo,
    board: shown,
  });
  const releases = updates({
    store,
    home,
    door,
    clock,
    log,
    report,
    pings,
    board: shown,
    state: options.state,
    current: options.current,
    release,
    service: options.service,
    github: options.github,
    host: options.host,
  });
  const handle = handlers({
    store,
    home,
    log,
    refusedStranger: refused.stranger,
    todo,
    traits: door.traits,
    board: shown,
    talk,
    selfCheck,
    walk,
    releasePress: releases.press,
  });
  // The events being answered, each of which may still have the store to write.
  const answering = new Set<Promise<unknown>>();
  function track<T>(work: Promise<T>): Promise<T> {
    const tracked: Promise<T> = work.finally(() => answering.delete(tracked));
    answering.add(tracked);
    return tracked;
  }
  try {
    await door.connect((event) => track(handle(event)));
  } catch (error) {
    // A tool server left listening would keep a process that has no door from ending.
    await tools.close();
    await refused.close();
    throw error;
  }
  // What was left and what was missed come before any message that now arrives, but for what the
  // door cannot give at first.
  track(talk.resume());
  // The commands of the last start stay registered, so a failure here must not stop this one.
  try {
    await door.registerCommands(COMMANDS);
  } catch (error) {
    console.error(`Could not register the commands: ${(error as Error).message}`);
  }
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
    catchUp: async () => void track((await talk.flush()).done),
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

  // The host may still be about to step the clock, and a trigger fired by the old time stays fired.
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

  let checked: Promise<SelfCheck | undefined>;
  try {
    const { harness, model } = home.settings;
    await log(
      "start",
      `Bumbo ${release.tag} (${release.commit}) started · harness ${harness} · model ${model[harness]}`,
    );
    // Before the self-check and the sweeps, neither of which it waits for: an update that ended
    // while no engine ran is told first.
    await releases.begin();
    // At once, and not waited on: the wait for the clock holds only the sweeps.
    held = false;
    checked = track(
      selfCheck(awaited).catch((error: Error) => {
        console.error(`The self-check failed: ${error.message}`);
        return undefined;
      }),
    );
    await step(awaitClock);
  } catch (error) {
    // The caller gets no Bumbo to close, so the door is let go here, as `close` would.
    jobs.stop();
    talk.stop();
    await Promise.allSettled(answering);
    await releases.close();
    await tools.close();
    await refused.close();
    await door.close().catch((failure: Error) => {
      console.error(`Could not close the door: ${failure.message}`);
    });
    throw error;
  }

  return {
    checked,
    restart: new Promise(() => {}),
    close: async () => {
      if (closed) return;
      closed = true;
      cancel?.();
      // What waits for a model is left for the next start; what a model is working on is waited for.
      jobs.stop();
      talk.stop();
      await working;
      await Promise.all(answering);
      await releases.close();
      await tools.close();
      await refused.close();
      try {
        await door.close();
      } finally {
        store.close();
      }
    },
  };
}
