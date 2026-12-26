// The engine's side of updates: the release check and its card, the presses on a release's card,
// and `update.json` followed into `releases` and reported. `releases` follows `update.json`, never
// the other way.
import { closed as withoutButtons } from "../brief/card.ts";
import { type ButtonId, type ReleaseAction, writeId } from "../brief/ids.ts";
import {
  type Button,
  type Door,
  type DoorEvent,
  MessageGone,
  type MessageRef,
  type Respond,
} from "../door/port.ts";
import type { Home } from "../home/home.ts";
import type { Store } from "../store/store.ts";
import { cardKind, cardState } from "../store/values.ts";
import { beginUpdate } from "../updater/begin.ts";
import type { GitHubApi } from "../updater/github.ts";
import type { ServiceController } from "../updater/port.ts";
import { linked, MINUTE, said } from "../updater/start.ts";
import { startUnlessLoaded } from "../updater/unit.ts";
import { readUpdate, type Step, type Update } from "../updater/update.ts";
import type { Log } from "./activity.ts";
import type { Board } from "./board.ts";
import type { Clock } from "./clock.ts";
import type { Pinger } from "./ping.ts";
import { queue } from "./queue.ts";
import { compareTags, type Release } from "./release.ts";

const CHECK_EVERY = 30 * MINUTE;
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
  cardId: number | null;
  reason: string | null;
  updateId: string | null;
  reported: string | null;
}

interface Card {
  id: number;
  kind: ReturnType<typeof cardKind>;
  state: ReturnType<typeof cardState>;
  ref: MessageRef;
}

export interface UpdatesDeps {
  store: Store;
  home: Home;
  door: Door;
  clock: Clock;
  log: Log;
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
}

type RecentPosts = Awaited<ReturnType<Door["recentOwnPosts"]>>;

/** A message's words without the mention a ping put before them. */
const unpinged = (text: string) => text.replace(/^<@\d+> /, "");

