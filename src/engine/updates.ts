// The engine's side of updates: the release check and the update it begins, the presses on a
// release's card, and `update.json` followed into `releases` and reported. `releases` follows
// `update.json`, never the other way.
import { readFileSync } from "node:fs";
import { type ButtonId, type ReleaseAction, writeId } from "../brief/ids.ts";
import type { Button, Door, DoorEvent, MessageRef, Respond } from "../door/port.ts";
import type { Home } from "../home/home.ts";
import type { ServiceController } from "../host/port.ts";
import type { Store } from "../store/store.ts";
import { cardKind, cardState, releaseState } from "../store/values.ts";
import { beginUpdate } from "../updater/begin.ts";
import type { GitHubApi } from "../updater/github.ts";
import { needsInstall } from "../updater/host-files.ts";
import { linked, MINUTE, said } from "../updater/start.ts";
import { startUnlessLoaded } from "../updater/unit.ts";
import {
  readUpdate,
  type SelfCheckFile,
  SLEPT,
  type Step,
  selfCheckFile,
  type Update,
} from "../updater/update.ts";
import type { Log } from "./activity.ts";
import { overslept, whileAwake } from "./awake.ts";
import { type Board, OPEN_RELEASE_CARDS } from "./board.ts";
import type { Clock } from "./clock.ts";
import type { Pinger } from "./ping.ts";
import { queue } from "./queue.ts";
import { compareTags, isVersion, type Release } from "./release.ts";

/** The awake minutes before the first release check and between two. */
const CHECK = { first: 10, every: 30 };
/** The `tries` of a release that Bumbo does not begin by itself again. */
const GIVEN_UP = 3;
const isGivenUp = (tries: number | null) => tries === null || tries >= GIVEN_UP;
const FOLLOW_EVERY = MINUTE;
const READ_EVERY = 5000;
/** How far back a card that the store lost is looked for. */
const LOOK_BACK = 50;

const ALREADY = "Already updating.";
const OUT_OF_DATE = "This card is out of date.";

type Press = Extract<DoorEvent, { kind: "button" }>;
type ReleasePress = Extract<ButtonId, { of: "release" }>;

const button = (
  action: ReleaseAction,
  tag: string,
  label: string,
  style: Button["style"],
): Button => ({
  kind: "button",
  customId: writeId({ of: "release", action, tag }),
  label,
  style,
});

/** What a `cards` row has to give for a `Card`. */
const CARD_COLUMNS = "id, kind, state, channel_id, message_id";
/** The `meta` key of the id of the update that was told of as standing still. */
const STANDS_STILL = "update_stands_still";
/** The awake minutes after which an update that stands still is told of. */
const STILL_FOR = 60;

/** The reason of an update that failed, for the middle of a sentence. */
const asClause = (reason: string | null) => (reason ?? "no reason was given").replace(/\.+$/, "");

/**
 * Whether an update failed through no fault of its release's, which may then be tried again: the
 * release never ran, or the host slept while it started.
 */
const isBlameless = ({ stop, db, reason }: Update): boolean =>
  stop === null &&
  (db === "untouched" || (db === "restored" && reason !== null && reason.includes(SLEPT)));

const updating = (tag: string) => `Updating to ${tag}…`;

/** The steps of an update during which the service should be down. */
const DOWN = new Set<Step>([
  "3-stop",
  "3-copy",
  "3-switch",
  "5-stop",
  "5-copy",
  "5-checkpoint",
  "5-clear",
  "5-swap",
  "5-link",
]);

function hasServiceDown(update: Update | undefined): update is Update {
  return update?.state === "running" && DOWN.has(update.step);
}

/** `update.json` as it reads, or `otherwise` when it cannot be read, which is logged. */
function readOr(state: string, otherwise: Update | undefined): Update | undefined {
  try {
    return readUpdate(state);
  } catch (error) {
    console.error(`Could not read update.json: ${said(error)}`);
    return otherwise;
  }
}

function failedToStart(tag: string, error: unknown): void {
  console.error(`Could not start the supervisor of the update to ${tag}: ${said(error)}`);
}

export interface UpdateWait {
  /** Settles when the update has left the steps that have the service down. */
  over: Promise<void>;
  close(): void;
}

