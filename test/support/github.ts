// A made-up GitHub API on this machine, holding the releases of one made-up repository.
import { execFileSync } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach } from "vitest";

/** The repository whose releases the made-up API holds. */
export const REPO = "made-up/bumbo";
/** The object of every tag the made-up API holds, each being annotated: never a tag's commit. */
export const TAG_OBJECT = "7a".repeat(20);
/** The head of `dev`, the one branch of the made-up repository: no release's commit. */
export const BRANCH_HEAD = "de".repeat(20);
/** The id of every directory inside a directory that the made-up API lists: never a file's. */
const TREE = "3e".repeat(20);

/** The files of a release by their paths: what is in each, or where it leads when it is a link. */
export type ReleaseFiles = Record<string, string | { link: string }>;

/** git's own id of a file with `text` in it, asked of git itself. */
export const gitId = (text: string): string =>
  execFileSync("git", ["hash-object", "--stdin"], { input: text, encoding: "utf8" }).trim();

export interface FakeGitHub {
  /** The address a client is given in place of GitHub's own. */
  url: string;
  /** The paths asked for, in order. */
  asked: string[];
  /** What each request said of itself. */
  headers: Record<string, string | string[] | undefined>[];
  /**
   * Publishes a release under `tag`, an annotated tag at the commit `sha`, cut from the branch
   * `dev`; the last one published is the latest, and a tag published again has moved to `sha`.
   * `files` are those the API has of it.
   */
  publish(tag: string, sha: string, files?: ReleaseFiles): void;
  /** Keeps every answer back until what it returns is called. */
  hold(): () => void;
  /** Answers every request from now on, or each whose path has `part` in it, with `status`. */
  answer(status: number, part?: string): void;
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

/**
 * What GitHub has at `path` among `files`: one object for a file, a list of what is right inside
 * for a directory, and undefined where there is neither.
 */
function contents(files: ReleaseFiles, path: string) {
  const entry = (at: string) => {
    const file = files[at];
    const kind =
      file === undefined
        ? { type: "dir", sha: TREE }
        : typeof file === "string"
          ? { type: "file", sha: gitId(file) }
          : { type: "symlink", sha: gitId(file.link) };
    return { name: at.split("/").at(-1), path: at, ...kind };
  };
  if (files[path] !== undefined) return entry(path);
  const inside = Object.keys(files)
    .filter((file) => file.startsWith(`${path}/`))
    .map((file) => `${path}/${file.slice(path.length + 1).split("/")[0]}`);
  return inside.length > 0 ? [...new Set(inside)].map(entry) : undefined;
}

export async function fakeGitHub(): Promise<FakeGitHub> {
  const releases: { tag: string; sha: string; files: ReleaseFiles }[] = [];
  let failing: { status: number; part: string } | undefined;
  let held: Promise<void> | undefined;
  let arrived = () => {};
  let waiting = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const send = (response: ServerResponse, code: number, body: unknown) => {
    response.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body));
  };
  const answer = (path: string, response: ServerResponse) => {
    if (failing && path.includes(failing.part)) {
      return send(response, failing.status, { message: "made up" });
    }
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
    if (rest?.startsWith("git/ref/tags/")) {
      const tag = decodeURIComponent(rest.slice("git/ref/tags/".length));
      if (!releases.some((one) => one.tag === tag)) {
        return send(response, 404, { message: "Not Found" });
      }
      // Every tag here is an annotated one: the reference names the tag's object, not its commit.
      return send(response, 200, {
        ref: `refs/tags/${tag}`,
        object: { type: "tag", sha: TAG_OBJECT },
      });
    }
    if (rest?.startsWith("commits/")) {
      // As GitHub has it: a bare name is a tag's or a branch's, and `tags/<name>` a tag's alone.
      const ref = rest.slice("commits/".length);
      const tagged = ref.startsWith("tags/");
      const name = decodeURIComponent(tagged ? ref.slice("tags/".length) : ref);
      const sha =
        releases.find((one) => one.tag === name)?.sha ??
        (!tagged && name === "dev" ? BRANCH_HEAD : undefined);
      if (!sha) return send(response, 422, { message: `No commit found for SHA: ${ref}` });
      return send(response, 200, { sha, commit: { message: `made up` } });
    }
    if (rest?.startsWith("contents/")) {
      const { pathname, searchParams } = new URL(rest.slice("contents/".length), "http://made.up");
      const release = releases.find((one) => one.sha === searchParams.get("ref"));
      const found = contents(release?.files ?? {}, decodeURIComponent(pathname.slice(1)));
      return found ? send(response, 200, found) : send(response, 404, { message: "Not Found" });
    }
    return send(response, 404, { message: "Not Found" });
  };
  const fake: FakeGitHub = {
    url: "",
    asked: [],
    headers: [],
    publish: (tag, sha, files = {}) => {
      const moved = releases.findIndex((release) => release.tag === tag);
      if (moved >= 0) releases.splice(moved, 1);
      releases.push({ tag, sha, files });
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
    answer: (status, part = "") => {
      failing = { status, part };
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
