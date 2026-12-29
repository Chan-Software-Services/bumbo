// Which release the running code is.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Release {
  tag: string;
  /** The short name of the commit the code is at. */
  commit: string;
}

const HERE = () => realpathSync(fileURLToPath(import.meta.url));

// A release the install makes is written by `git archive`, which leaves no repository to ask and
// puts the commit's short name here, as the `.gitattributes` beside this file tells it to. A
// checkout, and the clone an update makes, keep the placeholder.
const ARCHIVED = "$Format:%h$";
// The line above as the supervisor of another release reads it, so it stays as it is written.
const ARCHIVED_LINE = /^const ARCHIVED = "([0-9a-f]{4,40})";$/m;

/** The directory the running code's tree is in: a release's, or a checkout's. */
export function releaseRoot(module = HERE()): string {
  return dirname(dirname(dirname(module)));
}

/** The release's tag, which names its directory under `releases/`, or `dev` for a checkout. */
export function releaseTag(module = HERE()): string {
  const root = releaseRoot(module);
  return basename(dirname(root)) === "releases" ? basename(root) : "dev";
}

/** The release the running code is. */
export function runningRelease(): Release {
  return {
    tag: releaseTag(),
    commit: ARCHIVED.startsWith("$") ? commitOf(releaseRoot()) : ARCHIVED,
  };
}

/** The short name of the commit the install wrote the release in `root` from, if it tells one. */
export function archivedCommit(root: string): string | undefined {
  try {
    return ARCHIVED_LINE.exec(readFileSync(join(root, "src/engine/release.ts"), "utf8"))?.[1];
  } catch {
    return undefined;
  }
}

function commitOf(root: string): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/;

/** The numbers of a `vX.Y.Z` tag, or undefined for any other name, such as `dev`. */
function version(tag: string): number[] | undefined {
  return VERSION.exec(tag)?.slice(1).map(Number);
}

/** Whether a release's name is a `vX.Y.Z`, which a checkout's and a CI install's are not. */
export const isVersion = (tag: string): boolean => VERSION.test(tag);

/**
 * Orders two release tags: below zero when `a` is the lower, above it when the higher. A tag that is
 * no `vX.Y.Z` sorts below every one that is, and beside every other such tag.
 */
export function compareTags(a: string, b: string): number {
  const [one, other] = [version(a), version(b)];
  if (!one || !other) return Number(one !== undefined) - Number(other !== undefined);
  return one.map((part, at) => part - (other[at] ?? 0)).find((difference) => difference !== 0) ?? 0;
}
