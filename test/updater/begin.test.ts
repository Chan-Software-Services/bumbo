import { existsSync, readFileSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Paths } from "../../src/cli/paths.ts";
import { beginUpdate } from "../../src/updater/begin.ts";
import { freshUpdate, type Update } from "../../src/updater/update.ts";
import { FROM, installed, lockHolder, TAG } from "../support/updater.ts";

const SHA = "a1".repeat(20);
const NOW = new Date("2026-03-04T05:06:07Z");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const file = (paths: Paths) => join(paths.state, "update.json");

/** An update as one that began earlier left it: under way, to `tag`, unless `change` says other. */
const earlier = (tag: string, change: Partial<Update> = {}): Update => ({
  ...freshUpdate({
    tag,
    commit: "b2".repeat(20),
    from: FROM,
    skipModelCheck: false,
    updateId: "update-1",
    attemptId: "attempt-0",
    at: new Date("2026-01-01T00:00:00Z"),
  }),
  step: "2",
  ...change,
});

/** A root running `FROM` whose `update.json` is `update`, or that has none. */
function host(update?: Update): Paths {
  const paths = installed(update ?? earlier(TAG));
  if (!update) rmSync(file(paths));
  return paths;
}

const begin = (paths: Paths, tag: string = TAG, waitMs = 0) =>
  beginUpdate(paths, { tag, commit: SHA, skipModelCheck: false }, { waitMs, now: NOW });

describe("beginning an update", () => {
  it("writes a fresh update.json, from the release the current link names", () => {
    const paths = host();

    const begun = begin(paths);

    const written = JSON.parse(readFileSync(file(paths), "utf8"));
    expect(begun).toEqual({ outcome: "begun", update: written });
    expect(written).toEqual({
      tag: TAG,
      updateId: expect.stringMatching(UUID),
      commit: SHA,
      from: FROM,
      previousBefore: null,
      step: "1",
      state: "running",
      reason: null,
      modelOnly: false,
      stop: null,
      db: null,
      skipModelCheck: false,
      attempts: 0,
      runs: 0,
      attemptId: expect.stringMatching(UUID),
      at: "2026-03-04T05:06:07.000Z",
    });
    expect(written.attemptId).not.toBe(written.updateId);
  });

  it.each(["checked", "failed"] as const)(
    "begins anew over an update that ended %s, with ids of its own",
    (state) => {
      const paths = host(earlier(TAG, { state }));

      const begun = beginUpdate(
        paths,
        { tag: TAG, commit: SHA, skipModelCheck: true },
        { waitMs: 0, now: NOW },
      );

      expect(begun).toMatchObject({
        outcome: "begun",
        update: { state: "running", step: "1", skipModelCheck: true },
      });
      const written = JSON.parse(readFileSync(file(paths), "utf8"));
      expect(written.updateId).toMatch(UUID);
      expect(written.attemptId).toMatch(UUID);
    },
  );

  it("gives each update it begins ids no other has", () => {
    const ids = [host(), host()].map((paths) => {
      const begun = begin(paths);
      if (begun.outcome !== "begun") throw new Error(begun.outcome);
      return begun.update;
    });

    expect(new Set(ids.flatMap((update) => [update.updateId, update.attemptId])).size).toBe(4);
  });

  it.each([TAG, "v0.2.0"])(
    "writes nothing while an update is running, to %s here, and says which",
    (tag) => {
      const paths = host(earlier(tag));
      const before = readFileSync(file(paths), "utf8");

      const begun = begin(paths);

      expect(begun).toEqual({ outcome: "running", update: earlier(tag) });
      expect(readFileSync(file(paths), "utf8")).toBe(before);
    },
  );

  it("refuses the release the current link names already, and writes nothing", () => {
    const paths = host();

    expect(begin(paths, FROM)).toEqual({ outcome: "current" });
    expect(existsSync(file(paths))).toBe(false);
  });

  it("fails on a root with no current link", () => {
    const paths = host();
    rmSync(paths.current);

    expect(() => begin(paths)).toThrow(`${paths.current} names no release`);
    expect(existsSync(file(paths))).toBe(false);
  });

  it("lets the lock go when it is done, and when it failed", () => {
    const paths = host();
    const release = readlinkSync(paths.current);
    rmSync(paths.current);
    expect(() => begin(paths)).toThrow();
    symlinkSync(release, paths.current);

    // Neither waits: a lock still held would be "held" to them.
    expect(begin(paths, FROM)).toEqual({ outcome: "current" });
    expect(begin(paths)).toMatchObject({ outcome: "begun" });
    expect(begin(paths)).toMatchObject({ outcome: "running" });
  });
});

describe("the update lock, held by a second process", () => {
  it("is not waited for by one who does not wait: nothing is written", async () => {
    const paths = host();
    await lockHolder(paths);

    expect(begin(paths)).toEqual({ outcome: "held" });
    expect(existsSync(file(paths))).toBe(false);
  });

  it("is waited for no longer than the wait", async () => {
    const paths = host();
    await lockHolder(paths);
    const asked = performance.now();

    expect(begin(paths, TAG, 150)).toEqual({ outcome: "held" });
    expect(performance.now() - asked).toBeGreaterThanOrEqual(140);
    expect(existsSync(file(paths))).toBe(false);
  });

  it("is waited for, and what its holder wrote under it is then read", async () => {
    const paths = host();
    // Only a caller that waits for the lock can find this update: it is written as the lock goes.
    const holder = await lockHolder(paths, { forMs: 300, thenWrites: earlier("v0.2.0") });

    const begun = begin(paths, TAG, 30_000);

    expect(begun).toEqual({ outcome: "running", update: earlier("v0.2.0") });
    await holder.ended;
  });

  it("is free once its holder has died with it", async () => {
    const paths = host();
    const holder = await lockHolder(paths);
    expect(begin(paths)).toEqual({ outcome: "held" });

    await holder.kill();

    expect(begin(paths)).toMatchObject({ outcome: "begun" });
  });
});
