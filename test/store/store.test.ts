import { mkdirSync, readFileSync } from "node:fs";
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

describe("a database of the first schema", () => {
  it("opens with its rows as they were", () => {
    const home = emptyDir();
    mkdirSync(`${home}/store`);
    const old = new DatabaseSync(`${home}/store/bumbo.db`);
    old.exec(readFileSync("src/store/migrations/001-slice-1.sql", "utf8"));
    old.exec(`INSERT INTO meta (key, value) VALUES ('schema_version', '1');
      INSERT INTO cards (kind, subject, channel_id, message_id, state, answer, created_at, answered_at)
        VALUES ('three-day', '1:2026-12-18', 'c1', 'm1', 'open', NULL, 'then', NULL),
          ('three-day', '2:2026-12-17', 'c1', 'm2', 'void', NULL, 'then', 'later');
      INSERT INTO day_posts (day, channel_id, message_id, thread_id)
        VALUES ('2026-12-18', 'c2', 'm3', 't1')`);
    const rows = (db: DatabaseSync) => ({
      cards: db.prepare("SELECT * FROM cards ORDER BY id").all(),
      briefs: db.prepare("SELECT * FROM day_posts").all(),
    });
    const before = rows(old);
    old.close();

    const store = openStore(home);

    const after = rows(store.db);
    expect(after).toEqual({
      cards: before.cards.map((card) => ({ ...card, owed: null })),
      briefs: before.briefs.map((brief) => ({ ...brief, gone_at: null })),
    });
    expect(store.meta.get("schema_version")).toBe("2");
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
      ["Database schema 99 is newer than this release's 2; running without migrating."],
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
