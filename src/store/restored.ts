// What an update that went back leaves in the database it restores, for the release that starts on it.

/** The key of the attempt whose database this was put in place of. */
export const RESTORE_MARKER = "restore_marker";
/** The key of the time that the restored database knows nothing of. */
export const RESTORED_WINDOW = "restored_window";

/** From when the copy was made to when it was put back, in which a release ran that is gone. */
export interface RestoredWindow {
  from: Date;
  to: Date;
}

export const windowText = (attempt: string, { from, to }: RestoredWindow): string =>
  JSON.stringify({ attempt, from: from.toISOString(), to: to.toISOString() });

/** The window of `attempt`, or nothing when the text is not one of it. */
export function readWindow(text: string | undefined, attempt: string): RestoredWindow | undefined {
  let read: { attempt?: unknown; from?: unknown; to?: unknown } | null;
  try {
    read = JSON.parse(text ?? "null");
  } catch {
    return undefined;
  }
  if (read?.attempt !== attempt) return undefined;
  const from = new Date(String(read.from));
  const to = new Date(String(read.to));
  // False for a time that is none, too.
  return from <= to ? { from, to } : undefined;
}
