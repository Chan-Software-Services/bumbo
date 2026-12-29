// The `bumbo` command, which `bin/bumbo` runs: the service, and what is done to it by hand.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DOOR } from "../door/doors.ts";
import type { Door, DoorAccess, DoorOptions } from "../door/port.ts";
import { type Bumbo, startBumbo } from "../engine/bumbo.ts";
import { type Clock, systemClock } from "../engine/clock.ts";
import { compareTags, releaseRoot } from "../engine/release.ts";
import { claudeCodeHarness } from "../harness/claude-code/claude-code.ts";
import { opencodeHarness } from "../harness/opencode/opencode.ts";
import type { HarnessFactory } from "../harness/port.ts";
import { assertHome, type Home, openHome } from "../home/home.ts";
import type { Settings } from "../home/settings.ts";
import type { HostSystem, ProcessGroups, ServiceController } from "../host/port.ts";
import { programs } from "../host/programs.ts";
import { thisHost } from "../host/this-host.ts";
import { openStore, type Store, StoreHeld } from "../store/store.ts";
import { openTodo } from "../todo/todo.ts";
import { beginUpdate } from "../updater/begin.ts";
import { followUpdate } from "../updater/follow.ts";
import { gitHubApi } from "../updater/github.ts";
import { hostFault, needsInstall } from "../updater/host-files.ts";
import { limited, linked, MANAGER_ANSWERS_IN, said } from "../updater/start.ts";
import { supervise } from "../updater/supervisor.ts";
import { releaseRepo, systemHost } from "../updater/system.ts";
import { readUpdate, type Update } from "../updater/update.ts";
import { doctor } from "./doctor.ts";
import { type Paths, pathsOf } from "./paths.ts";
import { stampConsole } from "./stamp.ts";

/** What a command is run in: the host's, unless a test gives its own. */
export interface Surroundings {
  /** The `bumbo` user's home directory, which everything Bumbo keeps on the host is under. */
  root: string;
  out(line: string): void;
  err(line: string): void;
  /** Makes the door `run` connects. */
  door(options: DoorOptions): Door;
  /** Makes the harness the settings name, when it is not the release's pinned one. */
  harnessFactory?: HarnessFactory;
  clock: Clock;
  /** Resolves when `run` is to stop. */
  stop(): Promise<void>;
  /** The address of the door's server, for a test's stand-in. */
  address?: string;
  /** The address of GitHub's API, for a test's stand-in. */
  github?: string;
  /** The kind of system the command runs on, for a test's stand-in. */
  host?: HostSystem;
  /** The service controller the commands work through, for a test's stand-in. */
  service?: ServiceController;
  /** How long `update` waits on the update lock, which a test shortens. */
  lockWaitMs?: number;
}

const USAGE = `Usage:
  bumbo run                                  runs Bumbo, as its service does
  bumbo service <start|stop|restart|status>  starts, stops or restarts Bumbo, or says whether it runs
  bumbo todo import <file>                   fills an empty list from the one kept by hand
  bumbo invite-url                           prints the link that invites the bot to a server
  bumbo doctor                               checks that the host is as the install leaves it
  bumbo update <tag>                         updates Bumbo to the release <tag>, saying the steps it sees
  bumbo supervise [<tag>]                    makes the update that is under way, to <tag> if given, as its unit does`;

/** A line of `KEY=value`, whose value may be in quotes. */
const ASSIGNMENT = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/;

