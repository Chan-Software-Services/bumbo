import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { sumKey } from "../src/host/pins.ts";
import type { HostSystem } from "../src/host/port.ts";
import { thisHost } from "../src/host/this-host.ts";

const RELEASES = "https://github.com/anomalyco/opencode/releases/download";
const DOWNLOAD_LIMIT_MS = 10 * 60_000;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

// Each sum is under the key that `sumKey` names for the kind of host it is for.
const pins = z.strictObject({
  node: z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) }).catchall(sha256),
  opencode: z.object({ tag: z.string().regex(/^v\d+\.\d+\.\d+$/) }).catchall(sha256),
});

export interface OpencodePin {
  tag: string;
  /** The release's archive for one kind of host. */
  archive: string;
  /** That archive's sum. */
  sha256: string;
}

/** The OpenCode this release is pinned to on that kind of host, from `deploy/pins.json`. */
export function opencodePin(
  host: Pick<HostSystem, "nodeBuild" | "opencodeArchive"> = thisHost(),
): OpencodePin {
  const file = fileURLToPath(new URL("../deploy/pins.json", import.meta.url));
  const { tag, ...sums } = pins.parse(JSON.parse(readFileSync(file, "utf8"))).opencode;
  return {
    tag,
    archive: host.opencodeArchive,
    sha256: sha256.parse(sums[sumKey(host.nodeBuild)]),
  };
}

async function sumOf(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/**
 * Puts the pinned OpenCode binary at `<into>/opencode` and returns that path.
 * A directory already holding that download is left alone, when the binary still has the bytes
 * that were unpacked from it.
 */
export async function fetchOpencode(
  pin: OpencodePin,
  into: string,
  releases: string = RELEASES,
): Promise<string> {
  const binary = join(into, "opencode");
  const record = join(into, "opencode.sha256");
  // The record: the download's sum, then the sum of the binary unpacked from it.
  const recorded = (unpacked: string) => `${pin.sha256}\n${unpacked}\n`;
  if (
    existsSync(binary) &&
    existsSync(record) &&
    readFileSync(record, "utf8") === recorded(await sumOf(binary))
  ) {
    return binary;
  }
  mkdirSync(into, { recursive: true });
  // Beside the destination, so the binary is renamed into place whole.
  const work = mkdtempSync(join(into, "fetching-"));
  try {
    const archive = join(work, pin.archive);
    const response = await fetch(`${releases}/${pin.tag}/${pin.archive}`, {
      signal: AbortSignal.timeout(DOWNLOAD_LIMIT_MS),
    });
    if (!response.ok || !response.body) {
      throw new Error(`${pin.archive} of ${pin.tag} did not download: HTTP ${response.status}`);
    }
    const hash = createHash("sha256");
    const hashed = new Transform({
      transform(chunk, _encoding, done) {
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body), hashed, createWriteStream(archive));
    const got = hash.digest("hex");
    if (got !== pin.sha256) {
      throw new Error(
        `${pin.archive} of ${pin.tag} has sha256 ${got}, but deploy/pins.json says ${pin.sha256}`,
      );
    }
    // A zip archive is unpacked by it too, where the host's archive is one.
    execFileSync("tar", ["-xf", archive, "-C", work, "opencode"]);
    const unpacked = await sumOf(join(work, "opencode"));
    rmSync(record, { force: true });
    renameSync(join(work, "opencode"), binary);
    writeFileSync(record, recorded(unpacked));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return binary;
}

// `node scripts/fetch-opencode.ts [directory]`, by default this release's `vendor/opencode/`.
if (import.meta.main) {
  const into = process.argv[2] ?? fileURLToPath(new URL("../vendor/opencode", import.meta.url));
  console.log(await fetchOpencode(opencodePin(), resolve(into)));
}
