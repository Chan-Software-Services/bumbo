import { execFile } from "node:child_process";
import { promisify } from "node:util";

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
