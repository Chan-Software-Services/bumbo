// What the supervisor reaches the host through, so that a test can stand in for systemd, the
// release's source and the time.
import type { Clock } from "../engine/clock.ts";

/**
 * `bumbo.service` and the supervisor units of its updates, as the user's systemd runs them. Each
 * call rejects when it could not be made.
 */
export interface ServiceController {
  active(signal: AbortSignal): Promise<boolean>;
  start(signal: AbortSignal): Promise<void>;
  stop(signal: AbortSignal): Promise<void>;
  restart(signal: AbortSignal): Promise<void>;
  /** Kills the service's processes at once, for when a stop did not end them. */
  kill(signal: AbortSignal): Promise<void>;
  /**
   * Whether the supervisor unit of the update to `tag` is loaded: it runs, or waits to be started
   * again. One that has ended for good is unloaded, and so is not.
   */
  unitLoaded(tag: string, signal: AbortSignal): Promise<boolean>;
  /**
   * Starts the supervisor unit of the update to `tag`, run by the release `from`, which is the one
   * the update began on. It rejects when the unit exists already.
   */
  startUnit(tag: string, from: string, signal: AbortSignal): Promise<void>;
}

/** Where a release comes from, and what makes its directory ready to run. */
export interface ReleaseSource {
  /** Clones the tag alone into `into`, which does not exist. */
  clone(tag: string, into: string, signal: AbortSignal): Promise<void>;
  /** The commit `release` is at, or undefined when it is no clone. */
  head(release: string): string | undefined;
  /** Installs what the release in `release` depends on, with the Node it pins. */
  install(release: string, signal: AbortSignal): Promise<void>;
  /** Fetches and checks the OpenCode the release in `release` pins. */
  opencode(release: string, signal: AbortSignal): Promise<void>;
}

/** The disk the root is on, and the database files on it. */
export interface Disk {
  /** The bytes free on the disk that holds `path`. */
  free(path: string): number;
  /** Copies the database at `from`, which nothing holds, into a new one at `to`. */
  copy(from: string, to: string, signal: AbortSignal): Promise<void>;
  /** Moves the database's write-ahead log into its one file, and returns the result's `busy`. */
  checkpoint(file: string): number;
  /** Writes `marker` as the restore marker of the database, in place of any it had. */
  mark(file: string, marker: string): void;
  /** The restore marker of the database, or undefined when it was never marked. */
  marker(file: string): string | undefined;
}

export interface Host {
  service: ServiceController;
  source: ReleaseSource;
  disk: Disk;
  clock: Clock;
  log(line: string): void;
  /** The wait between two tries of a step, 30 seconds unless a test shortens it. */
  retryDelayMs?: number;
}
