import { linuxHost } from "./linux/linux.ts";
import type { HostSystem } from "./port.ts";

/** The adapter of the host this process runs on. It throws on a kind that Bumbo has none for. */
export function thisHost(
  platform: NodeJS.Platform = process.platform,
  arch: NodeJS.Architecture = process.arch,
): HostSystem {
  if (platform === "linux" && arch === "x64") return linuxHost();
  throw new Error(`Bumbo runs on Linux x64 and on macOS, not on ${platform} ${arch}.`);
}