/** Each assignment of the secrets file, in its order; undefined when there is no file. */
function assignments(file: string): [name: string, value: string][] | undefined {
  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
  return content.split("\n").flatMap((line): [string, string][] => {
    const [, name, written = ""] = ASSIGNMENT.exec(line) ?? [];
    const value = /^(["'])(.*)\1$/.exec(written)?.[2] ?? written;
    return name ? [[name, value]] : [];
  });
}

/** The value of `key` in the secrets file, where an empty one is none. */
function secret(file: string, key: string): string {
  const assigned = assignments(file);
  if (!assigned) throw new Error(`${file}: ${key}: the file is missing`);
  const [, value] = assigned.find(([name, value]) => name === key && value) ?? [];
  if (value === undefined) throw new Error(`${file}: ${key}: it is not set`);
  return value;
}

/**
 * Puts what the secrets file sets into this process's environment, where a harness finds a login of
 * its own. What the environment has already stays, and of a name set twice the last value counts, as
 * with the service manager, which may have read the file before.
 */
function takeSecrets(file: string): void {
  const values = Object.fromEntries(assignments(file) ?? []);
  Object.assign(process.env, { ...values, ...process.env });
}

/**
 * The harnesses a release pins: its own `claude`, and the OpenCode fetched beside it. Both tell
 * `groups` of the process groups they start.
 */
export function pinnedHarness(
  { turns, sessions }: Paths,
  clock: Clock,
  groups: ProcessGroups,
): HarnessFactory {
  const release = releaseRoot();
  const claude = join(release, "node_modules/.bin/claude");
  const { secrets } = DOOR;
  const claudeCode = claudeCodeHarness({ binary: claude, turns, secrets }, groups);
  const opencode = opencodeHarness(
    {
      binary: join(release, "vendor/opencode/opencode"),
      claude,
      turns,
      databases: sessions.opencode,
      secrets,
    },
    () => clock.now(),
    groups,
  );
  return Object.assign(
    (settings: Settings) => (settings.harness === "opencode" ? opencode : claudeCode)(settings),
    // Both make them in the one directory, so either removes them all.
    { removeTurnDirectories: claudeCode.removeTurnDirectories },
  );
}

/** Resolves when the service manager, or a terminal, tells the process to stop. */
function signalled(): Promise<void> {
  return new Promise((resolve) => {
    for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => resolve());
  });
}

/** Does `work`, during which any of `signals` ends the process at once, by `end`. */
async function endedBy<T>(
  signals: readonly NodeJS.Signals[],
  end: () => never,
  work: () => Promise<T>,
): Promise<T> {
  for (const signal of signals) process.on(signal, end);
  try {
    return await work();
  } finally {
    for (const signal of signals) process.off(signal, end);
  }
}

/** Starts Bumbo, and lets what is under way end when told to stop once it has started. */
async function run(at: Surroundings): Promise<number> {
  // A start may wait for as long as the door's server cannot be reached, so nothing of it is waited for.
  const { bumbo, stopped } = await endedBy(
    ["SIGTERM", "SIGINT"],
    () => process.exit(0),
    async () => {
      const bumbo = await starting(at);
      // Listened for before `endedBy` stops listening, so that no signal falls between the two.
      return { bumbo, stopped: at.stop() };
    },
  );
  const restart = await Promise.race([bumbo.restart.then(() => true), stopped.then(() => false)]);
  await bumbo.close();
  return restart ? STOPPED : 0;
}

/** What the door is reached with: its secrets, from the secrets file, and its server's address. */
function doorAccess(at: Surroundings): DoorAccess {
  const { secrets } = pathsOf(at.root);
  return { secret: (name) => secret(secrets, name), address: at.address };
}

async function starting(at: Surroundings): Promise<Bumbo> {
  const paths = pathsOf(at.root);
  const system = at.host ?? thisHost();
  const groups = system.groups(paths.groups.run);
  groups.endLeft();
  const access = doorAccess(at);
  // Before anything is opened, so that a start without one fails at once.
  for (const name of DOOR.secrets) access.secret(name);
  takeSecrets(paths.secrets);
  return startBumbo({
    homeDir: paths.home,
    checkIds: DOOR.checkIds,
    door: (home) =>
      at.door({ ...access, settings: home.settings, save: (found) => home.save(found) }),
    harnessFactory: at.harnessFactory ?? pinnedHarness(paths, at.clock, groups),
    sessions: paths.sessions,
    state: paths.state,
    current: paths.current,
    service: at.service ?? system.service(programs(groups), paths),
    github: (repo) => gitHubApi(repo, { api: at.github }),
    host: { installFiles: system.installFiles, fault: () => hostFault(system.checks()) },
    clock: at.clock,
  });
}

/** Thrown with words for the one who ran the command, which exits 1 saying them. */
class Refused extends Error {}

/** Runs `work` on the store, which no update and no running service may hold. */
function withStore<T>(paths: Paths, work: (home: Home) => T): T {
  const update = readUpdate(paths.state);
  if (update?.state === "running") {
    throw new Refused(`An update to ${update.tag} is running; try again when it ends.`);
  }
  assertHome(paths.home);
  let store: Store;
  try {
    store = openStore(paths.home);
  } catch (error) {
    if (!(error instanceof StoreHeld)) throw error;
    throw new Refused("Bumbo is running; stop it first: bumbo service stop");
  }
  try {
    return work(openHome(paths.home, DOOR.checkIds));
  } finally {
    store.close();
  }
}

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? "" : "s"}`;
}

function importTodo(at: Surroundings, file: string): number {
  const content = readFileSync(file, "utf8");
  const { items, skipped } = withStore(pathsOf(at.root), (home) =>
    openTodo(home, () => at.clock.now()).import(content),
  );
  at.out(`Imported ${plural(items.length, "item")}:`);
  for (const item of items) at.out(`${item.number}. ${item.text}`);
  if (skipped.length > 0) {
    at.out(`Not imported, ${plural(skipped.length, "line")} that is no item:`);
    for (const line of skipped) at.out(line);
  }
  return 0;
}

async function invite(at: Surroundings): Promise<number> {
  at.out(await DOOR.inviteUrl(doorAccess(at)));
  return 0;
}

/** How long `update` waits on the update lock: a holder only reads and writes `update.json`. */
const LOCK_WAIT_MS = 30_000;

/**
 * The running update that an update to `tag` is to follow, or undefined when none runs; one to
 * another tag is refused, since a host makes one update at a time.
 */
function underWay(update: Update | undefined, tag: string): Update | undefined {
  if (update?.state !== "running") return undefined;
  if (update.tag === tag) return update;
  const other = update.tag;
  throw new Refused(
    `An update to ${other} is running; wait for it or run bumbo update ${other} to follow it.`,
  );
}

/** The service controller a command run from a terminal asks. */
const controller = (at: Surroundings) =>
  at.service ?? (at.host ?? thisHost()).service(programs(), pathsOf(at.root));

/** What `bumbo service <word>` says once the service manager has done `word`. */
const DONE = {
  start: "Bumbo is started.",
  stop: "Bumbo is stopped.",
  restart: "Bumbo is restarted.",
} as const;

/** Has the service manager do `word` to the service, which has failed when it takes too long. */
async function manageService(at: Surroundings, word: keyof typeof DONE): Promise<number> {
  const service = controller(at);
  await limited(at.clock, MANAGER_ANSWERS_IN, `the ${word} of the service`, (signal) =>
    service[word](signal),
  );
  at.out(DONE[word]);
  return 0;
}

/** Says whether the service runs, by its exit status too. */
async function serviceStatus(at: Surroundings): Promise<number> {
  const service = controller(at);
  const active = await limited(at.clock, MANAGER_ANSWERS_IN, "the look at the service", (signal) =>
    service.active(signal),
  );
  at.out(active ? "Bumbo is running." : "Bumbo is stopped.");
  return active ? 0 : 1;
}

/** Begins the update to `tag`, unless it is under way already, and follows it to its end. */
async function update(at: Surroundings, tag: string): Promise<number> {
  const paths = pathsOf(at.root);
  if (!underWay(readUpdate(paths.state), tag)) {
    const { checks, installFiles } = at.host ?? thisHost();
    const fault = hostFault(checks());
    if (fault !== undefined) {
      throw new Refused(`An update cannot be made on this host: ${fault}. Run the install again.`);
    }
    // GitHub is asked before the lock is taken: the lock is held for no network call.
    const github = gitHubApi(releaseRepo(paths), { api: at.github });
    const commit = await github.commitOf(tag);
    if (commit === undefined) throw new Refused(`No release ${tag} on GitHub.`);
    const { current } = paths;
    const from = linked(current);
    // The install refuses to go back to an older release, so one is no reason to run it.
    const newer = from !== undefined && compareTags(tag, from) > 0;
    if (newer && (await needsInstall(github, commit, { installFiles, current }))) {
      throw new Refused(
        `${tag} changes files that only the install may write: clone that tag and run sudo ./deploy/install.sh there.`,
      );
    }
    const begun = beginUpdate(
      paths,
      { tag, commit, skipModelCheck: false },
      { waitMs: at.lockWaitMs ?? LOCK_WAIT_MS, now: at.clock.now() },
    );
    if (begun.outcome === "held") {
      throw new Refused(`Another update is starting; run bumbo update ${tag} again.`);
    }
    if (begun.outcome === "current") {
      throw new Refused(`${tag} is already the current release; run bumbo doctor.`);
    }
    // One that began while GitHub was asked is followed or refused, as one found at the start.
    if (begun.outcome === "running") underWay(begun.update, tag);
  }
  const ended = await followUpdate(paths, tag, {
    service: controller(at),
    clock: at.clock,
    say: at.out,
  });
  if (ended.state === "checked") {
    at.out(`the update to ${tag} is made`);
    return 0;
  }
  at.err(`the update to ${tag} failed: ${ended.reason}`);
  return 1;
}

/** The exit status that has the service manager start the job again: it was told to stop, not done. */
const STOPPED = 75;

/**
 * Makes the update under way, which is to `tag` when one is given, and exits at once when told to
 * stop: every start of it is a resume. Its work done, it has the service manager not start it again.
 */
async function superviseUpdate(at: Surroundings, tag?: string): Promise<number> {
  const paths = pathsOf(at.root);
  const system = at.host ?? thisHost();
  const groups = system.groups(paths.groups.supervise);
  groups.endLeft();
  system.keepAwake();
  const started = programs(groups);
  const own = systemHost(paths, at.out, system, started);
  const host = { ...own, service: at.service ?? own.service };
  const code = await endedBy(
    ["SIGTERM", "SIGINT", "SIGHUP"],
    () => {
      started.kill();
      process.exit(STOPPED);
    },
    () => supervise(tag, paths, host),
  );
  try {
    // The service manager may end this process with its job, so nothing listens for that any more.
    await limited(at.clock, MANAGER_ANSWERS_IN, "the end of the supervisor unit", (signal) =>
      host.service.ended(signal),
    );
  } catch (error) {
    at.err(`the supervisor unit was not ended, and is tried again: ${said(error)}`);
    return STOPPED;
  }
  return code;
}

/** Runs `bumbo <args>` and returns its exit status. */
export async function main(args: string[], given: Partial<Surroundings> = {}): Promise<number> {
  const at: Surroundings = {
    root: homedir(),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    door: DOOR.open,
    clock: systemClock(),
    stop: signalled,
    ...given,
  };
  const [command, ...rest] = args;
  let unstamped: (() => void) | undefined;
  try {
    // What these two write is the log of a job, which some hosts keep without its time.
    if ((command === "run" || command === "supervise") && !(at.host ?? thisHost()).stampsLog) {
      unstamped = stampConsole(() => at.clock.now());
    }
    if (command === "run" && rest.length === 0) return await run(at);
    if (command === "todo" && rest[0] === "import" && rest.length === 2) {
      return importTodo(at, rest[1] as string);
    }
    if (command === "invite-url" && rest.length === 0) return await invite(at);
    if (command === "doctor" && rest.length === 0) {
      return doctor(pathsOf(at.root), at.host ?? thisHost(), at.out);
    }
    if (command === "service" && rest.length === 1) {
      const [word] = rest;
      if (word === "start" || word === "stop" || word === "restart") {
        return await manageService(at, word);
      }
      if (word === "status") return await serviceStatus(at);
    }
    if (command === "update" && rest.length === 1) return await update(at, rest[0] as string);
    if (command === "supervise" && rest.length <= 1) return await superviseUpdate(at, rest[0]);
    at.err(USAGE);
    return 2;
  } catch (error) {
    at.err((error as Error).message);
    return 1;
  } finally {
    unstamped?.();
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
