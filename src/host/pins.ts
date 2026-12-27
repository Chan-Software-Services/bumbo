/**
 * The key in `deploy/pins.json`, beside a version or a tag, that holds the sum of `nodeBuild`'s
 * archive. v0.1.0 reads `sha256` for the Linux x64 one, so that key means it for good.
 */
export const sumKey = (nodeBuild: string): string =>
  nodeBuild === "linux-x64" ? "sha256" : `sha256-${nodeBuild}`;
