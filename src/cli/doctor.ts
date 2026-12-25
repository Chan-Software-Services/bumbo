// `bumbo doctor`: whether the host is as the install leaves it. It reads, and changes nothing.
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { releaseRoot } from "../engine/release.ts";
import type { Paths } from "./paths.ts";

const UNIT = "bumbo.service";
const ANSWER_LIMIT_MS = 10_000;

/** What is wrong, or nothing. */
type Fault = string | undefined;

interface Check {
  /** Said after `ok`. */
  passed: string;
  /** Said after `FAIL`, before the fault. */
  failed: string;
  fault: Fault;
}

interface Ran {
  stdout: string;
  /** Why there is no answer to read, when there is none. */
  fault: Fault;
}

function ran(command: string, args: string[], name = command): Ran {
  const { error, status, stdout, stderr } = spawnSync(command, args, {
    encoding: "utf8",
    timeout: ANSWER_LIMIT_MS,
  });
  if (error) {
    return { stdout: "", fault: `${name} did not run: ${(error as NodeJS.ErrnoException).code}` };
  }
  if (status !== 0) {
    return { stdout, fault: stderr.trim().split("\n")[0] || `${name} exited ${status}` };
  }
  return { stdout, fault: undefined };
}

/** The Node the wrapper runs a command with when `BUMBO_NODE` names no other: the one `.nvmrc` pins. */
function pinnedNode({ runtime }: Paths): Check {
  const pinned = readFileSync(join(releaseRoot(), ".nvmrc"), "utf8").trim();
  const node = join(runtime, `node-v${pinned}-linux-x64/bin/node`);
  const { stdout, fault } = ran(node, ["--version"], node);
  const said = stdout.trim();
  return {
    passed: `Node ${pinned} runs`,
    failed: `Node ${pinned} does not run`,
    fault: fault ?? (said === `v${pinned}` ? undefined : `${node} says ${said}`),
  };
}

/** The bus of the user's own systemd, which the service is started, stopped and updated through. */
function userBus(): Check {
  return {
    passed: "The user bus answers",
    failed: "The user bus does not answer",
    fault: ran("systemctl", ["--user", "show-environment"]).fault,
  };
}

/**
 * The service's unit. How the service is right now is said and is never a fault: one that cannot
 * start is left to its unit's restarts, and is not running while it is installed or updated.
 */
function unit(): Check {
  const properties = "LoadState,UnitFileState,ActiveState,SubState";
  const { stdout, fault } = ran("systemctl", ["--user", "show", UNIT, "-p", properties]);
  if (fault) return { passed: "", failed: `${UNIT} could not be asked about`, fault };
  const is = Object.fromEntries(stdout.split("\n").map((line) => line.split("=", 2)));
  if (is.LoadState !== "loaded") {
    return { passed: "", failed: `${UNIT} is not loaded`, fault: is.LoadState || "no answer" };
  }
  return {
    passed: `${UNIT} is loaded and enabled (${is.ActiveState}, ${is.SubState})`,
    failed: `${UNIT} is not enabled`,
    fault: is.UnitFileState === "enabled" ? undefined : is.UnitFileState || "no answer",
  };
}

/** That only the `bumbo` user reaches `path`. */
function mode(path: string, wanted: number): Check {
  const octal = (bits: number) => bits.toString(8);
  const found = statSync(path, { throwIfNoEntry: false });
  if (!found) return { passed: "", failed: `${path} is missing`, fault: "" };
  const has = found.mode & 0o777;
  return {
    passed: `${path} has mode ${octal(wanted)}`,
    failed: `${path} has mode ${octal(has)}, not ${octal(wanted)}`,
    fault: has === wanted ? undefined : "",
  };
}

/** Says one line for each check, and returns the exit status: 1 when any of them failed. */
export function doctor(paths: Paths, out: (line: string) => void): number {
  const checks = [
    pinnedNode(paths),
    userBus(),
    unit(),
    mode(paths.root, 0o700),
    mode(paths.secrets, 0o600),
    mode(paths.state, 0o700),
  ];
  for (const { passed, failed, fault } of checks) {
    if (fault === undefined) out(`ok    ${passed}`);
    else out(`FAIL  ${fault ? `${failed}: ${fault}` : failed}`);
  }
  return checks.some(({ fault }) => fault !== undefined) ? 1 : 0;
}
