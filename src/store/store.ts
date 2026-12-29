import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS = new URL("./migrations/", import.meta.url);

const SQLITE_BUSY = 5;

/** The home's SQLite state, held by one engine at a time. */
export interface Store {
  readonly db: DatabaseSync;
  /** The single values the engine keeps, by key. */
  readonly meta: Meta;
  close(): void;
}

export interface Meta {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
}

/** Thrown when another process holds the store's lock, which the running service does. */
export class StoreHeld extends Error {
  constructor(options: ErrorOptions) {
    super("Another Bumbo is running on this home.", options);
  }
}

/** Opens and migrates `store/bumbo.db`, and holds its lock until `close`. */
export function openStore(homeDir: string): Store {
  const directory = join(homeDir, "store");
  mkdirSync(directory, { recursive: true });
  // No foreign keys: an older release must be able to write what a newer one's tables refer to.
  const db = new DatabaseSync(join(directory, "bumbo.db"), { enableForeignKeyConstraints: false });
  try {
    // Exclusive before anything is read, so the first write takes the lock and keeps it.
    db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL");
    migrate(db);
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode !== SQLITE_BUSY) throw error;
    throw new StoreHeld({ cause: error });
  }
  return { db, meta: metaOf(db), close: () => db.close() };
}

/** The migrations of this release, numbered from 1 in the order they apply. */
function migrations(): string[] {
  return readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => readFileSync(new URL(name, MIGRATIONS), "utf8"));
}

/** Runs `work` with all that it writes stored, or none of it when it throws. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function migrate(db: DatabaseSync): void {
  const all = migrations();
  // A write transaction even with nothing to apply: it is what takes the lock.
  db.exec("BEGIN IMMEDIATE");
  try {
    const version = schemaVersion(db);
    if (version > all.length) {
      console.log(
        `Database schema ${version} is newer than this release's ${all.length}; ` +
          "running without migrating.",
      );
    } else if (version < all.length) {
      for (const sql of all.slice(version)) db.exec(sql);
      metaOf(db).set("schema_version", String(all.length));
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function schemaVersion(db: DatabaseSync): number {
  const meta = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'meta'");
  if (!meta.get()) return 0;
  return Number(metaOf(db).get("schema_version") ?? 0);
}

// Each call prepares its own statement: the table is not there before the first migration.
function metaOf(db: DatabaseSync): Meta {
  return {
    get: (key) => {
      const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
      return row ? String(row.value) : undefined;
    },
    set: (key, value) => {
      db.prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) " +
          "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(key, value);
    },
    delete: (key) => {
      db.prepare("DELETE FROM meta WHERE key = ?").run(key);
    },
  };
}
