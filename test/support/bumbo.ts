import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import { type FakeDoor, fakeDoor } from "../../src/door/fake.ts";
import { type Bumbo, type BumboOptions, startBumbo } from "../../src/engine/bumbo.ts";
import { openHome } from "../../src/home/home.ts";
import { openTodo } from "../../src/todo/todo.ts";
import type { FakeClock } from "./clock.ts";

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
  { door = fakeDoor(), settings }: { door?: FakeDoor; settings?: BumboOptions["settings"] } = {},
) {
  doors.add(door);
  const harnessFactory = () => undefined;
  const bumbo = await startBumbo({ homeDir, door, harnessFactory, clock, settings });
  running.push(bumbo);
  return { bumbo, door };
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
