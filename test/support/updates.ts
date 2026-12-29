// What the tests of the engine's side of updates stand on: a made-up host, its units and its update.
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Paths, pathsOf } from "../../src/cli/paths.ts";
import type { MessageRef } from "../../src/door/port.ts";
import { createHome } from "../../src/home/home.ts";
import { point } from "../../src/host/link.ts";
import type { ServiceController } from "../../src/host/port.ts";
import { freshUpdate, type Update, writeUpdate } from "../../src/updater/update.ts";
import { DANIEL } from "./daniel.ts";
import { REPO } from "./github.ts";
import { emptyDir } from "./home.ts";

/** The release every made-up host starts on. */
export const FROM = "v0.1.0";
/** The release its updates are to. */
export const TAG = "v0.2.0";
export const SHA = "1234567890abcdef1234567890abcdef12345678";

/** A host as `deploy/install.sh` leaves it, on `FROM`, with a real home that has no database yet. */
export function host(): Paths {
  const paths = pathsOf(emptyDir());
  createHome(paths.home, {
    soul: "You are Bumbo, a made-up voice.\n",
    settings: { danielUserId: DANIEL, releaseRepo: REPO },
  });
  mkdirSync(join(paths.releases, FROM), { recursive: true });
  symlinkSync(join(paths.releases, FROM), paths.current);
  mkdirSync(paths.state, { mode: 0o700 });
  return paths;
}

/** The supervisor finished its switch: the host now runs `tag`. */
export function runs(paths: Paths, tag: string): void {
  mkdirSync(join(paths.releases, tag), { recursive: true });
  point(paths.current, tag);
}

let updates = 0;

/** Writes the file of an update to `TAG` begun on `FROM`, a new one each time unless `updateId` says. */
export function updateIs(paths: Paths, change: Partial<Update> = {}): Update {
  updates += 1;
  const update = {
    ...freshUpdate({
      tag: TAG,
      commit: SHA,
      from: FROM,
      skipModelCheck: false,
      updateId: `update-${updates}`,
      attemptId: `attempt-${updates}`,
      at: new Date("2026-03-02T08:00:00Z"),
    }),
    ...change,
  };
  writeUpdate(paths.state, update);
  return update;
}

export interface FakeUnits {
  /** The tags whose unit systemd has loaded. */
  loaded: Set<string>;
  /** Every unit a call started, in order. */
  started: { tag: string; from: string }[];
  /** How many of the next starts fail. */
  failing: number;
  service: ServiceController;
}

/** The supervisor units of a made-up systemd, which starts one unless told to fail. */
export function fakeUnits(): FakeUnits {
  const units: FakeUnits = {
    /** The tags whose unit systemd has loaded. */
    loaded: new Set<string>(),
    started: [],
    failing: 0,
    service: {
      active: async () => true,
      start: async () => {},
      stop: async () => {},
      restart: async () => {},
      kill: async () => {},
      unitLoaded: async (tag) => units.loaded.has(tag),
      startUnit: async (tag, from) => {
        if (units.failing > 0) {
          units.failing -= 1;
          throw new Error("systemd-run --user exited 1: no bus");
        }
        // As `systemd-run` refuses a unit that exists.
        if (units.loaded.has(tag)) {
          throw new Error(`systemd-run --user exited 1: Unit bumbo-update-${tag}.service exists`);
        }
        units.loaded.add(tag);
        units.started.push({ tag, from });
      },
      ended: async () => {},
    },
  };
  return units;
}

export interface Planted {
  tag?: string;
  state: string;
  tries?: number | null;
  /** The update that wrote the row, which was reported. */
  updateId?: string | null;
  /** The card of the release, open, or one that is not there any more. */
  card?: { kind: "update" | "update-failed" | "needs-install"; ref: MessageRef } | "gone";
}

/** Writes a row of `releases` into a home whose Bumbo is closed, as an earlier one left it. */
export function plant(
  { home }: Pick<Paths, "home">,
  { tag = TAG, state, tries = null, updateId = null, card }: Planted,
): void {
  const db = new DatabaseSync(join(home, "store", "bumbo.db"));
  const at = "2026-03-02T00:30:00.000Z";
  let cardId: number | bigint | null = null;
  if (card === "gone") cardId = 99;
  else if (card) {
    const added = db
      .prepare(
        "INSERT INTO cards (kind, subject, channel_id, message_id, state, created_at) VALUES (?, ?, ?, ?, 'open', ?)",
      )
      .run(card.kind, tag, card.ref.channelId, card.ref.messageId, at);
    cardId = added.lastInsertRowid;
  }
  db.prepare(
    `INSERT INTO releases (tag, commit_sha, state, card_id, update_id, reported_update_id, tries, at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(tag, SHA, state, cardId, updateId, updateId, tries, at);
  db.close();
}

/** The `releases` and `cards` rows of a home whose Bumbo is closed, oldest first. */
export function recorded(home: string) {
  const db = new DatabaseSync(join(home, "store", "bumbo.db"), { readOnly: true });
  const releases = db
    .prepare("SELECT tag, commit_sha, state, card_id, reason, tries FROM releases ORDER BY at, tag")
    .all();
  const cards = db
    .prepare("SELECT id, kind, subject, message_id, state FROM cards ORDER BY id")
    .all();
  db.close();
  return { releases: releases.map((row) => ({ ...row })), cards: cards.map((row) => ({ ...row })) };
}
