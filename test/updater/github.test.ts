import { describe, expect, it } from "vitest";
import { gitHubApi } from "../../src/updater/github.ts";
import { fakeGitHub, REPO } from "../support/github.ts";

const SHA = "a1".repeat(20);

describe("the GitHub API client", () => {
  it("resolves a tag to the commit `/commits/<tag>` names, with no token", async () => {
    const fake = await fakeGitHub();
    fake.publish("v0.3.0", SHA);

    const commit = await gitHubApi(REPO, { api: fake.url }).commitOf("v0.3.0");

    expect(commit).toBe(SHA);
    expect(fake.asked).toEqual([`/repos/${REPO}/commits/v0.3.0`]);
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

    expect(fake.asked).toEqual([`/repos/${REPO}/commits/..%2Fv1%20x`]);
  });

  it("reads the latest release's tag and page, and none where nothing is published", async () => {
    const fake = await fakeGitHub();
    const api = gitHubApi(REPO, { api: fake.url });

    expect(await api.latest()).toBeUndefined();

    fake.publish("v0.2.0", "b2".repeat(20));
    fake.publish("v0.3.0", SHA);

    expect(await api.latest()).toEqual({
      tag: "v0.3.0",
      page: `https://github.com/${REPO}/releases/tag/v0.3.0`,
    });
    expect(fake.asked.at(-1)).toBe(`/repos/${REPO}/releases/latest`);
  });

  it("fails, saying what GitHub answered, when it answers neither", async () => {
    const fake = await fakeGitHub();
    fake.answer(403);
    const api = gitHubApi(REPO, { api: fake.url });

    await expect(api.commitOf("v0.3.0")).rejects.toThrow(
      `GitHub answered 403 to /repos/${REPO}/commits/v0.3.0`,
    );
    await expect(api.latest()).rejects.toThrow(
      `GitHub answered 403 to /repos/${REPO}/releases/latest`,
    );
  });

  it("fails when what GitHub calls a commit is none", async () => {
    const fake = await fakeGitHub();
    fake.publish("v0.3.0", "dev");

    await expect(gitHubApi(REPO, { api: fake.url }).commitOf("v0.3.0")).rejects.toThrow(
      /GitHub's answer to .*commits\/v0\.3\.0 is not as expected/,
    );
  });

  it("gives up on an answer that does not come", async () => {
    const fake = await fakeGitHub();
    fake.hold();

    await expect(
      gitHubApi(REPO, { api: fake.url, timeoutMs: 50 }).commitOf("v0.3.0"),
    ).rejects.toThrow("GitHub did not answer in 0.05 seconds");
  });

  it("fails when GitHub cannot be reached", async () => {
    // Nothing listens on the discard port of this machine.
    const api = gitHubApi(REPO, { api: "http://127.0.0.1:9" });

    await expect(api.commitOf("v0.3.0")).rejects.toThrow(/^GitHub could not be reached: /);
  });
});