/**
 * Waits out an update that has the service down, when `update.json` says there is one: it reads
 * `update.json` every 5 seconds and, at each read, starts the supervisor unit when it is not
 * loaded. Returns undefined when no such update runs, and touches neither the database nor the door.
 */
export function waitOutUpdate({
  state,
  service,
  clock,
}: {
  state: string;
  service: ServiceController;
  clock: Clock;
}): UpdateWait | undefined {
  const first = readOr(state, undefined);
  if (!hasServiceDown(first)) return undefined;
  console.log(`Waiting for the update to ${first.tag}, which has the service down.`);
  let closed = false;
  let cancel: (() => void) | undefined;
  const over = new Promise<void>((resolve) => {
    async function keep(update: Update): Promise<void> {
      await startUnlessLoaded(service, clock, update).catch((error: unknown) =>
        failedToStart(update.tag, error),
      );
      if (closed) return;
      cancel = clock.after(READ_EVERY, async () => {
        // One that cannot be read is being written, or is for Daniel to see: the wait goes on.
        const next = readOr(state, update);
        if (hasServiceDown(next)) return keep(next);
        resolve();
      });
    }
    void keep(first);
  });
  return {
    over,
    close: () => {
      closed = true;
      cancel?.();
    },
  };
}

interface ReleaseRow {
  tag: string;
  commit: string;
  state: ReturnType<typeof releaseState>;
  cardId: number | null;
  reason: string | null;
  updateId: string | null;
  reported: string | null;
  tries: number | null;
}

interface Card {
  id: number;
  kind: ReturnType<typeof cardKind>;
  state: ReturnType<typeof cardState>;
  ref: MessageRef;
}

/** What the engine knows of the host an update would be made on. */
export interface UpdateHost {
  /** The paths in a release that only the install puts on the host. */
  installFiles: string[];
  /** Why no update can be made on the host, in the words of `bumbo doctor`; asked anew each time. */
  fault(): string | undefined;
}

export interface UpdatesDeps {
  store: Store;
  home: Home;
  door: Door;
  clock: Clock;
  log: Log;
  /** Tells the outcome of an update, or throws. */
  report: Log;
  pings: Pinger;
  board: Board;
  /** The directory `update.json` and the update lock are in. */
  state: string;
  /** The link that names the current release. */
  current: string;
  /** The release this engine is, which is the current one where no link says so. */
  release: Release;
  service: ServiceController;
  /** Where the repository the settings name publishes its releases. */
  github: (repo: string) => GitHubApi;
  host: UpdateHost;
}

type RecentPosts = Awaited<ReturnType<Door["recentOwnPosts"]>>;

