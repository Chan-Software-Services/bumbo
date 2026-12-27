import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** How far off the wall clock may be, in seconds either way, and still be right. */
const CONFIRMED_WITHIN = 2;

/** Whether a time server says that the wall clock is right. No answer is a no. */
export async function sntpConfirmed(sntp = "/usr/bin/sntp"): Promise<boolean> {
  try {
    // It only asks: it sets the clock with `-s` or `-S` alone.
    const { stdout } = await promisify(execFile)(sntp, ["time.apple.com"], {
      timeout: 4000,
      killSignal: "SIGKILL",
    });
    const offset = /(?<!\S)[+-]\d+\.\d+/.exec(stdout)?.[0];
    return offset !== undefined && Math.abs(Number(offset)) < CONFIRMED_WITHIN;
  } catch {
    return false;
  }
}
