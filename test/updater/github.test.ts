import { type AddressInfo, createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { gitHubApi } from "../../src/updater/github.ts";
import { fakeGitHub, REPO } from "../support/github.ts";

const SHA = "a1".repeat(20);

describe("the GitHub API client", () => {
  it("resolves a tag to the commit `/commits/tags/<tag>` names, with no token", async () => {
    const fake = await fakeGitHub();
    fake.publish("v0.3.0", SHA);

    const commit = await gitHubApi(REPO, { api: fake.url }).commitOf("v0.3.0");

    // The made-up API has the tag annotated, with an object of its own, and its release cut from
    // `dev`: only this address follows the tag to its commit.
    expect(commit).toBe(SHA);
    expect(fake.asked).toEqual([`/repos/${REPO}/commits/tags/v0.3.0`]);
    expect(fake.headers[0]).not.toHaveProperty("authorization");
    expect(fake.headers[0]).toMatchObject({ accept: "application/vnd.github+json" });
  });

  it("has no commit for a tag GitHub lacks", async () => {
    const fake = await fakeGitHub();
    fake.publish("v0.3.0", SHA);

    expect(await gitHubApi(REPO, { api: fake.url }).commitOf("v0.9.0")).toBeUndefined();
  });

  it("asks for a tag as one part of the path, whatever is in it", async () => {
    const fake = await fakeGitHub();

    await gitHubApi(REPO, { api: fake.url }).commitOf("../v1 x");

    expect(fake.asked).toEqual([`/repos/${REPO}/commits/tags/..%2Fv1%20x`]);
  });

  it("reads the latest release's tag, and none where nothing is published", async () => {
    const fake = await fakeGitHub();
    const api = gitHubApi(REPO, { api: fake.url });

    expect(await api.latest()).toBeUndefined();

    fake.publish("v0.2.0", "b2".repeat(20));
    fake.publish("v0.3.0", SHA);

    expect(await api.latest()).toEqual({ tag: "v0.3.0" });
    expect(fake.asked.at(-1)).toBe(`/repos/${REPO}/releases/latest`);
  });

  it("reads the files of a directory at a commit, each with git's own id", async () => {
    const fake = await fakeGitHub();
    fake.publish("v0.2.0", "b2".repeat(20), { "deploy/made up/one": "older\n" });
    fake.publish("v0.3.0", SHA, {
      "deploy/made up/one": "hello\n",
      "deploy/made up/two": "",
      "deploy/other": "not asked for\n",
    });

    const files = await gitHubApi(REPO, { api: fake.url }).files("deploy/made up", SHA);

    // The ids that git has for a file of the line `hello`, and for an empty one.
    expect([...files]).toEqual([
      ["deploy/made up/one", "ce013625030ba8dba906f756967f9e9ca394464a"],
      ["deploy/made up/two", "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391"],
    ]);
    expect(fake.asked).toEqual([`/repos/${REPO}/contents/deploy/made%20up?ref=${SHA}`]);
  });

  it("reads one file at a commit", async () => {
    const fake = await fakeGitHub();
    fake.publish("v0.3.0", SHA, { "deploy/one": "hello\n" });

    const files = await gitHubApi(REPO, { api: fake.url }).files("deploy/one", SHA);

    expect([...files]).toEqual([["deploy/one", "ce013625030ba8dba906f756967f9e9ca394464a"]]);
  });

  it("finds no files at a path that the commit lacks", async () => {
    const fake = await fakeGitHub();
    fake.publish("v0.3.0", SHA, { "deploy/one": "hello\n" });

    expect(await gitHubApi(REPO, { api: fake.url }).files("deploy/two", SHA)).toEqual(new Map());
  });

  it("fails to read files, saying what GitHub answered", async () => {
    const fake = await fakeGitHub();
    fake.publish("v0.3.0", SHA, { "deploy/one": "hello\n" });
    fake.answer(403);

    await expect(gitHubApi(REPO, { api: fake.url }).files("deploy/one", SHA)).rejects.toThrow(
      `GitHub answered 403 to /repos/${REPO}/contents/deploy/one?ref=${SHA}`,
    );
  });

  it("fails, saying what GitHub answered, when it answers neither", async () => {
    const fake = await fakeGitHub();
    fake.answer(403);
    const api = gitHubApi(REPO, { api: fake.url });

    await expect(api.commitOf("v0.3.0")).rejects.toThrow(
      `GitHub answered 403 to /repos/${REPO}/commits/tags/v0.3.0`,
    );
    await expect(api.latest()).rejects.toThrow(
      `GitHub answered 403 to /repos/${REPO}/releases/latest`,
    );
  });

  it("fails when what GitHub calls a commit is none", async () => {
    const fake = await fakeGitHub();
    fake.publish("v0.3.0", "dev");

    await expect(gitHubApi(REPO, { api: fake.url }).commitOf("v0.3.0")).rejects.toThrow(
      /GitHub's answer to .*commits\/tags\/v0\.3\.0 is not as expected/,
    );
  });

  it("gives up on an answer that does not come", async () => {
    const fake = await fakeGitHub();
    fake.hold();

    await expect(
      gitHubApi(REPO, { api: fake.url, timeoutMs: 50 }).commitOf("v0.3.0"),
    ).rejects.toThrow("GitHub did not answer in 0.05 seconds");
  });

  it("fails, saying why, when GitHub cannot be reached", async () => {
    const port = await closedPort();
    const api = gitHubApi(REPO, { api: `http://127.0.0.1:${port}` });

    await expect(api.commitOf("v0.3.0")).rejects.toThrow(
      `GitHub could not be reached: connect ECONNREFUSED 127.0.0.1:${port}`,
    );
  });

  it("says why of each address, when it is reached at none of several", async () => {
    // A name with an address or more: where it has several, the failure is one of each.
    const api = gitHubApi(REPO, { api: `http://localhost:${await closedPort()}` });

    await expect(api.commitOf("v0.3.0")).rejects.toThrow(
      /^GitHub could not be reached: connect ECONNREFUSED /,
    );
  });
});

/** A port of this machine that nothing listens on: one that was listened on, and is no more. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
