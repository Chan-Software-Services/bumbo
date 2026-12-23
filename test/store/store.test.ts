import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { openStore } from "../../src/store/store.ts";
import {
  cardKind,
  cardState,
  firingState,
  jobState,
  releaseState,
} from "../../src/store/values.ts";
import { emptyDir } from "../support/home.ts";

const SECOND = "Another Bumbo is running on this home.";

describe("the store's lock", () => {
  it("refuses a second open of one home until the first is closed", () => {
    const home = emptyDir();
    const first = openStore(home);

    expect(() => openStore(home)).toThrow(SECOND);

    first.close();
    openStore(home).close();
  });

  it("keeps every other process out, readers too", () => {
    const home = emptyDir();
    const store = openStore(home);

    const other = new DatabaseSync(`${home}/store/bumbo.db`);
    expect(() => other.prepare("SELECT * FROM meta").all()).toThrow("database is locked");

    other.close();
    store.close();
  });
});

describe("a release on a newer release's database", () => {
  it("opens it without migrating and says so", () => {
    const home = emptyDir();
    openStore(home).close();
    const newer = new DatabaseSync(`${home}/store/bumbo.db`);
    newer.exec("UPDATE meta SET value = '99' WHERE key = 'schema_version'");
    newer.close();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const store = openStore(home);

    expect(log.mock.calls).toEqual([
      ["Database schema 99 is newer than this release's 1; running without migrating."],
    ]);
    const version = store.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
    expect(version?.value).toBe("99");
    store.close();
    log.mockRestore();
  });

  it.each([
    ["cards.state", cardState, "void", ["open", "answered", "void"]],
    ["cards.kind", cardKind, "note", ["three-day", "update", "update-failed", "note"]],
    ["firings.state", firingState, "done", ["started", "done", "skipped"]],
    ["jobs.state", jobState, "failed", ["queued", "running", "done", "failed"]],
    [
      "releases.state",
      releaseState,
      "declined",
      ["offered", "approved", "installing", "checked", "failed", "declined"],
    ],
  ])("reads an unknown %s as the safest value it knows", (_, read, safest, known) => {
    expect(read("something newer")).toBe(safest);
    expect(known.map(read)).toEqual(known);
  });
});

describe("the store", () => {
  it("never checks foreign keys", () => {
    const store = openStore(emptyDir());
    expect(store.db.prepare("PRAGMA foreign_keys").get()?.foreign_keys).toBe(0);
    store.close();
  });
});
