import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import { type FakeDoor, fakeDoor } from "../../src/door/fake.ts";
import { type Bumbo, type BumboOptions, startBumbo } from "../../src/engine/bumbo.ts";
import { fakeHarness } from "../../src/harness/fake.ts";
import { openHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";
import type { FakeClock } from "./clock.ts";
import { DANIEL } from "./daniel.ts";

const running: Bumbo[] = [];
const doors = new Set<FakeDoor>();

afterEach(async () => {
  for (const bumbo of running.splice(0)) await bumbo.close();
  for (const door of doors) {
    doors.delete(door);
    door.check();
  }
});

/** A Bumbo on the fake door, closed and its door checked when the test ends. */
export async function start(
  homeDir: string,
  clock: FakeClock,
  {
    door = fakeDoor(),
    settings,
    harness = fakeHarness(),
    harnessFactory = () => harness,
    // Directories that are not there, so that the prune finds nothing of anyone's.
    sessions = {
      claudeCode: join(homeDir, "sessions", "claude-code"),
      opencode: join(homeDir, "sessions", "opencode"),
    },
    // One that is not there either: the start finds no turn directory to remove.
    turns = join(homeDir, "turns"),
  }: {
    door?: FakeDoor;
    settings?: BumboOptions["settings"];
    harness?: ReturnType<typeof fakeHarness>;
    harnessFactory?: BumboOptions["harnessFactory"];
    sessions?: BumboOptions["sessions"];
    turns?: BumboOptions["turns"];
  } = {},
) {
  doors.add(door);
  const bumbo = await startBumbo({
    homeDir,
    door,
    harnessFactory,
    clock,
    settings,
    sessions,
    turns,
  });
  running.push(bumbo);
  return { bumbo, door, harness };
}

/**
 * Daniel says `text` in `#chat`, or in a thread, and this waits for the answer. It returns the
 * thread the answer is in.
 */
export async function say(door: FakeDoor, text: string, threadId?: string): Promise<string> {
  const { ref } = await door.raise({ kind: "message", userId: DANIEL, text, threadId });
  if (threadId !== undefined) return threadId;
  const reply = door.calls.findLast(({ name }) => name === "reply");
  if (!ref || !reply) throw new Error(`Nothing answered ${text}`);
  return String(reply.args[0]);
}

/** Puts items on the to-do as of `time`, before any Bumbo runs. */
export function addAt(home: string, time: string, texts: string[]): void {
  openTodo(openHome(home), () => new Date(time)).add(texts);
}

export const texts = (messages: { text: string }[]): string[] => messages.map(({ text }) => text);

/** The activity log of a home whose Bumbo is closed. */
export function activity(home: string) {
  const db = new DatabaseSync(join(home, "store", "bumbo.db"));
  const rows = db.prepare("SELECT at, kind, detail FROM activity ORDER BY id").all();
  db.close();
  return rows.map(({ at, kind, detail }) => ({ at, kind, detail: JSON.parse(String(detail)) }));
}
