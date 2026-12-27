import { thisHost } from "../host/this-host.ts";

/** The engine's time. */
export interface Clock {
  now(): Date;
  /** Milliseconds that only count up, unmoved by a step of the wall clock. */
  monotonic(): number;
  /** Runs `run` once, `ms` from now, and returns what cancels it. */
  after(ms: number, run: () => Promise<void>): () => void;
  /** Whether the host has confirmed the wall clock. */
  synchronized(): Promise<boolean>;
}

export function systemClock(): Clock {
  return {
    now: () => new Date(),
    monotonic: () => performance.now(),
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    synchronized: () => thisHost().clockConfirmed(),
  };
}
