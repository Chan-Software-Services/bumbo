import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Writes a token file in `dir`, as Daniel saves theirs unless told otherwise: at mode 600. */
export function tokenFileIn(dir: string, content: string, mode = 0o600): string {
  const path = join(dir, "discord-token");
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}
