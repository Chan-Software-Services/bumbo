// `deploy/RUNBOOK.md`: what it quotes is what the code prints, and what it gives to run does what it
// says.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { doctor } from "../../src/cli/doctor.ts";
import { main } from "../../src/cli/main.ts";
import { pathsOf } from "../../src/cli/paths.ts";
import type { SelfCheckFile } from "../../src/updater/update.ts";
import { emptyDir } from "../support/home.ts";
import { SERVICE, standInMac } from "../support/mac.ts";
import { uninstall } from "../support/uninstall.ts";
import { fakeUnits } from "../support/updates.ts";

const CHECKOUT = fileURLToPath(new URL("../..", import.meta.url));
const tracked = (path: string) => readFileSync(join(CHECKOUT, path), "utf8");
const RUNBOOK = tracked("deploy/RUNBOOK.md");

/** A section's own text, up to the next heading of its level or a higher one. */
const section = (heading: string): string => {
  const level = heading.indexOf(" ");
  const from = RUNBOOK.split(`\n${heading}\n`)[1];
  if (from === undefined) throw new Error(`the runbook has no "${heading}"`);
  return from.split(new RegExp(`^#{1,${level}} `, "m"))[0] as string;
};
const blocks = (text: string) =>
  [...text.matchAll(/^ *```sh\n([\s\S]*?)^ *```$/gm)].map(([, block]) => block as string);
