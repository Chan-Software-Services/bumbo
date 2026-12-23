import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** The engine's time. */
export interface Clock {
  now(): Date;
  /** Milliseconds that only count up, unmoved by a step of the wall clock. */
  monotonic(): number;
  /** Runs `run` once, `ms` from now, and returns what cancels it. */
  after(ms: number, run: () => Promise<void>): () => void;
  /** Whether NTP has confirmed the wall clock. */
  synchronized(): Promise<boolean>;
}

/** What systemd says of the wall clock. No answer is a no. */
export async function ntpSynchronized(): Promise<boolean> {
  try {
    const { stdout } = await promisify(execFile)(
      "timedatectl",
      ["show", "-p", "NTPSynchronized", "--value"],
      { timeout: 4000 },
    );
    return stdout.trim() === "yes";
  } catch {
    return false;
  }
}

export function systemClock(): Clock {
  return {
    now: () => new Date(),
    monotonic: () => performance.now(),
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    synchronized: ntpSynchronized,
  };
}
