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

describe("a database of an older schema", () => {
  const rows = (db: DatabaseSync) => ({
    cards: db.prepare("SELECT * FROM cards ORDER BY id").all(),
    briefs: db.prepare("SELECT * FROM day_posts").all(),
    releases: db.prepare("SELECT * FROM releases").all(),
  });

  /** A home whose store these migrations alone have made, holding two cards, a brief and a release. */
  function oldHome(migrations: string[]) {
    const home = emptyDir();
    mkdirSync(`${home}/store`);
    const old = new DatabaseSync(`${home}/store/bumbo.db`);
    for (const migration of migrations) {
      old.exec(readFileSync(`src/store/migrations/${migration}.sql`, "utf8"));
    }
    old.exec(`INSERT INTO meta (key, value) VALUES ('schema_version', '${migrations.length}');
      INSERT INTO cards (kind, subject, channel_id, message_id, state, answer, created_at, answered_at)
        VALUES ('three-day', '1:2026-12-18', 'c1', 'm1', 'open', NULL, 'then', NULL),
          ('three-day', '2:2026-12-17', 'c1', 'm2', 'void', NULL, 'then', 'later');
      INSERT INTO day_posts (day, channel_id, message_id, thread_id)
        VALUES ('2026-12-18', 'c2', 'm3', 't1');
      INSERT INTO releases (tag, commit_sha, state, at) VALUES ('v0.2.0', '1234567', 'failed', 'then')`);
    const before = rows(old);
    old.close();
    return { home, before };
  }

  it("of the first opens with its rows as they were", () => {
    const { home, before } = oldHome(["001-slice-1"]);

    const store = openStore(home);

    expect(rows(store.db)).toEqual({
      cards: before.cards.map((card) => ({ ...card, owed: null, gone_at: null })),
      briefs: before.briefs.map((brief) => ({ ...brief, gone_at: null })),
      releases: before.releases.map((release) => ({ ...release, tries: null })),
    });
    expect(store.meta.get("schema_version")).toBe("5");
    store.close();
  });

  it("of the second opens with its rows as they were", () => {
    const { home, before } = oldHome(["001-slice-1", "002-owed-edits"]);

    const store = openStore(home);

    expect(rows(store.db)).toEqual({
      cards: before.cards.map((card) => ({ ...card, gone_at: null })),
      briefs: before.briefs,
      releases: before.releases.map((release) => ({ ...release, tries: null })),
    });
    expect(store.meta.get("schema_version")).toBe("5");
    store.close();
  });

  it("of the third opens with its rows as they were", () => {
    const { home, before } = oldHome(["001-slice-1", "002-owed-edits", "003-gone-cards"]);

    const store = openStore(home);

    expect(rows(store.db)).toEqual({
      ...before,
      releases: before.releases.map((release) => ({ ...release, tries: null })),
    });
    expect(store.meta.get("schema_version")).toBe("5");
    store.close();
  });

  it("of the fourth opens with its rows as they were", () => {
    const { home, before } = oldHome([
      "001-slice-1",
      "002-owed-edits",
      "003-gone-cards",
      "004-update-tries",
    ]);

    const store = openStore(home);

    expect(rows(store.db)).toEqual(before);
    expect(store.meta.get("schema_version")).toBe("5");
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
      ["Database schema 99 is newer than this release's 5; running without migrating."],
    ]);
    const version = store.db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
    expect(version?.value).toBe("99");
    store.close();
    log.mockRestore();
  });

  it.each([
    ["cards.state", cardState, "void", ["open", "answered", "void"]],
    [
      "cards.kind",
      cardKind,
      "note",
      ["three-day", "update", "update-failed", "needs-install", "note"],
    ],
    ["firings.state", firingState, "done", ["started", "done", "skipped"]],
    ["jobs.state", jobState, "failed", ["queued", "running", "done", "failed"]],
    [
      "releases.state",
      releaseState,
      "declined",
      ["offered", "held", "approved", "installing", "checked", "failed", "declined"],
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
