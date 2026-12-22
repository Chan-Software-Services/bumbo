import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const MIGRATIONS = "src/store/migrations";

// A release rolled back to still runs on the database a later one migrated: only additions pass.
function refused(sql: string): string[] {
  // Comments and string literals go first, so that neither hides or fakes a word or a `;`.
  const code = sql.replace(/('(?:[^']|'')*')|--[^\n]*|\/\*[\s\S]*?\*\//g, (_, literal) =>
    literal ? "''" : " ",
  );
  return code
    .split(";")
    .map((statement) => statement.trim().replace(/\s+/g, " "))
    .filter((statement) => statement && !additive(statement));
}

function additive(statement: string): boolean {
  if (/\bREFERENCES\b/i.test(statement)) return false;
  if (/^CREATE (TABLE|INDEX) /i.test(statement)) return true;
  if (!/^ALTER TABLE \S+ ADD /i.test(statement)) return false;
  return /\bDEFAULT\b/i.test(statement) || !/\bNOT NULL\b/i.test(statement);
}

describe("the migrations", () => {
  const names = readdirSync(MIGRATIONS);

  it("are numbered from 1 without a gap, as `schema_version` counts them", () => {
    expect(names.sort().map((name) => Number(name.split("-")[0]))).toEqual(
      names.map((_, index) => index + 1),
    );
    expect(names.every((name) => name.endsWith(".sql"))).toBe(true);
  });

  it.each(names)("%s only adds", (name) => {
    expect(refused(readFileSync(join(MIGRATIONS, name), "utf8"))).toEqual([]);
  });

  it.each([
    "DROP TABLE cards",
    "ALTER TABLE cards RENAME TO old",
    "ALTER TABLE cards DROP COLUMN answer",
    "ALTER TABLE cards ADD COLUMN note TEXT NOT NULL",
    "CREATE UNIQUE INDEX cards_message ON cards (message_id)",
    "CREATE TRIGGER t AFTER INSERT ON cards BEGIN SELECT 1",
    "UPDATE meta SET value = '1'",
    "PRAGMA foreign_keys = ON",
    "CREATE TABLE a (card INTEGER REFERENCES cards (id))",
    "ALTER TABLE turns ADD COLUMN card INTEGER REFERENCES cards",
  ])("would refuse %s", (statement) => {
    expect(refused(`${statement};`)).toHaveLength(1);
  });

  it.each([
    "CREATE TABLE a (b TEXT NOT NULL, c TEXT UNIQUE) -- DROP TABLE a",
    "CREATE INDEX a_b ON a (b)",
    "ALTER TABLE a ADD COLUMN d TEXT",
    "ALTER TABLE a ADD d TEXT NOT NULL DEFAULT 'x; DROP TABLE a'",
  ])("would accept %s", (statement) => {
    expect(refused(`${statement};`)).toEqual([]);
  });
});

// A column that a later release adds must not move the values of an earlier release's INSERT.
function unnamed(text: string): string[] {
  const inserts = text.matchAll(
    /\b(?:insert(?:\s+or\s+\w+)?|replace)\s+into\b(\s+[^\s(]+\s*\()?/gi,
  );
  return [...inserts].filter((found) => !found[1]).map((found) => found[0]);
}

describe("every INSERT", () => {
  it("in src/ names its columns", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((name) =>
      /\.(ts|sql)$/.test(name),
    );
    expect(files).toContain("store/store.ts");
    expect(files.flatMap((name) => unnamed(readFileSync(join("src", name), "utf8")))).toEqual([]);
  });

  it("would be caught without them", () => {
    expect(unnamed("INSERT INTO meta VALUES (?, ?)")).toHaveLength(1);
    expect(unnamed("insert or replace into meta\n  select * from old")).toHaveLength(1);
    expect(unnamed("REPLACE INTO meta VALUES (1)")).toHaveLength(1);
    expect(unnamed("INSERT INTO meta (key, value) VALUES (?, ?)")).toEqual([]);
  });
});
