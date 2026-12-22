import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS = new URL("./migrations/", import.meta.url);

const SQLITE_BUSY = 5;

/** The home's SQLite state, held by one engine at a time. */
export interface Store {
  readonly db: DatabaseSync;
  close(): void;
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
    throw new Error("Another Bumbo is running on this home.", { cause: error });
  }
  return { db, close: () => db.close() };
}

/** The migrations of this release, numbered from 1 in the order they apply. */
function migrations(): string[] {
  return readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => readFileSync(new URL(name, MIGRATIONS), "utf8"));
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
      db.prepare(
        "INSERT INTO meta (key, value) VALUES ('schema_version', ?) " +
          "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      ).run(String(all.length));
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
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  return row ? Number(row.value) : 0;
}
