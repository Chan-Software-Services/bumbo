import { rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { followUpdate } from "../../src/updater/follow.ts";
import { type Update, writeUpdate } from "../../src/updater/update.ts";
import {
  earlier,
  type FakeHost,
  FROM,
  fakeHost,
  installed,
  made,
  settled,
  TAG,
  updateFile,
} from "../support/updater.ts";

/** An update to `TAG` as it began, unless `change` says other. */
const update = (change: Partial<Update> = {}): Update => earlier(TAG, { step: "1", ...change });

/** A root whose `update.json` is `first`, and one following its update to `TAG`. */
async function following(first: Update, prepare: (fake: FakeHost) => void = () => {}) {
  const paths = installed(first);
  // Nothing here clones a release.
  const fake = fakeHost(paths, {
    url: "file:///no-repository",
    commits: { "v0.2.0": "", "v0.3.0": "" },
  });
  prepare(fake);
  const said: string[] = [];
  let end: Update | Error | undefined;
  followUpdate(paths, TAG, {
    service: fake.host.service,
    clock: fake.clock,
    say: (line) => said.push(line),
  }).then(
    (ended) => {
      end = ended;
    },
    (error) => {
      end = error;
    },
  );
  await settled();
  return {
    paths,
    fake,
    said,
    end: () => end,
    /** Lets the five seconds to the next read pass, `update.json` being `next` by then. */
    async read(next?: Update) {
      if (next) writeUpdate(paths.state, next);
      await fake.clock.advance(5000);
      await settled();
    },
  };
}

describe("following an update", () => {
  it("starts its supervisor unit once and says each step it reads, until it is checked", async () => {
    const followed = await following(update());

    expect(followed.fake.unitsStarted).toEqual([{ tag: TAG, from: FROM }]);
    expect(followed.said).toEqual(["step 1", "the supervisor is started"]);

    await followed.read(update({ step: "3-copy" }));
    await followed.read(update({ step: "3-copy", attempts: 1 }));
    await followed.read(update({ step: "4" }));
    expect(followed.end()).toBeUndefined();
    await followed.read(update({ step: "4", state: "checked" }));

    expect(followed.end()).toEqual(update({ step: "4", state: "checked" }));
    expect(followed.said).toEqual(["step 1", "the supervisor is started", "step 3-copy", "step 4"]);
    expect(followed.fake.unitsStarted).toHaveLength(1);
  });

  it("reads every five seconds, and no sooner", async () => {
    const followed = await following(update());
    writeUpdate(followed.paths.state, update({ step: "2" }));

    await followed.fake.clock.advance(4999);
    await settled();
    expect(followed.said).not.toContain("step 2");

    await followed.fake.clock.advance(1);
    await settled();
    expect(followed.said).toContain("step 2");
  });

  it("ends at an update that failed, which it gives with its reason", async () => {
    const followed = await following(update({ step: "2" }));
    const failed = update({
      step: "5-end",
      state: "failed",
      reason: "npm ci exited 1",
      db: "untouched",
    });

    await followed.read(failed);

    expect(followed.end()).toEqual(failed);
    expect(followed.said).toEqual(["step 2", "the supervisor is started", "step 5-end"]);
  });

  it("asks nothing of systemd for an update that has ended", async () => {
    const followed = await following(update({ step: "4", state: "checked" }));

    expect(followed.end()).toMatchObject({ state: "checked" });
    expect(made(followed.fake)).toEqual([]);
  });

  it("leaves alone a unit that is loaded, though the service is not active", async () => {
    const followed = await following(update({ step: "3-copy" }), (fake) => {
      fake.unitsLoaded.add(TAG);
      fake.serviceActive = false;
    });

    await followed.read();

    expect(made(followed.fake)).toEqual(["unitLoaded", "unitLoaded"]);
    expect(followed.fake.unitsStarted).toEqual([]);
    expect(followed.said).toEqual(["step 3-copy"]);
  });

  it("starts the unit again at the read that finds it gone", async () => {
    const followed = await following(update());
    await followed.read();
    expect(followed.fake.unitsStarted).toHaveLength(1);

    // As systemd unloads a unit that ended for good with its update still running.
    followed.fake.unitsLoaded.delete(TAG);
    await followed.read();

    expect(followed.fake.unitsStarted).toEqual([
      { tag: TAG, from: FROM },
      { tag: TAG, from: FROM },
    ]);
  });

  it("says that the unit could not be started, and starts it at the next read", async () => {
    const followed = await following(update(), (fake) => {
      fake.faults.startUnit = [new Error("systemd-run --user exited 1: no bus")];
    });

    expect(followed.fake.unitsStarted).toEqual([]);
    expect(followed.said).toEqual([
      "step 1",
      "the supervisor was not started, and is tried again: systemd-run --user exited 1: no bus",
    ]);

    await followed.read();

    expect(followed.fake.unitsStarted).toEqual([{ tag: TAG, from: FROM }]);
    expect(followed.said.at(-1)).toBe("the supervisor is started");
  });

  it("says that systemd could not be asked, and asks at the next read", async () => {
    const followed = await following(update(), (fake) => {
      fake.faults.unitLoaded = [new Error("systemctl --user exited 1: no bus")];
    });

    expect(followed.said).toEqual([
      "step 1",
      "the supervisor's unit could not be looked at, and is at the next read: systemctl --user exited 1: no bus",
    ]);

    await followed.read();

    expect(followed.fake.unitsStarted).toEqual([{ tag: TAG, from: FROM }]);
  });

  it("does not say of a unit that may be running that it was not started", async () => {
    const followed = await following(update({ step: "3-copy" }), (fake) => {
      fake.unitsLoaded.add(TAG);
      fake.faults.unitLoaded = [new Error("systemctl --user exited 1: no bus")];
    });

    expect(followed.said).toEqual([
      "step 3-copy",
      "the supervisor's unit could not be looked at, and is at the next read: systemctl --user exited 1: no bus",
    ]);

    await followed.read();

    expect(followed.said).toHaveLength(2);
    expect(followed.fake.unitsStarted).toEqual([]);
  });

  it("takes a start refused because the unit exists for the unit running", async () => {
    const followed = await following(update(), (fake) => {
      // Another starts the unit between this one's look and its start.
      fake.when.startUnit = () => fake.unitsLoaded.add(TAG);
    });

    await followed.read();

    expect(made(followed.fake)).toEqual(["unitLoaded", "startUnit", "unitLoaded", "unitLoaded"]);
    expect(followed.said).toEqual(["step 1"]);
    expect(followed.fake.unitsStarted).toEqual([]);
  });

  it("gives systemd two minutes to answer, then asks again at the next read", async () => {
    const followed = await following(update(), (fake) => {
      fake.faults.unitLoaded = ["hang"];
    });
    expect(followed.said).toEqual(["step 1"]);

    await followed.fake.clock.advance(120_000);
    await settled();

    expect(followed.fake.stopped).toEqual([{ name: "unitLoaded", at: 120_000 }]);
    expect(followed.said.at(-1)).toBe(
      "the supervisor's unit could not be looked at, and is at the next read: the look at the supervisor unit took longer than 2 minutes",
    );

    await followed.read();

    expect(followed.fake.unitsStarted).toEqual([{ tag: TAG, from: FROM }]);
  });

  it("says so when the update ended unseen and another to its tag began, and follows that one", async () => {
    const followed = await following(update({ step: "2" }));
    const second = update({ updateId: "update-2", attemptId: "attempt-1", step: "2" });

    // Between two reads the first update failed, and a second to the tag was begun.
    await followed.read(second);

    expect(followed.said).toEqual([
      "step 2",
      "the supervisor is started",
      "the update ended, and another to v0.3.0 has begun, which is followed",
      "step 2",
    ]);
    expect(followed.end()).toBeUndefined();

    await followed.read({ ...second, step: "4", state: "checked" });

    expect(followed.end()).toEqual({ ...second, step: "4", state: "checked" });
  });

  it("fails once update.json records the update no more", async () => {
    const followed = await following(update());

    await followed.read(update({ tag: "v0.2.0" }));

    expect(followed.end()).toEqual(new Error("update.json no longer records the update to v0.3.0"));
  });

  it("fails once there is no update.json", async () => {
    const followed = await following(update());
    rmSync(updateFile(followed.paths));

    await followed.read();

    expect(followed.end()).toEqual(new Error("update.json no longer records the update to v0.3.0"));
    expect(followed.fake.unitsStarted).toHaveLength(1);
  });
});
