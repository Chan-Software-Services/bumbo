// `bumbo doctor`: whether the host is as the install leaves it. It reads, and changes nothing.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { releaseRoot } from "../engine/release.ts";
import type { Check, HostSystem } from "../host/port.ts";
import { ran } from "../host/programs.ts";
import type { Paths } from "./paths.ts";

/** The Node the wrapper runs a command with when `BUMBO_NODE` names no other: the one `.nvmrc` pins. */
function pinnedNode({ runtime }: Paths, { nodeBuild }: HostSystem): Check {
  const pinned = readFileSync(join(releaseRoot(), ".nvmrc"), "utf8").trim();
  const node = join(runtime, `node-v${pinned}-${nodeBuild}/bin/node`);
  const { stdout, fault } = ran(node, ["--version"]);
  const said = stdout.trim();
  return {
    passed: `Node ${pinned} runs`,
    failed: `Node ${pinned} does not run`,
    fault: fault ?? (said === `v${pinned}` ? undefined : `${node} says ${said}`),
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
export function doctor(paths: Paths, host: HostSystem, out: (line: string) => void): number {
  const checks = [
    pinnedNode(paths, host),
    ...host.checks(paths),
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
