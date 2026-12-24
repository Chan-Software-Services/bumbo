// Which release the running code is.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export interface Release {
  tag: string;
  /** The short name of the commit the code is at. */
  commit: string;
}

const HERE = () => realpathSync(fileURLToPath(import.meta.url));

// A release is written by `git archive`, which leaves no repository to ask and puts the commit's
// short name here, as the `.gitattributes` beside this file tells it to. A checkout keeps the
// placeholder.
const ARCHIVED = "$Format:%h$";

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
