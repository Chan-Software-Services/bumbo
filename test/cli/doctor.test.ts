import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main, type Surroundings } from "../../src/cli/main.ts";
import { jobsInPlace } from "../../src/host/macos/launchd.ts";
import { macosHost } from "../../src/host/macos/macos.ts";
import { emptyDir, write } from "../support/home.ts";

const PINNED = readFileSync(fileURLToPath(new URL("../../.nvmrc", import.meta.url)), "utf8").trim();

afterEach(() => {
  vi.unstubAllEnvs();
});

function script(path: string, lines: string[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${["#!/bin/sh", ...lines].join("\n")}\n`);
  chmodSync(path, 0o755);
}

/** Where the host's pinned Node is under `root`. */
function nodeIn(root: string, build = "linux-x64"): string {
  return join(root, `app/runtime/node-v${PINNED}-${build}/bin/node`);
}

/** What the install leaves under the `bumbo` user's home directory, as far as `doctor` looks. */
function installed(build?: string): string {
  const root = emptyDir();
  chmodSync(root, 0o700);
  script(nodeIn(root, build), [`[ "$*" = "--version" ] && echo "v${PINNED}"`]);
  mkdirSync(join(root, ".config/bumbo"), { recursive: true });
  writeFileSync(join(root, ".config/bumbo/secrets.env"), "DISCORD_TOKEN=made-up-token\n", {
    mode: 0o600,
  });
  mkdirSync(join(root, "app/state"), { mode: 0o700 });
  return root;
}

const UNIT = "bumbo.service -p LoadState,UnitFileState,ActiveState,SubState";
const NO_BUS = "Failed to connect to user scope bus via local transport: No such file or directory";

/**
 * A `systemctl` first on the PATH, which answers for the user's manager alone. It says of
 * `bumbo.service` what the test last told it to, and reaches no bus once the test says so.
 */
function stubSystemctl() {
  const dir = emptyDir();
  const unit = (load: string, file: string, active = "inactive", sub = "dead") =>
    write(
      dir,
      "unit",
      `LoadState=${load}\nActiveState=${active}\nSubState=${sub}\nUnitFileState=${file}\n`,
    );
  unit("loaded", "enabled");
  script(join(dir, "systemctl"), [
    'here="$(dirname "$0")"',
    '[ "$1" = "--user" ] || exit 64',
    "shift",
    `[ -e "$here/no-bus" ] && { echo "${NO_BUS}" >&2; exit 1; }`,
    'case "$*" in',
    '  show-environment) echo "LANG=C.UTF-8" ;;',
    `  "show ${UNIT}") cat "$here/unit" ;;`,
    "  *) exit 64 ;;",
    "esac",
  ]);
  vi.stubEnv("PATH", `${dir}:${process.env.PATH}`);
  return { unit, noBus: () => write(dir, "no-bus", "") };
}

/** Runs `bumbo doctor` in `root`. */
async function doctor(root: string, given: Partial<Surroundings> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["doctor"], {
    root,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    ...given,
  });
  expect(err).toEqual([]);
  return { code, out };
}

/** What `doctor` says of a host where everything is right. */
function allRight(root: string): string[] {
  return [
    `ok    Node ${PINNED} runs`,
    "ok    The user bus answers",
    "ok    bumbo.service is loaded and enabled (inactive, dead)",
    `ok    ${root} has mode 700`,
    `ok    ${root}/.config/bumbo/secrets.env has mode 600`,
    `ok    ${root}/app/state has mode 700`,
  ];
}

/** `lines` with the one that starts with `ok    <start>` replaced by `line`. */
function but(lines: string[], start: string, line: string): string[] {
  const at = lines.findIndex((each) => each.startsWith(`ok    ${start}`));
  expect(at).toBeGreaterThanOrEqual(0);
  return lines.with(at, line);
}

describe("bumbo doctor", () => {
  it("says one line for each check and exits 0 when all of them pass", async () => {
    stubSystemctl();
    const root = installed();

    const { code, out } = await doctor(root);

    expect(out).toEqual(allRight(root));
    expect(code).toBe(0);
  });

  it("says how the service is, which is no failure when it is not running", async () => {
    stubSystemctl().unit("loaded", "enabled", "activating", "auto-restart");
    const root = installed();

    const { code, out } = await doctor(root);

    expect(out).toEqual(
      but(
        allRight(root),
        "bumbo.service",
        "ok    bumbo.service is loaded and enabled (activating, auto-restart)",
      ),
    );
    expect(code).toBe(0);
  });

  it("fails when the user bus cannot be reached, with what systemctl said", async () => {
    stubSystemctl().noBus();
    const root = installed();

    const { code, out } = await doctor(root);

    const bus = but(
      allRight(root),
      "The user bus",
      `FAIL  The user bus does not answer: ${NO_BUS}`,
    );
    expect(out).toEqual(
      but(bus, "bumbo.service", `FAIL  bumbo.service could not be asked about: ${NO_BUS}`),
    );
    expect(code).toBe(1);
  });

  it("fails when there is no systemctl to run", async () => {
    const root = installed();
    vi.stubEnv("PATH", emptyDir());

    const { code, out } = await doctor(root);

    const bus = but(
      allRight(root),
      "The user bus",
      "FAIL  The user bus does not answer: systemctl did not run: ENOENT",
    );
    expect(out).toEqual(
      but(
        bus,
        "bumbo.service",
        "FAIL  bumbo.service could not be asked about: systemctl did not run: ENOENT",
      ),
    );
    expect(code).toBe(1);
  });

  it("fails when the unit is missing", async () => {
    stubSystemctl().unit("not-found", "");
    const root = installed();

    const { code, out } = await doctor(root);

    expect(out).toEqual(
      but(allRight(root), "bumbo.service", "FAIL  bumbo.service is not loaded: not-found"),
    );
    expect(code).toBe(1);
  });

  it("fails when the unit is loaded and not enabled", async () => {
    stubSystemctl().unit("loaded", "disabled");
    const root = installed();

    const { code, out } = await doctor(root);

    expect(out).toEqual(
      but(allRight(root), "bumbo.service", "FAIL  bumbo.service is not enabled: disabled"),
    );
    expect(code).toBe(1);
  });

  it("fails when the home directory is open to other users", async () => {
    stubSystemctl();
    const root = installed();
    chmodSync(root, 0o755);

    const { code, out } = await doctor(root);

    expect(out).toEqual(but(allRight(root), `${root} has`, `FAIL  ${root} has mode 755, not 700`));
    expect(code).toBe(1);
  });

  it("fails when secrets.env can be read by other users", async () => {
    stubSystemctl();
    const root = installed();
    const secrets = join(root, ".config/bumbo/secrets.env");
    chmodSync(secrets, 0o644);

    const { code, out } = await doctor(root);

    expect(out).toEqual(but(allRight(root), secrets, `FAIL  ${secrets} has mode 644, not 600`));
    expect(code).toBe(1);
  });

  it("fails when the state directory is missing", async () => {
    stubSystemctl();
    const root = installed();
    rmSync(join(root, "app/state"), { recursive: true });

    const { code, out } = await doctor(root);

    expect(out).toEqual(
      but(allRight(root), `${root}/app/state`, `FAIL  ${root}/app/state is missing`),
    );
    expect(code).toBe(1);
  });

  it("fails when the pinned Node is not there", async () => {
    stubSystemctl();
    const root = installed();
    rmSync(nodeIn(root));

    const { code, out } = await doctor(root);

    expect(out).toEqual(
      but(
        allRight(root),
        "Node",
        `FAIL  Node ${PINNED} does not run: ${nodeIn(root)} did not run: ENOENT`,
      ),
    );
    expect(code).toBe(1);
  });

  it("fails when the Node there is another version", async () => {
    stubSystemctl();
    const root = installed();
    script(nodeIn(root), ['echo "v22.1.0"']);

    const { code, out } = await doctor(root);

    expect(out).toEqual(
      but(
        allRight(root),
        "Node",
        `FAIL  Node ${PINNED} does not run: ${nodeIn(root)} says v22.1.0`,
      ),
    );
    expect(code).toBe(1);
  });
});

describe("bumbo doctor on a Mac", () => {
  const PRINT = "print system/com.chan-software-services.bumbo";

  /**
   * A Mac as the install leaves it, but for its two files being this user's, with a `sudo` and a
   * `launchctl` first on the PATH. `sudo` only ever says what it would allow.
   */
  function mac({ sudo = "exit 0", launchctl = "exit 0", owner = process.getuid?.() } = {}) {
    const bin = emptyDir();
    script(join(bin, "sudo"), ['[ "$1 $2" = "-n -l" ] || exit 64', sudo]);
    script(join(bin, "launchctl"), [`[ "$*" = "${PRINT}" ] || exit 64`, launchctl]);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    const root = installed("darwin-arm64");
    const jobs = ["service", "supervisor"].map((name) => join(root, `${name}.plist`));
    for (const job of jobs) writeFileSync(job, "<plist/>\n", { mode: 0o644 });
    const adapter = macosHost("arm64");
    const host = {
      ...adapter,
      checks: () => [jobsInPlace(jobs, owner), ...adapter.checks().slice(1)],
    };
    return { root, jobs, doctor: () => doctor(root, { host }) };
  }

  const allRightOnMac = (root: string) => [
    `ok    Node ${PINNED} runs`,
    "ok    Bumbo's launchd jobs are in place",
    "ok    Bumbo may start and stop its own jobs",
    "ok    launchd answers (Bumbo is loaded)",
    `ok    ${root} has mode 700`,
    `ok    ${root}/.config/bumbo/secrets.env has mode 600`,
    `ok    ${root}/app/state has mode 700`,
  ];

  it("says one line for each check and exits 0 when all of them pass", async () => {
    const { root, doctor } = mac();

    expect(await doctor()).toEqual({ code: 0, out: allRightOnMac(root) });
  });

  it("says that Bumbo is not loaded, which is no failure", async () => {
    const { root, doctor } = mac({ launchctl: "exit 113" });

    const loaded = "ok    launchd answers (Bumbo is not loaded)";
    expect(await doctor()).toEqual({
      code: 0,
      out: but(allRightOnMac(root), "launchd answers", loaded),
    });
  });

  it.each<[string, (job: string) => void, string]>([
    ["is missing", (job) => rmSync(job), "is missing"],
    [
      "may be written by others",
      (job) => chmodSync(job, 0o664),
      "is not in place: others may write the file there",
    ],
    [
      "is a link",
      (job) => {
        renameSync(job, `${job}.there`);
        symlinkSync(`${job}.there`, job);
      },
      "is not in place: what is there is not a file",
    ],
  ])("fails when the file of a job %s, and says so", async (_, change, wrong) => {
    const { root, jobs, doctor } = mac();
    change(jobs[1] as string);

    const line = `FAIL  Bumbo's launchd job ${jobs[1]} ${wrong}`;
    expect(await doctor()).toEqual({
      code: 1,
      out: but(allRightOnMac(root), "Bumbo's launchd jobs", line),
    });
  });

  it("fails when the file of a job is not root's, and says so", async () => {
    const { root, jobs, doctor } = mac({ owner: (process.getuid?.() as number) + 1 });

    const line = `FAIL  Bumbo's launchd job ${jobs[0]} is not in place: the file there is not root's`;
    expect(await doctor()).toEqual({
      code: 1,
      out: but(allRightOnMac(root), "Bumbo's launchd jobs", line),
    });
  });

  it("fails when sudo does not let Bumbo do one of its five things", async () => {
    const refusal =
      'case "$*" in *SIGKILL*) echo "sudo: a password is required" >&2; exit 1;; esac';
    const { root, doctor } = mac({ sudo: refusal });

    const refused = "FAIL  Bumbo may not start and stop its own jobs: sudo: a password is required";
    expect(await doctor()).toEqual({
      code: 1,
      out: but(allRightOnMac(root), "Bumbo may", refused),
    });
  });

  it("fails when launchd does not answer", async () => {
    const { root, doctor } = mac({ launchctl: 'echo "Input/output error" >&2; exit 5' });

    const silent = "FAIL  launchd does not answer: Input/output error";
    expect(await doctor()).toEqual({
      code: 1,
      out: but(allRightOnMac(root), "launchd answers", silent),
    });
  });

  it("fails when the Node of a Mac is not there", async () => {
    const { root, doctor } = mac();
    const node = nodeIn(root, "darwin-arm64");
    rmSync(node);

    const gone = `FAIL  Node ${PINNED} does not run: ${node} did not run: ENOENT`;
    expect(await doctor()).toEqual({ code: 1, out: but(allRightOnMac(root), "Node", gone) });
  });
});
