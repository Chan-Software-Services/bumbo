// A made-up GitHub API on this machine, holding the releases of one made-up repository.
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach } from "vitest";

/** The repository whose releases the made-up API holds. */
export const REPO = "made-up/bumbo";

export interface FakeGitHub {
  /** The address a client is given in place of GitHub's own. */
  url: string;
  /** The paths asked for, in order. */
  asked: string[];
  /** What each request said of itself. */
  headers: Record<string, string | string[] | undefined>[];
  /** Publishes a release under `tag`, at the commit `sha`; the last one published is the latest. */
  publish(tag: string, sha: string): void;
  /** Keeps every answer back until what it returns is called. */
  hold(): () => void;
  /** Answers every request from now on with `status`. */
  answer(status: number): void;
  /** Resolves once a request is waiting for an answer that is kept back. */
  waiting(): Promise<void>;
}

const servers: { closeAllConnections(): void; close(): void }[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

export async function fakeGitHub(): Promise<FakeGitHub> {
  const releases: { tag: string; sha: string }[] = [];
  let status: number | undefined;
  let held: Promise<void> | undefined;
  let arrived = () => {};
  let waiting = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const send = (response: ServerResponse, code: number, body: unknown) => {
    response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
  };
  const answer = (path: string, response: ServerResponse) => {
    if (status) return send(response, status, { message: "made up" });
    const [, rest] = path.split(`/repos/${REPO}/`);
    if (rest === "releases/latest") {
      const latest = releases.at(-1);
      if (!latest) return send(response, 404, { message: "Not Found" });
      // As GitHub has it: the release names the branch it was cut from, never the tag's commit.
      return send(response, 200, {
        tag_name: latest.tag,
        target_commitish: "dev",
        html_url: `https://github.com/${REPO}/releases/tag/${latest.tag}`,
      });
    }
    if (rest?.startsWith("commits/")) {
      const tag = decodeURIComponent(rest.slice("commits/".length));
      const release = releases.find((one) => one.tag === tag);
      if (!release) return send(response, 422, { message: `No commit found for SHA: ${tag}` });
      return send(response, 200, { sha: release.sha, commit: { message: `release ${tag}` } });
    }
    return send(response, 404, { message: "Not Found" });
  };
  const fake: FakeGitHub = {
    url: "",
    asked: [],
    headers: [],
    publish: (tag, sha) => {
      releases.push({ tag, sha });
    },
    hold: () => {
      let release = () => {};
      held = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        held = undefined;
        release();
      };
    },
    answer: (code) => {
      status = code;
    },
    waiting: () => waiting,
  };
  const server = createServer(async (request, response) => {
    const path = request.url ?? "";
    fake.asked.push(path);
    fake.headers.push(request.headers);
    if (held) {
      arrived();
      await held;
      waiting = new Promise<void>((resolve) => {
        arrived = resolve;
      });
    }
    answer(path, response);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}
