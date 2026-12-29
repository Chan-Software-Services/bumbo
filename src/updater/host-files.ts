// What only the install may put on the host: whether a release changes any of it, and whether the
// host is still as the install left it.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Check } from "../host/port.ts";
import type { GitHubApi } from "./github.ts";

/**
 * Whether the release at `commit` has other files at `installFiles` than the release that the link
 * `current` names, whose files stand for those on the host. A directory inside a directory is not
 * looked into, and so always counts as a difference, as a link does.
 */
export async function needsInstall(
  github: GitHubApi,
  commit: string,
  { installFiles, current }: { installFiles: string[]; current: string },
  stop?: AbortSignal,
): Promise<boolean> {
  for (const path of installFiles) {
    const here = filesAt(current, path);
    if (!here) return true;
    const there = await github.files(path, commit, stop);
    if (here.size !== there.size) return true;
    for (const [file, id] of here) if (there.get(file) !== id) return true;
  }
  return false;
}

/**
 * The files at `path` in the release at `root` as `GitHubApi.files` has them, or undefined when
 * something there is neither a file nor a directory of files alone.
 */
function filesAt(root: string, path: string): Map<string, string> | undefined {
  const found = lstatSync(join(root, path), { throwIfNoEntry: false });
  if (!found) return new Map();
  if (found.isFile()) return new Map([[path, idOf(join(root, path))]]);
  if (!found.isDirectory()) return undefined;
  const inside = readdirSync(join(root, path), { withFileTypes: true });
  if (!inside.every((entry) => entry.isFile())) return undefined;
  return new Map(inside.map(({ name }) => [`${path}/${name}`, idOf(join(root, path, name))]));
}

/** git's id of the file `file`. */
function idOf(file: string): string {
  const bytes = readFileSync(file);
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/**
 * The first fault among the checks of a host, in the words of `bumbo doctor`, or undefined when
 * there is none. No update is begun on a host with one: its supervisor might never start, and the
 * install refuses to run while an update has not ended.
 */
export function hostFault(checks: Check[]): string | undefined {
  const found = checks.find(({ fault }) => fault !== undefined);
  return found && (found.fault ? `${found.failed}: ${found.fault}` : found.failed);
}
