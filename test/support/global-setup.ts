import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { fetchOpencode, opencodePin } from "../../scripts/fetch-opencode.ts";

declare module "vitest" {
  export interface ProvidedContext {
    /** The pinned OpenCode binary, in the test cache. */
    opencode: string;
  }
}

/** The running user's own OpenCode directories, which no test is to write to. */
const OWN = [".local/share/opencode", ".config/opencode"].map((path) => join(homedir(), path));

/** When each of them last had an entry made, renamed or removed; nothing for one that is not there. */
const changedAt = () => OWN.map((path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs);

/** Vitest's global setup: what the whole run needs once, before any test. */
export default async function setup(project: TestProject): Promise<() => void> {
  const before = changedAt();
  const pin = opencodePin();
  const cache = join(homedir(), ".cache", "bumbo", `opencode-${pin.tag}`);
  project.provide("opencode", await fetchOpencode(pin, cache));

  // What this throws fails the run.
  return () => {
    const after = changedAt();
    const touched = OWN.filter((_path, at) => after[at] !== before[at]);
    if (touched.length > 0) throw new Error(`Changed during the test run: ${touched.join(", ")}`);
  };
}