export function updates(deps: UpdatesDeps) {
  const { store, home, door, clock, log, pings, board, state, service, github } = deps;
  const { db } = store;
  // Everything that reads the rows and then writes them or the door, one at a time.
  const inTurn = queue();
  const stop = new AbortController();
  let closed = false;
  let cancelFollow: (() => void) | undefined;
  let cancelCheck: (() => void) | undefined;

  const stamp = () => clock.now().toISOString();
  const current = () => linked(deps.current) ?? deps.release.tag;

  function rowOf(tag: string): ReleaseRow | undefined {
    const row = db
      .prepare(
        "SELECT tag, commit_sha, state, card_id, reason, update_id, reported_update_id FROM releases WHERE tag = ?",
      )
      .get(tag);
    if (!row) return undefined;
    return {
      tag,
      commit: String(row.commit_sha),
      cardId: row.card_id === null ? null : Number(row.card_id),
      reason: row.reason === null ? null : String(row.reason),
      updateId: row.update_id === null ? null : String(row.update_id),
      reported: row.reported_update_id === null ? null : String(row.reported_update_id),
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

  function offerWords(tag: string, commit: string): string {
    const page = `https://github.com/${home.settings.releaseRepo}/releases/tag/${tag}`;
    return `Release ${tag} is ready (commit ${commit.slice(0, 7)}).\n${page}`;
  }

  /** What a failed update's card says, its last sentence by where the `current` link points now. */
  function failureWords(tag: string, reason: string | null): string {
    const why = (reason ?? "no reason was given").replace(/\.+$/, "");
    const now = current();
    const on =
      now === tag ? `Running ${tag}, whose update failed; run bumbo doctor.` : `Still on ${now}.`;
    return `Update to ${tag} failed: ${why}. ${on}`;
  }

  /** What Bumbo last posted in `#needs-you`, the newest first, or nothing when Discord will not say. */
  async function recentPosts(): Promise<RecentPosts> {
    try {
      return await door.recentOwnPosts("needsYou", LOOK_BACK);
    } catch (error) {
      console.error(`Could not read back #needs-you: ${said(error)}`);
      return [];
    }
  }

  /**
   * The words an open card has, which is an offer or a failure: as `recent` shows them, since a
   * failure names the release that ran when it was written, or else as they would be written now.
   */
  function lastWords(card: Card, row: ReleaseRow, recent: RecentPosts): string {
    const post = recent.find(({ ref }) => ref.messageId === card.ref.messageId);
    if (post) return unpinged(post.text);
    return card.kind === "update-failed"
      ? failureWords(row.tag, row.reason)
      : offerWords(row.tag, row.commit);
  }

  function addCard(kind: Card["kind"], tag: string, ref: MessageRef, is: Card["state"]) {
    const added = db
      .prepare(
        "INSERT INTO cards (kind, subject, channel_id, message_id, state, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(kind, tag, ref.channelId, ref.messageId, is, stamp());
    db.prepare("UPDATE releases SET card_id = ? WHERE tag = ?").run(added.lastInsertRowid, tag);
  }

  // No release keeps it as its card, so that no later step edits the message again.
  async function giveUp({ channelId, messageId }: MessageRef): Promise<void> {
    const card = db
      .prepare("SELECT id, subject FROM cards WHERE channel_id = ? AND message_id = ?")
      .get(channelId, messageId);
    if (!card) return;
    db.prepare("UPDATE releases SET card_id = NULL WHERE card_id = ?").run(Number(card.id));
    const release = String(card.subject);
    const line = `Gave up on the card about release ${release}: its message is gone.`;
    await log("gone", line, { release });
  }

  /** Rewrites a message without buttons, and says whether Discord took the rewrite. */
  async function rewrite(ref: MessageRef, words: string): Promise<boolean> {
    try {
      await door.edit(ref, withoutButtons(words));
      return true;
    } catch (error) {
      if (error instanceof MessageGone) await giveUp(ref);
      else console.error(`Could not rewrite a release's card: ${said(error)}`);
      return false;
    }
  }

  /**
   * Closes a card's row, then rewrites the card without buttons, and says whether Discord took the
   * rewrite. The board's sweep does not try the edit again, and the buttons a refused rewrite left
   * come off when the release's update ends and rewrites the card, or at a later press on them that
   * is refused as out of date.
   */
  async function retire(
    card: Card,
    words: string,
    becomes: "answered" | "void",
    answer: string,
  ): Promise<boolean> {
    db.prepare("UPDATE cards SET state = ?, answer = ?, answered_at = ? WHERE id = ?").run(
      becomes,
      answer,
      stamp(),
      card.id,
    );
    return rewrite(card.ref, words);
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

  // The release check.

  /** Above the current release and every release there is a row for, a declined one included. */
  const isOfferable = (tag: string) => compareTags(tag, highest()) > 0;

  async function check(): Promise<void> {
    const published = github(home.settings.releaseRepo);
    const latest = await published.latest(stop.signal);
    if (!latest || !isOfferable(latest.tag)) return;
    const commit = await published.commitOf(latest.tag, stop.signal);
    if (commit === undefined) return;
    await inTurn(async () => {
      if (!closed && isOfferable(latest.tag)) await offer(latest.tag, commit);
    });
  }

  async function offer(tag: string, commit: string): Promise<void> {
    const ref = await door.post("needsYou", {
      text: offerWords(tag, commit),
      components: [
        button("update", tag, "Update", "primary"),
        button("skip", tag, "Not now", "secondary"),
      ],
      suppressEmbeds: true,
    });
    db.prepare("INSERT INTO releases (tag, commit_sha, state, at) VALUES (?, ?, 'offered', ?)").run(
      tag,
      commit,
      stamp(),
    );
    addCard("update", tag, ref, "open");
    const open = db
      .prepare(
        `SELECT ${CARD_COLUMNS}, subject FROM cards WHERE state = 'open' AND kind IN ('update', 'update-failed')`,
      )
      .all();
    const superseded = open.flatMap((found) => {
      const older = rowOf(String(found.subject));
      return older && compareTags(older.tag, tag) < 0 ? [{ older, card: cardOfRow(found) }] : [];
    });
    const recent = superseded.length > 0 ? await recentPosts() : [];
    for (const { older, card } of superseded) {
      const words = `${lastWords(card, older, recent)} Superseded by ${tag}.`;
      await retire(card, words, "void", "superseded");
    }
    await refreshBoard();
  }

  // `update.json`, copied and reported.

  function writeRow(update: Update): ReleaseRow {
    const releaseState = update.state === "running" ? "installing" : update.state;
    const row = db
      .prepare("SELECT commit_sha, state, reason, update_id FROM releases WHERE tag = ?")
      .get(update.tag);
    if (!row) {
      db.prepare(
        "INSERT INTO releases (tag, commit_sha, state, reason, update_id, at) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(update.tag, update.commit, releaseState, update.reason, update.updateId, stamp());
    } else if (
      // The tag may have moved since the row was written, and Try again asks for the row's commit.
      row.commit_sha !== update.commit ||
      row.state !== releaseState ||
      row.reason !== update.reason ||
      row.update_id !== update.updateId
    ) {
      db.prepare(
        "UPDATE releases SET commit_sha = ?, state = ?, reason = ?, update_id = ?, at = ? WHERE tag = ?",
      ).run(update.commit, releaseState, update.reason, update.updateId, stamp(), update.tag);
    }
    return rowOf(update.tag) as ReleaseRow;
  }

  /**
   * Shows `words` as the release's card, which is a new message when it has none to rewrite or
   * Discord would not rewrite the one it has.
   */
  async function show(row: ReleaseRow, words: string, answer: string): Promise<void> {
    const card = cardOf(row);
    if (card && (await retire(card, words, "answered", answer))) return;
    addCard("update", row.tag, await door.post("needsYou", { text: words }), "answered");
  }

  async function reportFailed(row: ReleaseRow, update: Update): Promise<void> {
    const { tag } = update;
    const words = failureWords(tag, update.reason);
    // A release that failed and is still the current one is for `bumbo doctor`, not for a button.
    const buttons =
      current() === tag
        ? []
        : [
            update.modelOnly
              ? button("anyway", tag, "Install anyway", "danger")
              : button("retry", tag, "Try again", "primary"),
          ];
    const before = cardOf(row);
    const ref = await pings.card({ text: words, components: buttons }, `Update to ${tag} failed.`);
    addCard("update-failed", tag, ref, buttons.length > 0 ? "open" : "answered");
    if (before) await retire(before, words, "answered", "failed");
  }

  /** Copies `update.json` into its row, and reports an update that ended and was not yet reported. */
  async function record(update: Update): Promise<void> {
    const row = writeRow(update);
    if (update.state === "running" || row.reported === update.updateId) return;
    if (update.state === "checked") {
      const words = `Updated to ${update.tag}.`;
      await show(row, words, "checked");
      await log("updated", words);
    } else {
      await reportFailed(row, update);
    }
    // Only now: a crash before this posts the outcome a second time, and never loses it.
    db.prepare("UPDATE releases SET reported_update_id = ? WHERE tag = ?").run(
      update.updateId,
      update.tag,
    );
    await refreshBoard();
  }

  /** What every 60 seconds does, and the start: returns the update whose unit is to be kept running. */
  function follow(): Promise<Update | undefined> {
    // Read in its turn: a press before it may have begun the next update.
    return inTurn(async () => {
      const update = closed ? undefined : readUpdate(state);
      if (!update) return undefined;
      await record(update);
      return update.state === "running" ? update : undefined;
    });
  }

  async function followSafely(): Promise<Update | undefined> {
    try {
      return await follow();
    } catch (error) {
      console.error(`Could not follow update.json: ${said(error)}`);
      return undefined;
    }
  }

  // A timer of its own, which the wait for the clock does not hold.
  async function keepUnit(update: Update | undefined): Promise<void> {
    if (update && !closed) await startUnit(update);
    if (!closed)
      cancelFollow = clock.after(FOLLOW_EVERY, async () => keepUnit(await followSafely()));
  }

  async function checkOn(): Promise<void> {
    try {
      await check();
    } catch (error) {
      if (!closed) console.error(`Could not check for a release: ${said(error)}`);
    }
    if (!closed) cancelCheck = clock.after(CHECK_EVERY, checkOn);
  }

  // The presses.

  /** Answers a press, which was deferred before it waited its turn. */
  const tell = (respond: Respond, text: string) => respond.followUp(text);

  const isCardOf = (tag: string, text: string) =>
    [`Release ${tag} is ready (commit `, `Update to ${tag} failed: `].some((start) =>
      unpinged(text).startsWith(start),
    );

  /**
   * Answers a press that changes nothing, and takes the buttons off the cards of the tag that are
   * out of date: the open one of `row`, when the whole release is, and then every recent message
   * that reads as a card of the tag and is not its open card, since a press says nothing of which
   * message it was on. Those are the cards a restore of the database left without a row, and the
   * ones Discord would not rewrite. A press that is only not the open card's own leaves that card be.
   */
  async function refuse(respond: Respond, words: string, row: ReleaseRow | undefined, tag: string) {
    await tell(respond, words);
    const recent = await recentPosts();
    // The messages that are as they should be: the card this rewrites, and the tag's open card.
    const kept = new Set<string>();
    const card = cardOf(row);
    if (row && card?.state === "open") {
      const rewritten = await retire(card, lastWords(card, row, recent), "void", "out-of-date");
      if (rewritten) kept.add(card.ref.messageId);
    }
    const asking = cardOf(rowOf(tag));
    if (asking?.state === "open") kept.add(asking.ref.messageId);
    // One message that cannot be rewritten must not leave the others their buttons.
    for (const { ref, text } of recent) {
      if (!kept.has(ref.messageId) && isCardOf(tag, text)) await rewrite(ref, unpinged(text));
    }
    await refreshBoard();
  }

  async function answer(action: ReleaseAction, tag: string, respond: Respond): Promise<void> {
    const update = readUpdate(state);
    // An update that ended since the last look is reported before a press may begin one over it.
    if (update && update.state !== "running") await record(update);
    const row = rowOf(tag);
    const card = cardOf(row);
    const wanted = action === "update" || action === "skip" ? "update" : "update-failed";
    const asking =
      row && card?.state === "open" && card.kind === wanted ? { row, card } : undefined;
    if (action === "skip") {
      if (update?.state === "running" && update.tag === tag) return tell(respond, ALREADY);
      if (!asking) return refuse(respond, OUT_OF_DATE, undefined, tag);
      db.prepare("UPDATE releases SET state = 'declined', at = ? WHERE tag = ?").run(stamp(), tag);
      await tell(respond, `Not installing ${tag}.`);
      const words = `${offerWords(tag, asking.row.commit)} Not installed.`;
      await retire(asking.card, words, "answered", "skip");
      return refreshBoard();
    }
    // First of all for the other buttons, so that a press of one during any update never reads as out of date.
    if (update?.state === "running") return tell(respond, ALREADY);
    const running = `This card is out of date; ${tag} is already running.`;
    const now = current();
    if (tag === now) return refuse(respond, running, row, tag);
    const top = highest();
    if (compareTags(tag, now) <= 0 || compareTags(tag, top) < 0) {
      const newer = top === tag ? now : top;
      return refuse(respond, `This card is out of date; ${newer} is newer.`, row, tag);
    }
    if (!asking) return refuse(respond, OUT_OF_DATE, undefined, tag);
    // A button an earlier card left skips no model check: only the failure that offers it does.
    const offersAnyway = update?.tag === tag && update.state === "failed" && update.modelOnly;
    if (action === "anyway" && !offersAnyway) return refuse(respond, OUT_OF_DATE, undefined, tag);
    // Under the update lock, tried once and never waited on: the event loop stands still meanwhile.
    const begun = beginUpdate(
      { state, current: deps.current },
      { tag, commit: asking.row.commit, skipModelCheck: action === "anyway" },
      { waitMs: 0, now: clock.now() },
    );
    if (begun.outcome === "held" || begun.outcome === "running") return tell(respond, ALREADY);
    if (begun.outcome === "current") return refuse(respond, running, row, tag);
    db.prepare("UPDATE releases SET state = 'approved', at = ? WHERE tag = ?").run(stamp(), tag);
    // Not waited on: the timer starts it within the minute when this does not.
    void startUnit(begun.update);
    await tell(respond, updating(tag));
    await retire(asking.card, updating(tag), "answered", action);
    await refreshBoard();
  }

  return {
    /**
     * Copies `update.json` into `releases` and reports it when it ended unreported, then sets off
     * the two timers and, when an update is running, the start of its supervisor unit: neither the
     * unit nor the release check is waited on.
     */
    begin: async (): Promise<void> => {
      void keepUnit(await followSafely());
      cancelCheck = clock.after(0, checkOn);
    },
    /** A press on a release's card. */
    press: async ({ respond }: Press, { action, tag }: ReleasePress): Promise<void> => {
      // Before its turn, which may be behind a card being posted: Discord waits 3 seconds.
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
