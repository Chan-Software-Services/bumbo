// GitHub's API as the releases are read from it: with no token, so only what anyone may read.
import { z } from "zod";
import { said } from "./start.ts";

const GITHUB = "https://api.github.com";
const TIMEOUT_MS = 30_000;

const Latest = z.object({ tag_name: z.string().min(1) });
const Sha = z.string().regex(/^[0-9a-f]{40}$/);
const Commit = z.object({ sha: Sha });
const Entry = z.object({ path: z.string().min(1), type: z.string().min(1), sha: Sha });
/** A list for a directory, and one object for a file. */
const Contents = z.union([z.array(Entry), Entry]);

/** Why a request failed: one tried at several addresses failed at each, and says nothing itself. */
const why = (cause: unknown): string =>
  cause instanceof AggregateError ? cause.errors.map(said).join("; ") : said(cause);

/** A release as GitHub has it published. */
export interface PublishedRelease {
  tag: string;
}

/** Each request ends when `signal` aborts, its promise then rejecting. */
export interface GitHubApi {
  /** The latest published release, or undefined when none is published. */
  latest(signal?: AbortSignal): Promise<PublishedRelease | undefined>;
  /**
   * The commit `tag` is at, an annotated tag followed to its commit, or undefined when GitHub has
   * no such tag. Never the release's `target_commitish`, which is usually a branch's name.
   */
  commitOf(tag: string, signal?: AbortSignal): Promise<string | undefined>;
  /**
   * The files at `path` in the tree of `commit`, by their paths, each with git's id of it: those
   * right inside a directory, the one file itself, or none when the commit has nothing there.
   * What is no plain file, such as a directory inside the directory or a link, has its type before
   * its id, so that it equals no file's.
   */
  files(path: string, commit: string, signal?: AbortSignal): Promise<Map<string, string>>;
}

/** The API of the repository `repo`, such as `Chan-Software-Services/bumbo`. */
export function gitHubApi(
  repo: string,
  { api = GITHUB, timeoutMs = TIMEOUT_MS }: { api?: string; timeoutMs?: number } = {},
): GitHubApi {
  /** What GitHub answers to `path`, or undefined when its status is one of `none`. */
  async function get<T>(
    path: string,
    shape: z.ZodType<T>,
    none: number[],
    stop?: AbortSignal,
  ): Promise<T | undefined> {
    const limit = AbortSignal.timeout(timeoutMs);
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(`${api}${path}`, {
        signal: stop ? AbortSignal.any([limit, stop]) : limit,
        headers: {
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "bumbo",
        },
      });
      if (none.includes(response.status)) {
        await response.body?.cancel();
        return undefined;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`GitHub answered ${response.status} to ${path}`);
      }
      body = await response.json();
    } catch (error) {
      if (limit.aborted) throw new Error(`GitHub did not answer in ${timeoutMs / 1000} seconds`);
      if (error instanceof TypeError) {
        throw new Error(`GitHub could not be reached: ${why(error.cause ?? error)}`);
      }
      throw error;
    }
    const read = shape.safeParse(body);
    if (!read.success) throw new Error(`GitHub's answer to ${path} is not as expected`);
    return read.data;
  }

  return {
    async latest(stop) {
      const latest = await get(`/repos/${repo}/releases/latest`, Latest, [404], stop);
      return latest && { tag: latest.tag_name };
    },
    async commitOf(tag, stop) {
      // `tags/`, since a bare name answers for a branch too, and only a tag may be installed.
      // GitHub answers 422 to a name it has no commit for, and 404 to one it cannot read as a name.
      const path = `/repos/${repo}/commits/tags/${encodeURIComponent(tag)}`;
      return (await get(path, Commit, [404, 422], stop))?.sha;
    },
    async files(path, commit, stop) {
      const parts = path.split("/").map(encodeURIComponent).join("/");
      const asked = `/repos/${repo}/contents/${parts}?ref=${commit}`;
      const found = (await get(asked, Contents, [404], stop)) ?? [];
      return new Map(
        [found]
          .flat()
          .map(({ path, type, sha }) => [path, type === "file" ? sha : `${type} ${sha}`]),
      );
    },
  };
}
