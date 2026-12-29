// The columns that hold one of a fixed set of values. A later release may have written a value that
// this one does not know, and it is then read as the one under which this release does the least.

function read<const T extends string>(known: readonly T[], safest: NoInfer<T>) {
  return (value: unknown): T => (known.includes(value as T) ? (value as T) : safest);
}

export const cardState = read(["open", "answered", "void"], "void");
export const cardKind = read(
  ["three-day", "update", "update-failed", "needs-install", "note"],
  "note",
);
export const firingState = read(["started", "done", "skipped"], "done");
export const jobState = read(["queued", "running", "done", "failed"], "failed");
export const releaseState = read(
  ["offered", "held", "approved", "installing", "checked", "failed", "declined"],
  "declined",
);
export const turnRole = read(["daniel", "bumbo", "tool"], "tool");
export const turnOrigin = read(["daniel", "code", "outside"], "outside");

/** Who wrote a text: Daniel, Bumbo's code, or anyone else. */
export type Origin = ReturnType<typeof turnOrigin>;