export function updates(deps: UpdatesDeps) {
  const { store, home, door, clock, log, report, pings, board, state, service, github, host } =
    deps;
  const { db } = store;
  // Everything that reads the rows and then writes them or the door, one at a time.
  const inTurn = queue();
  // A ping's words without its mention, whoever's it is: the settings may name another user by now.
  const { unmentioned } = door.traits;
  const stop = new AbortController();
  let closed = false;
  let cancelFollow: (() => void) | undefined;
  let cancelCheck: (() => void) | undefined;
  /** Whether a check since the start has asked for the host's fault, and said it. */
  let faultSaid = false;
  /** The held release that the last check found nothing to hold any more. */
  let foundClear: string | undefined;
  /** The running update as the last look found it, and how many awake minutes it had stood so. */
  let standing: { updateId: string; at: string; minutes: number } | undefined;

  const stamp = () => clock.now().toISOString();
  const current = () => linked(deps.current) ?? deps.release.tag;

  function rowOf(tag: string): ReleaseRow | undefined {
    const row = db
      .prepare(
        "SELECT tag, commit_sha, state, card_id, reason, update_id, reported_update_id, tries FROM releases WHERE tag = ?",
      )
      .get(tag);
    if (!row) return undefined;
    return {
      tag,
      commit: String(row.commit_sha),
      state: releaseState(row.state),
      cardId: row.card_id === null ? null : Number(row.card_id),
      reason: row.reason === null ? null : String(row.reason),
      updateId: row.update_id === null ? null : String(row.update_id),
      reported: row.reported_update_id === null ? null : String(row.reported_update_id),
      tries: row.tries === null ? null : Number(row.tries),
    };
  }

  const cardOfRow = (row: Record<string, unknown>): Card => ({
    id: Number(row.id),
    kind: cardKind(row.kind),
    state: cardState(row.state),
    ref: { channelId: String(row.channel_id), messageId: String(row.message_id) },
  });

  /** The card of a release, which a restore of the database may have left without its row. */
  function cardOf(row: ReleaseRow | undefined): Card | undefined {
    if (row === undefined || row.cardId === null) return undefined;
    const card = db.prepare(`SELECT ${CARD_COLUMNS} FROM cards WHERE id = ?`).get(row.cardId);
    return card && cardOfRow(card);
  }

  /** The highest of the current release and every release there is a row for. */
  function highest(): string {
    const tags = db.prepare("SELECT tag FROM releases").all();
    return tags.map((row) => String(row.tag)).reduce(higher, current());
  }

  const higher = (a: string, b: string) => (compareTags(b, a) > 0 ? b : a);

  const pageOf = (tag: string) =>
    `https://github.com/${home.settings.releaseRepo}/releases/tag/${tag}`;

  /** What the card of a release that an older Bumbo offered says. */
  const offerWords = (tag: string, commit: string) =>
    `Release ${tag} is ready (commit ${commit.slice(0, 7)}).\n${pageOf(tag)}`;

  /** What a failed update's card says, its last sentence by where the `current` link points now. */
  function failureWords(tag: string, reason: string | null): string {
    const now = current();
    const on =
      now === tag ? `Running ${tag}, whose update failed; run bumbo doctor.` : `Still on ${now}.`;
    return `Update to ${tag} failed: ${asClause(reason)}. ${on}`;
  }

  /** What the card of a release that is held says: by a fault of the host, or else by its files. */
  function heldWords(tag: string, fault: string | null): string {
    const why =
      fault === null
        ? `Release ${tag} does not go in by itself: it changes files that only the install may write.`
        : `Release ${tag} waits, since no update can be made on this host: ${asClause(fault)}.`;
    return [
      `${why} Still on ${current()}.`,
      "To install it, run these in a terminal of the machine that Bumbo is on:",
      "```",
      `git clone --branch ${tag} --depth 1 https://github.com/${home.settings.releaseRepo}.git bumbo-${tag}`,
      `cd bumbo-${tag}`,
      "sudo ./deploy/install.sh",
      "```",
    ].join("\n");
  }

  /** What Bumbo last posted in `#needs-you`, the newest first, or nothing when the door will not say. */
  async function recentPosts(): Promise<RecentPosts> {
    try {
      return await door.recentOwnPosts("needsYou", LOOK_BACK);
    } catch (error) {
      console.error(`Could not read back #needs-you: ${said(error)}`);
      return [];
    }
  }

  /**
   * The words an open card has: as `recent` shows them, since a failure and a held release's card
   * name the release that ran when they were written, or else as they would be written now.
   */
  function lastWords(card: Card, row: ReleaseRow, recent: RecentPosts): string {
    const post = recent.find(({ ref }) => ref.messageId === card.ref.messageId);
    if (post) return unmentioned(post.text);
    if (card.kind === "needs-install") return heldWords(row.tag, row.reason);
    if (card.kind === "update-failed") return failureWords(row.tag, row.reason);
    return offerWords(row.tag, row.commit);
  }

  function addCard(kind: Card["kind"], tag: string, ref: MessageRef, is: Card["state"]) {
    const added = db
      .prepare(
        "INSERT INTO cards (kind, subject, channel_id, message_id, state, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(kind, tag, ref.channelId, ref.messageId, is, stamp());
    db.prepare("UPDATE releases SET card_id = ? WHERE tag = ?").run(added.lastInsertRowid, tag);
  }

  // The brief counts the open cards.
  async function refreshBoard(): Promise<void> {
    try {
      await board.refresh();
    } catch (error) {
      console.error(`Could not refresh the board: ${said(error)}`);
    }
  }

  function startUnit(update: Update): Promise<void> {
    return startUnlessLoaded(service, clock, update).then(
      () => {},
      (error: unknown) => failedToStart(update.tag, error),
    );
  }

  // The release check, and the update that it begins.

  /** Whether Bumbo installs the release by itself. */
  function isWanted(tag: string): boolean {
    if (compareTags(tag, current()) <= 0 || compareTags(tag, highest()) < 0) return false;
    const row = rowOf(tag);
    if (!row || row.state === "offered" || row.state === "held") return true;
    return row.state === "failed" && !isGivenUp(row.tries);
  }

  /** Tells how the last update ended, or throws. False while one runs, or once this is closed. */
  async function settled(): Promise<boolean> {
    const update = readUpdate(state);
    if (closed || update?.state === "running") return false;
    if (update) await record(update);
    return true;
  }

  async function check(): Promise<void> {
    const clearBefore = foundClear;
    // Whatever ends this check early, or finds the release held, begins the count anew.
    foundClear = undefined;
    // One that cannot be told ends the check: it is told before the next is begun.
    if (!(await inTurn(settled))) return;
    const now = linked(deps.current);
    if (now === undefined || !isVersion(now)) return;
    if (!faultSaid) {
      const fault = host.fault();
      faultSaid = true;
      if (fault !== undefined) {
        await log("host-fault", `No update can be made on this host: ${asClause(fault)}.`);
      }
    }
    const published = github(home.settings.releaseRepo);
    const latest = await published.latest(stop.signal);
    if (!latest || !isWanted(latest.tag)) return;
    const commit = await published.commitOf(latest.tag, stop.signal);
    if (commit === undefined) return;
    const changesInstall = await needsInstall(
      published,
      commit,
      { installFiles: host.installFiles, current: deps.current },
      stop.signal,
    );
    const fault = changesInstall ? undefined : host.fault();
    await inTurn(async () => {
      // Another may have ended since.
      if (!(await settled()) || !isWanted(latest.tag)) return;
      if (changesInstall || fault !== undefined) {
        await hold(latest.tag, commit, fault ?? null);
      } else if (rowOf(latest.tag)?.state === "held" && clearBefore !== latest.tag) {
        // An install that is under way may have mended the half of it.
        foundClear = latest.tag;
      } else {
        await beginByItself(latest.tag, commit);
      }
    });
  }

  const hasRow = ({ messageId }: MessageRef): boolean =>
    db.prepare("SELECT 1 FROM cards WHERE message_id = ?").get(messageId) !== undefined;

  /** Tells Daniel once, on a card, of a release that Bumbo does not begin by itself for now. */
  async function hold(tag: string, commit: string, fault: string | null): Promise<void> {
    const row = rowOf(tag);
    if (row?.state === "held") return;
    const words = heldWords(tag, fault);
    const before = cardOf(row);
    const later = `Release ${tag} needs the install.`;
    // One that was sent, and whose answer was lost, or a crash came before its row was written.
    const sent = (await recentPosts()).find(
      ({ ref, text }) => unmentioned(text) === words && !hasRow(ref),
    );
    // Before the row says so: a release that could not be told of is held anew by the next check.
    const ref = sent?.ref ?? (await pings.card({ text: words }, later));
    db.prepare(
      `INSERT INTO releases (tag, commit_sha, state, reason, at) VALUES (?, ?, 'held', ?, ?)
        ON CONFLICT (tag) DO UPDATE SET commit_sha = excluded.commit_sha, state = 'held',
          reason = excluded.reason, at = excluded.at`,
    ).run(tag, commit, fault, stamp());
    addCard("needs-install", tag, ref, "open");
    if (before?.state === "open") await board.closeCard(before.id, "answered", words, "held");
    await supersede(tag);
    await refreshBoard();
    // One sent in quiet hours mentions nobody, and its ping was not held when its answer was lost.
    if (sent && unmentioned(sent.text) === sent.text) await pings.ping(later);
  }

  async function beginByItself(tag: string, commit: string): Promise<void> {
    const begun = beginUpdate(
      { state, current: deps.current },
      { tag, commit, skipModelCheck: false },
      { waitMs: 0, now: clock.now() },
    );
    if (begun.outcome !== "begun") return;
    const { update } = begun;
    const card = cardOf(writeRow(update));
    // Not waited on: the timer starts it within the minute when this does not.
    void startUnit(update);
    await log("updating", `Updating from ${update.from} to ${tag}.`);
    if (card?.state === "open") {
      await board.closeCard(card.id, "answered", updating(tag), "begun");
    }
    await supersede(tag);
    await refreshBoard();
  }

  /** Closes the open cards of the releases older than `tag`, and says whether there were any. */
  async function supersede(tag: string): Promise<boolean> {
    const open = db
      .prepare(`SELECT ${CARD_COLUMNS}, subject FROM cards WHERE ${OPEN_RELEASE_CARDS}`)
      .all();
    const superseded = open.flatMap((found) => {
      const older = rowOf(String(found.subject));
      return older && compareTags(older.tag, tag) < 0 ? [{ older, card: cardOfRow(found) }] : [];
    });
    const recent = superseded.length > 0 ? await recentPosts() : [];
    for (const { older, card } of superseded) {
      const words = `${lastWords(card, older, recent)} Superseded by ${tag}.`;
      await board.closeCard(card.id, "void", words, "superseded");
    }
    return superseded.length > 0;
  }

  /**
   * Closes the open cards of the releases that are not above the running one, which an install may
   * have put in, and says whether there were any. While an update runs it closes none: the release
   * that starts then may yet go back.
   */
  async function closeBehind(): Promise<boolean> {
    const now = linked(deps.current);
    if (now === undefined || !isVersion(now)) return false;
    if (readUpdate(state)?.state === "running") return false;
    const own = db
      .prepare(`SELECT id FROM cards WHERE ${OPEN_RELEASE_CARDS} AND subject = ?`)
      .all(now);
    for (const { id } of own) {
      await board.closeCard(Number(id), "answered", `Updated to ${now}.`, "checked");
    }
    return (await supersede(now)) || own.length > 0;
  }

  // `update.json`, copied and reported.

  /** Whether the self-check file of the release is of the update that its row is of. */
  function selfChecked({ tag, updateId }: ReleaseRow): boolean {
    // A release that Bumbo begins by itself is newer than the one that runs this code, so its file
    // names its update. One that does not, or names none, is no sign.
    try {
      const check: Partial<SelfCheckFile> = JSON.parse(
        readFileSync(selfCheckFile(state, tag), "utf8"),
      );
      return check.updateId === updateId;
    } catch {
      return false;
    }
  }

  /**
   * The `tries` of a row that is still `installing` though `next` has taken its update's place: that
   * one ended unread, which counts one. A release that may have been in, and left by hand since, is
   * given up on. An update to the same release asks for it again, so then neither sign is looked at.
   */
  function unreadTries(row: ReleaseRow, next: Update): number {
    // The file outlives a way back: only the next update to the same release deletes it.
    const mayHaveBeenIn = next.tag !== row.tag && (row.tag === next.from || selfChecked(row));
    return mayHaveBeenIn ? GIVEN_UP : (row.tries ?? 0) + 1;
  }

  /**
   * Fails each release still `installing` for an update whose end was not read, and counts that end
   * in its `tries`, so that a check may begin it again while it has tries left. Not the release of
   * `update`, nor the current one. Nothing is told of one.
   */
  function countUnread(update: Update): void {
    // The current release's row is for `putRight`.
    const unread = db
      .prepare("SELECT tag FROM releases WHERE state = 'installing' AND tag NOT IN (?, ?)")
      .all(update.tag, current());
    for (const { tag } of unread) {
      const row = rowOf(String(tag)) as ReleaseRow;
      db.prepare("UPDATE releases SET state = 'failed', tries = ?, at = ? WHERE tag = ?").run(
        unreadTries(row, update),
        stamp(),
        row.tag,
      );
    }
  }

  /**
   * The `tries` of the release's row once it holds `update`. A failure is counted as the row turns
   * to `failed`, whether or not it is told then, so that reading it again counts nothing more. The
   * release before may have left one untold and not counted, which reads the same on a row that has
   * a count: it is taken as counted, and may cost one more try.
   */
  function triesWith(update: Update, row: ReleaseRow | undefined): number | null {
    const same = row?.updateId === update.updateId;
    // A row that is still `installing` for another update is of one that ended and was never read.
    const unread = !same && row?.state === "installing";
    const before = unread ? unreadTries(row, update) : (row?.tries ?? null);
    if (update.state !== "failed") return before;
    // One that left its release the current one is given up on too: a way back by hand from it
    // must not have it begun again.
    if (!isBlameless(update) || compareTags(update.tag, current()) <= 0) return GIVEN_UP;
    const counted = same && row?.state === "failed" && before !== null;
    return counted ? before : (before ?? 0) + 1;
  }

  function writeRow(update: Update): ReleaseRow {
    const { tag, commit, reason, updateId } = update;
    const is = update.state === "running" ? "installing" : update.state;
    const row = rowOf(tag);
    const tries = triesWith(update, row);
    if (
      // The tag may have moved since the row was written, and Try again asks for the row's commit.
      row?.commit !== commit ||
      row.state !== is ||
      row.reason !== reason ||
      row.updateId !== updateId ||
      row.tries !== tries
    ) {
      db.prepare(
        `INSERT INTO releases (tag, commit_sha, state, reason, update_id, tries, at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (tag) DO UPDATE SET commit_sha = excluded.commit_sha, state = excluded.state,
            reason = excluded.reason, update_id = excluded.update_id, tries = excluded.tries,
            at = excluded.at`,
      ).run(tag, commit, is, reason, updateId, tries, stamp());
    }
    return rowOf(tag) as ReleaseRow;
  }

  async function reportChecked(row: ReleaseRow, { tag, from }: Update): Promise<void> {
    await report("updated", `Updated from ${from} to ${tag}. ${pageOf(tag)}`);
    const card = cardOf(row);
    if (card) await board.closeCard(card.id, "answered", `Updated to ${tag}.`, "checked");
  }

  /** Reports an update that failed through no fault of the release's, which a later check may begin. */
  async function reportAgain(row: ReleaseRow, { tag, reason }: Update): Promise<void> {
    const words = `The update to ${tag} did not go through: ${asClause(reason)}. Still on ${current()}, and it is tried again by itself.`;
    await report("update-again", words);
    const card = cardOf(row);
    if (card) await board.closeCard(card.id, "answered", words, "again");
  }

  async function reportFailed(row: ReleaseRow, update: Update): Promise<void> {
    const { tag } = update;
    const words = failureWords(tag, update.reason);
    // A release that failed and is still the current one is for `bumbo doctor`, not for a button,
    // and a press for one older than that is refused.
    const buttons =
      compareTags(tag, current()) <= 0
        ? []
        : [
            update.modelOnly
              ? button("anyway", tag, "Install anyway", "danger")
              : button("retry", tag, "Try again", "primary"),
          ];
    const before = cardOf(row);
    const ref = await pings.card({ text: words, components: buttons }, `Update to ${tag} failed.`);
    addCard("update-failed", tag, ref, buttons.length > 0 ? "open" : "answered");
    if (before) await board.closeCard(before.id, "answered", words, "failed");
  }

  /**
   * Settles the rows of other releases whose updates ended unread, then copies `update.json` into its
   * row and reports an update that ended. The row of one that was reported is left alone, since it
   * may have moved on since; the others are settled for a reported update too.
   */
  async function record(update: Update): Promise<void> {
    const { tag, updateId } = update;
    countUnread(update);
    if (rowOf(tag)?.reported === updateId) return;
    const row = writeRow(update);
    if (update.state === "running") return;
    if (update.state === "checked") await reportChecked(row, update);
    else if (isGivenUp(row.tries)) await reportFailed(row, update);
    else await reportAgain(row, update);
    // Only now: a crash before this posts the outcome a second time, and never loses it.
    db.prepare("UPDATE releases SET reported_update_id = ? WHERE tag = ?").run(updateId, tag);
    await closeBehind();
    await refreshBoard();
  }

  /** Counts the awake minutes in which a running update changed nothing, and tells of an hour once. */
  async function watch({ updateId, at, tag, step }: Update, slept: boolean): Promise<void> {
    if (standing?.updateId !== updateId || standing.at !== at) {
      standing = { updateId, at, minutes: 0 };
      return;
    }
    if (!slept) standing.minutes += 1;
    if (standing.minutes < STILL_FOR || store.meta.get(STANDS_STILL) === updateId) return;
    // Told when they end, if it stands still then: a ping that is held is sent whatever came of it.
    if (pings.isQuiet()) return;
    const told = pings.ping(
      `The update to ${tag} has stood at step ${step} for an hour. Running ${current()}. In a terminal, run bumbo doctor, and then bumbo update ${tag}, which follows it to its end.`,
    );
    // The ping is held from here on, whether or not the door takes it now.
    store.meta.set(STANDS_STILL, updateId);
    await told;
  }

  /**
   * What every 60 seconds does, and the start: returns the update whose unit is to be kept running.
   * `slept` is whether the host slept since the look before.
   */
  function follow(slept: boolean): Promise<Update | undefined> {
    // Read in its turn: a press before it may have begun the next update.
    return inTurn(async () => {
      const update = closed ? undefined : readUpdate(state);
      if (!update) return undefined;
      await record(update);
      if (update.state !== "running") return undefined;
      await watch(update, slept).catch((error: unknown) =>
        console.error(`Could not tell that the update stands still: ${said(error)}`),
      );
      return update;
    });
  }

  async function followSafely(slept = false): Promise<Update | undefined> {
    try {
      return await follow(slept);
    } catch (error) {
      console.error(`Could not follow update.json: ${said(error)}`);
      return undefined;
    }
  }

  // A timer of its own, which the wait for the clock does not hold.
  async function keepUnit(update: Update | undefined): Promise<void> {
    if (update && !closed) await startUnit(update);
    if (closed) return;
    const slept = overslept(clock, FOLLOW_EVERY);
    cancelFollow = clock.after(FOLLOW_EVERY, async () => keepUnit(await followSafely(slept())));
  }

  async function checkOn(): Promise<void> {
    try {
      await check();
    } catch (error) {
      if (!closed) console.error(`Could not check for a release: ${said(error)}`);
    }
  }

  /** What a start puts right in `releases`, once `update.json` is recorded. */
  function putRight(): void {
    // A failure that an older Bumbo reported and did not count. While an update runs too: that may
    // be this release's own, whose first start this is, and a press after it must not count from none.
    db.prepare(
      "UPDATE releases SET tries = ? WHERE state = 'failed' AND tries IS NULL AND reported_update_id = update_id",
    ).run(GIVEN_UP);
    const now = linked(deps.current);
    if (now === undefined || !isVersion(now) || readUpdate(state)?.state === "running") return;
    // The release that runs has been in, whatever put it there: after a way back by hand it is not
    // begun again.
    db.prepare(
      `INSERT INTO releases (tag, commit_sha, state, at) VALUES (?, ?, 'checked', ?)
        ON CONFLICT (tag) DO UPDATE SET state = 'checked', at = excluded.at WHERE state <> 'checked'`,
    ).run(now, deps.release.commit, stamp());
  }

  // The presses.

  /** Answers a press, which was deferred before it waited its turn. */
  const tell = (respond: Respond, text: string) => respond.followUp(text);

  const isCardOf = (tag: string, text: string) =>
    [`Release ${tag} is ready (commit `, `Update to ${tag} failed: `].some((start) =>
      unmentioned(text).startsWith(start),
    );

  /**
   * Answers a press that changes nothing, and takes the buttons off the cards of the tag that are
   * out of date: the open one of `row`, when the whole release is, and then every recent message
   * that reads as a card of the tag and is not its open card, since a press says nothing of which
   * message it was on. Those are the cards a restore of the database left without a row, and the
   * ones still owed their edit. A press that is only not the open card's own leaves that card be.
   */
  async function refuse(respond: Respond, words: string, row: ReleaseRow | undefined, tag: string) {
    await tell(respond, words);
    const recent = await recentPosts();
    // The messages that are as they should be: the card this rewrites, and the tag's open card.
    const kept = new Set<string>();
    const card = cardOf(row);
    if (row && card?.state === "open") {
      const rewrite = lastWords(card, row, recent);
      const rewritten = await board.closeCard(card.id, "void", rewrite, "out-of-date");
      if (rewritten) kept.add(card.ref.messageId);
    }
    const asking = cardOf(rowOf(tag));
    if (asking?.state === "open") kept.add(asking.ref.messageId);
    // One message that cannot be rewritten must not leave the others their buttons.
    for (const { ref, text } of recent) {
      if (!kept.has(ref.messageId) && isCardOf(tag, text)) {
        await board.takeButtons(ref, unmentioned(text));
      }
    }
    await refreshBoard();
  }

  async function answer(action: ReleaseAction, tag: string, respond: Respond): Promise<void> {
    const update = readUpdate(state);
    // An update that ended since the last look is reported before a press may begin one over it.
    if (update && update.state !== "running") await record(update);
    const row = rowOf(tag);
    const card = cardOf(row);
    // First of all, so that a press during any update never reads as out of date.
    if (update?.state === "running") return tell(respond, ALREADY);
    const running = `This card is out of date; ${tag} is already running.`;
    const now = current();
    if (tag === now) return refuse(respond, running, row, tag);
    const top = highest();
    if (compareTags(tag, now) <= 0 || compareTags(tag, top) < 0) {
      const newer = top === tag ? now : top;
      return refuse(respond, `This card is out of date; ${newer} is newer.`, row, tag);
    }
    // Buttons of an older Bumbo's cards: this one begins by itself what it wants.
    if (action === "update" || action === "skip") {
      return refuse(respond, OUT_OF_DATE, card?.kind === "update" ? row : undefined, tag);
    }
    if (!row || card?.state !== "open" || card.kind !== "update-failed") {
      return refuse(respond, OUT_OF_DATE, undefined, tag);
    }
    // A button an earlier card left skips no model check: only the failure that offers it does.
    const offersAnyway = update?.tag === tag && update.state === "failed" && update.modelOnly;
    if (action === "anyway" && !offersAnyway) return refuse(respond, OUT_OF_DATE, undefined, tag);
    const fault = host.fault();
    if (fault !== undefined) {
      const why = `An update cannot be made on this host: ${asClause(fault)}.`;
      return tell(respond, `${why} Run the install again, then press once more.`);
    }
    // Under the update lock, tried once and never waited on: the event loop stands still meanwhile.
    const begun = beginUpdate(
      { state, current: deps.current },
      { tag, commit: row.commit, skipModelCheck: action === "anyway" },
      { waitMs: 0, now: clock.now() },
    );
    if (begun.outcome === "held" || begun.outcome === "running") return tell(respond, ALREADY);
    if (begun.outcome === "current") return refuse(respond, running, row, tag);
    db.prepare("UPDATE releases SET state = 'approved', at = ? WHERE tag = ?").run(stamp(), tag);
    // Not waited on: the timer starts it within the minute when this does not.
    void startUnit(begun.update);
    await tell(respond, updating(tag));
    await board.closeCard(card.id, "answered", updating(tag), action);
    await refreshBoard();
  }

  return {
    /**
     * Copies `update.json` into `releases` and reports it when it ended unreported, closes the cards
     * of the releases that are behind, then sets off the two timers and, when an update is running,
     * the start of its supervisor unit, which is not waited on.
     */
    begin: async (): Promise<void> => {
      const update = await followSafely();
      try {
        await inTurn(async () => {
          if (closed) return;
          putRight();
          if (await closeBehind()) await refreshBoard();
        });
      } catch (error) {
        console.error(`Could not put the releases right: ${said(error)}`);
      }
      void keepUnit(update);
      if (!closed) cancelCheck = whileAwake(clock, CHECK, checkOn);
    },
    /** A press on a release's card. */
    press: async ({ respond }: Press, { action, tag }: ReleasePress): Promise<void> => {
      // Before its turn, which may be behind a card being posted: the door waits 3 seconds.
      await respond.defer({ ephemeral: true });
      return inTurn(() =>
        answer(action, tag, respond).catch(async (error) => {
          console.error(`A press on a release's card failed: ${said(error)}`);
          await tell(respond, `That failed: ${said(error)}`);
        }),
      );
    },
    /** Ends the timers and the requests, and waits for what is being written. */
    close: async (): Promise<void> => {
      closed = true;
      cancelFollow?.();
      cancelCheck?.();
      stop.abort();
      await inTurn(async () => {});
    },
  };
}
