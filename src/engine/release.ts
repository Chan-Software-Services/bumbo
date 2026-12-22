// Which release the running code is.
import { realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** The release's tag, which names its directory under `releases/`, or `dev` for a checkout. */
export function releaseTag(module = realpathSync(fileURLToPath(import.meta.url))): string {
  const root = dirname(dirname(dirname(module)));
  return basename(dirname(root)) === "releases" ? basename(root) : "dev";
}
