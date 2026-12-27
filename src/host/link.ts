import { renameSync, rmSync, symlinkSync } from "node:fs";

/** Points the link at the release, in one rename. */
export function point(link: string, release: string): void {
  const next = `${link}.new`;
  rmSync(next, { force: true });
  symlinkSync(release, next);
  renameSync(next, link);
}