const spans = (text: string) =>
  [...text.replace(/^ *```[\s\S]*?^ *```$/gm, "").matchAll(/`([^`\n]+)`/g)].map(
    ([, span]) => span as string,
  );

/** The twelve steps of the first run on a Mac, by their numbers. */
const steps = () =>
  new Map(
    [
      ...section("## The first run on a Mac").matchAll(
        /^(\d+)\. ([\s\S]*?)(?=^\d+\. |^\S|$(?![\s\S]))/gm,
      ),
    ].map(([, number, text]) => [Number(number), text as string]),
  );

const lines = (text: string) => text.split("\n").filter((line) => line !== "");

/**
 * Installs on a made-up Mac, twice, and gives what each run printed. The steps are the script's own,
 * and so is what they run as `bumbo`, but for what needs the network, the model or a login.
 */
const installTwice = () => {
  const mac = standInMac();
  const check: SelfCheckFile = {
    tag: "v1.0.0",
    attemptId: "",
    updateId: "",
    door: true,
    model: true,
    probe: "pass",
    detail: "",
    at: "2026-01-01T00:00:00.000Z",
  };
  mac.write("check.json", `${JSON.stringify(check, null, 2)}\n`);
  const setUp = [
    "ci=false name=v1.0.0 archive='' import='' BUMBO=\"$BUMBO_HOME/.local/bin/bumbo\"",
    "node_version=1.2.3 NODE_NAME=node-v1.2.3-darwin-arm64 node_sha256=none",
    'NODE_BIN="$APP/runtime/$NODE_NAME/bin" RELEASE="$APP/releases/$name"',
    'SECRETS="$BUMBO_HOME/.config/bumbo/secrets.env" SETTINGS="$BUMBO_HOME/home/settings/bumbo.json"',
    'OPENCODE_CONFIG="$BUMBO_HOME/.config/opencode/opencode.jsonc"',
    'CHECK="$APP/state/selfcheck-$name.json" CHECK_WAIT_MINUTES=1 answers=()',
    'PLAIN_PATH=$(sed "s|^$MAC/bin:||" <<<"$PATH")',
    'as_bumbo() { (export HOME="$BUMBO_HOME" PATH="$PLAIN_PATH"; "$@"); }',
    `bumbo_node() { mkdir -p "$NODE_BIN"; ln -s '${process.execPath}' "$NODE_BIN/node"; }`,
    `bumbo_release() { cat >/dev/null; mkdir -p "$APP/releases"; ln -s '${CHECKOUT}' "$RELEASE"; }`,
    'bumbo_claude() { if [[ $1 == login ]]; then : >"$MAC/logged-in"; else [[ -e "$MAC/logged-in" ]]; fi; }',
    'run_bumbo() { echo "ok    a made-up check of bumbo $*"; }',
    `sleep() { if [[ -f "$MAC/loaded/${SERVICE}" ]]; then cp "$MAC/check.json" "$CHECK"; fi; }`,
    // Whose a file is and since when Bumbo runs are the made-up Mac's to say.
    'if [[ -e "$CHECK" ]]; then checked() { true; }; fi',
  ];
  const run = () => {
    const { stdout, stderr, status } = mac.run([
      ...setUp,
      "step_user; step_release; step_answers <<<$'a.made-up_token\\n42\\n\\n'",
      "step_home; step_login; step_import; step_start",
    ]);
    // The newline is the one that no typed token shows.
    expect([stderr.trim(), status]).toEqual(["", 0]);
    return lines(stdout);
  };
  return { mac, first: run(), again: run() };
};
let installs: ReturnType<typeof installTwice> | undefined;
/** The two installs, which take seconds, made once for the tests that read them. */
const installed = () => {
  installs ??= installTwice();
  return installs;
};

/** What `bumbo service <word>` prints. */
const service = async (word: string, runs = false) => {
  const out: string[] = [];
  await main(["service", word], {
    root: emptyDir(),
    out: (line) => out.push(line),
    err: (line) => out.push(line),
    service: { ...fakeUnits().service, active: async () => runs },
  });
  return out;
};

/** What `bumbo doctor` prints when its host's own checks pass. */
const doctorLines = () => {
  const out: string[] = [];
  const passed = { passed: "A made-up check passes", failed: "", fault: undefined };
  const host = { ...fakeUnits(), nodeBuild: "none", checks: () => [passed] };
  doctor(pathsOf(emptyDir()), host as unknown as Parameters<typeof doctor>[1], (line) =>
    out.push(line),
  );
  return out;
};

describe("the first run on a Mac", () => {
  /** What Daniel runs, types, or reads in a program that is not Bumbo's. */
  const NOT_PRINTED =
    /^(xcode-select |git clone |cd bumbo$|sudo |--(import|save-home)( |$)|\/bumbo status$|#activity$|status$|start$|remove$|warn$|bumbo doctor$|claude setup-token$)/;

  it("has the twelve steps", () => {
    expect([...steps().keys()]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("quotes at each step only what is printed there", async () => {
    const check = standInMac().run(["check=true", "check_host"]);
    const { mac, first, again } = installed();
    const removed = uninstall(mac.host, ["--delete-home"], { input: "remove\n" });
    expect([removed.stderr, removed.status]).toEqual(["", 0]);
    // What Bumbo posts in `#activity` once its check passed is held by the tests of its start.
    expect(tracked("src/engine/selfcheck.ts")).toContain('"Self-check passed."');

    const printed: Record<number, string[]> = {
      3: lines(check.stdout),
      4: first,
      5: first,
      6: [...first, "Self-check passed."],
      7: doctorLines(),
      8: [...(await service("stop")), ...(await service("status")), ...(await service("start"))],
      9: again,
      12: lines(removed.stdout),
    };
    const unprinted = [...steps()].flatMap(([number, text]) =>
      spans(text)
        .filter((span) => !NOT_PRINTED.test(span))
        .filter(
          (span) =>
            !(printed[number] ?? [])
              .map((line) => line.trim().replace(/,$/, ""))
              .some((line) => line.startsWith(span) || line.endsWith(span)),
        )
        .map((span) => `${number}: ${span}`),
    );
    expect(unprinted).toEqual([]);

    // The words around the quotes: every line of the check is `ok`, one of them may be `warn`, and
    // the second install says of each step that it had nothing to do.
    expect(lines(check.stdout).slice(0, -1)).toSatisfy((all: string[]) =>
      all.every((line) => line.startsWith("ok ")),
    );
    const noClock = standInMac().run(["check=true", "check_host"], { sntp_says: "" });
    expect(lines(noClock.stdout).filter((line) => line.startsWith("warn "))).toEqual([
      expect.stringContaining("time server"),
    ]);
    const numbered = again.filter((line) => /^\d\. /.test(line));
    expect(numbered).toHaveLength(7);
    for (const line of numbered) expect(line).toMatch(/: (already done|skipped without --import)$/);
    expect(first.filter((line) => /^\d\. /.test(line))).toHaveLength(7);
  });

  it("has every question of the scripts at the step where it is asked", () => {
    const questions = [
      "deploy/install.sh",
      "deploy/uninstall.sh",
      "deploy/shared.sh",
      "deploy/host/darwin.sh",
    ].flatMap((path) => {
      const script = tracked(path);
      const asked = [...script.matchAll(/read -\w+ -p (['"])(.*?)\1|printf '([^'\\]+: )'$/gm)].map(
        ([, , prompt, printed]) => (prompt ?? printed)?.trim(),
      );
      // No `read` asks without words that are found here; a loop's reads the script's own lines.
      const reads = lines(script).filter((line) => /^(?!.*while IFS= ).*\bread -/.test(line));
      expect(asked, path).toHaveLength(reads.length);
      return asked;
    });
    expect(questions).toEqual([
      "$TOKEN_PROMPT",
      "$USER_ID_PROMPT",
      "Zone (default Asia/Taipei):",
      "Type remove and press Enter to go on:",
    ]);
    expect(steps().get(4)).toContain("it asks for the bot token, your user id and your zone");
    expect(steps().get(5)).toContain("paste the code back");
    expect(steps().get(12)).toContain("a question: type `remove` and press Enter");
  });
});

describe("the install's section", () => {
  it("says of each step what it prints, on either system", () => {
    const mac = installed()
      .first.filter((line) => /^\d\. /.test(line))
      .map((line) => line.replace("1.2.3", "<version>").replace("v1.0.0", "<tag>"));
    const quoted = spans(section("## The install")).filter((span) => /^\d\. /.test(span));
    expect(quoted.slice(0, 7)).toEqual(mac);

    // The three that differ on Linux are that system's own words.
    const linux = tracked("deploy/host/linux.sh");
    expect(quoted.slice(7).map((line) => line[0])).toEqual(["1", "4", "7"]);
    for (const line of quoted.slice(7)) {
      const words = line.slice("1. ".length, -": done".length);
      expect([`'${words}'`, `"${words}"`].some((it) => linux.includes(`_WORDS=${it}`))).toBe(true);
    }
  });
});

describe("the commands of the runbook", () => {
  const all = blocks(RUNBOOK);

  /** Runs a block as Daniel would, with `sudo -iu bumbo` a shell in the made-up user's home. */
  const runs = (block: string, input = "") => {
    const host = emptyDir();
    const daniel = join(host, "daniel");
    const bumbo = join(host, "bumbo");
    for (const dir of [
      daniel,
      join(host, "bin"),
      join(bumbo, "home/.git"),
      join(bumbo, "app/state"),
      join(bumbo, "app/releases"),
      join(bumbo, ".config/bumbo"),
      join(bumbo, ".claude"),
    ]) {
      mkdirSync(dir, { recursive: true });
    }
    for (const file of ["home/soul.md", "app/state/update.json", ".claude/.credentials.json"]) {
      writeFileSync(join(bumbo, file), "made up\n");
    }
    writeFileSync(join(bumbo, ".config/bumbo/secrets.env"), "DISCORD_TOKEN=made-up\n");
    writeFileSync(
      join(host, "bin/sudo"),
      '#!/bin/bash\necho "$*" >>"$HOST/asked"\n[[ "$*" == -v ]] && exit\n[[ "$1 $2" == "-iu bumbo" ]] || exit 64\nshift 2\ncd "$HOST/bumbo" && HOME="$PWD" exec "$@"\n',
      { mode: 0o755 },
    );
    const run = () =>
      spawnSync(process.env.BUMBO_TEST_BASH ?? "bash", ["--norc", "-c", `umask 022\n${block}`], {
        cwd: daniel,
        env: { PATH: `${join(host, "bin")}:${process.env.PATH}`, HOME: daniel, HOST: host },
        encoding: "utf8",
        input,
      });
    return { daniel, bumbo, run, asked: () => readFileSync(join(host, "asked"), "utf8") };
  };

  it("are each whole", () => {
    expect(all.length).toBeGreaterThan(20);
    for (const block of all) {
      const { stderr } = spawnSync("bash", ["-n"], {
        input: block.replace(/<([a-z ]+)>/g, "made-up"),
        encoding: "utf8",
      });
      expect(stderr, block).toBe("");
      // A line that is pasted into zsh, the shell of a Mac's Terminal, has no comments.
      expect(block).not.toMatch(/^\s*#/m);
    }
  });

  it.each([
    ["Move Bumbo to another machine", "~/bumbo-home.tar.gz", ["home"]],
    ["An update that does not end", "~/bumbo-saved.tar.gz", ["app", "home"]],
  ])("save what the section says, for Daniel alone: %s", (title, archive, holds) => {
    const [block, ...more] = all.filter((one) => one.includes("tar -czf") && one.includes(archive));
    expect(more).toEqual([]);
    expect(RUNBOOK.split(`${title}\n`)[1]).toContain(block as string);
    expect(block).toContain("COPYFILE_DISABLE=1");

    const made = runs(block as string);
    const { stdout, stderr, status } = made.run();
    expect([stdout, stderr, status]).toEqual(["The archive is whole.\n", "", 0]);
    const file = join(made.daniel, archive.slice(2));
    expect((statSync(file).mode & 0o777).toString(8)).toBe("600");
    const listed = lines(spawnSync("tar", ["-tzf", file], { encoding: "utf8" }).stdout);
    expect([...new Set(listed.map((path) => path.split("/")[0]))].sort()).toEqual(holds);
    expect(listed).toContain("home/soul.md");
    expect(listed.filter((path) => /\.config|\.claude/.test(path))).toEqual([]);

    // An archive that is there already is left as it is.
    const before = readFileSync(file);
    expect(made.run().stdout).toBe("");
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it("put the token of `claude setup-token` into the secrets, and on no command line", () => {
    const found = all.filter((one) => one.includes("CLAUDE_CODE_OAUTH_TOKEN"));
    expect(found.length).toBeGreaterThan(0);
    for (const block of found) {
      expect(block).toMatch(/read -rs /);
      const made = runs(block, "a-made-up-claude-token\n");
      const { stdout, status } = made.run();
      expect(status).toBe(0);
      expect(stdout).not.toContain("a-made-up-claude-token");
      expect(made.asked()).not.toContain("a-made-up-claude-token");
      expect(readFileSync(join(made.bumbo, ".config/bumbo/secrets.env"), "utf8")).toBe(
        "DISCORD_TOKEN=made-up\nCLAUDE_CODE_OAUTH_TOKEN=a-made-up-claude-token\n",
      );
      expect(existsSync(join(made.daniel, ".config"))).toBe(false);
    }
  });

  it.each([
    ["Enter alone", "\n"],
    ["nothing at all", ""],
  ])("say that nothing was saved when the token is %s", (_what, input) => {
    for (const block of all.filter((one) => one.includes("CLAUDE_CODE_OAUTH_TOKEN"))) {
      const made = runs(block, input);
      const secrets = join(made.bumbo, ".config/bumbo/secrets.env");
      chmodSync(secrets, 0o640);
      const { stdout, status } = made.run();
      expect(stdout).toBe("Nothing was saved.\n");
      expect(status).not.toBe(0);
      expect(readdirSync(join(made.bumbo, ".config/bumbo"))).toEqual(["secrets.env"]);
      expect(readFileSync(secrets, "utf8")).toBe("DISCORD_TOKEN=made-up\n");
      // Not 600, which a file that the command wrote anew would have.
      expect((statSync(secrets).mode & 0o777).toString(8)).toBe("640");
    }
  });
});

describe("what the runbook says of an update", () => {
  const told = section("### Update") + section("### When an update fails");
  const code = tracked("src/engine/updates.ts");

  it("quotes the messages and the buttons as the code writes them", () => {
    const written = code.replace(/\$\{[^}]*\}/g, "<>");
    const messages = spans(told).filter((span) => /^[A-Z].* /.test(span));
    expect(messages).toEqual([
      "Updating from <the old tag> to <tag>.",
      "Updated from <the old tag> to <tag>.",
    ]);
    for (const message of messages)
      expect(written).toContain(`\`${message.replace(/<[^>]*>/g, "<>")}`);

    const labels = [...code.matchAll(/\bbutton\("\w+", \w+, "([^"]+)"/g)].map(([, label]) => label);
    const quoted = [...told.matchAll(/"([^"\n]+)"/g)].map(([, words]) => words);
    expect(new Set(quoted)).toEqual(new Set(labels));
  });
});

describe("the runbook", () => {
  it("names no machine, no person's path and no real id", () => {
    expect(RUNBOOK).not.toMatch(/home PC/i);
    // Bumbo's own data is in `home` under the home of the user `bumbo`, which is no person's.
    expect(RUNBOOK).not.toMatch(/(?<!\/(home|Users)\/bumbo)\/(home|Users)\/(?!bumbo\b)\w/);
    expect(RUNBOOK).not.toMatch(/\d{15,}/);
    expect(RUNBOOK).not.toMatch(/\u2014/);
  });

  it("has each sentence on its own line", () => {
    const prose = RUNBOOK.replace(/^ *```[\s\S]*?^ *```$/gm, "")
      .replace(/`[^`\n]+`/g, "x")
      .split("\n")
      .filter((line) => !/^[|#]/.test(line));
    expect(prose.filter((line) => /[.?!] [A-Z]/.test(line.replace(/^\s*\d+\. /, "")))).toEqual([]);
  });
});
