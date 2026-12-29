import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHOSEN } from "../../src/door/doors.ts";
import { emptyDir } from "./home.ts";

const CHECKOUT = fileURLToPath(new URL("../..", import.meta.url));

export const SERVICE = "com.chan-software-services.bumbo";
export const SUPERVISOR = `${SERVICE}.supervisor`;

/**
 * What a Mac's programs answer, as Apple's manual pages have their forms. Each notes what it was
 * asked, and all but `chown`, `git` and `sleep` end with 64 on a form they do not know. Their state
 * is files under `$MAC`: a user's or a group's attributes in `ds/`, the jobs that are loaded in
 * `loaded/`, and the owner of a file that is not root's in `owners/`, since the tests are no root.
 * A variable of the same spelling as one read here makes one of them fail.
 */
const STAND_INS: Record<string, string> = {
  dscl: `
    [[ $1 == . ]] || exit 64
    kept="$MAC/ds$3"
    case "$2" in
      -list)
        [[ -z "\${dscl_broken:-}" ]] || exit 1
        for record in "$kept"/*; do
          if (($# == 3)); then echo "\${record##*/}"; continue; fi
          id="$(sed -n "s/^$4: //p" "$record")"
          if [[ -n "$id" ]]; then printf '%-24s %s\\n' "\${record##*/}" "$id"; fi
        done ;;
      -read)
        (($# == 3)) || exit 64
        [[ -f "$kept" ]] || { echo '<dscl_cmd> DS Error: -14136 (eDSRecordNotFound)' >&2; exit 56; }
        cat "$kept" ;;
      -create)
        [[ -z "\${dscl_refuses:-}" ]] || { echo '<main> attribute status: eDSPermissionError' >&2; exit 40; }
        [[ -f "$kept" ]] || echo "RecordName: \${3##*/}" >"$kept"
        (($# > 3)) || exit 0
        key="$4"
        # An attribute that is not of the standard ones is told with its kind before it.
        if [[ $key == IsHidden ]]; then key="dsAttrTypeNative:$key"; fi
        others="$(grep -v "^$key:" "$kept")"
        printf '%s\\n%s: %s\\n' "$others" "$key" "$5" >"$kept" ;;
      -delete)
        (($# == 3)) || exit 64
        [[ -z "\${dscl_refuses:-}" ]] || { echo '<main> delete status: eDSPermissionError' >&2; exit 40; }
        [[ -f "$kept" ]] || exit 56
        /bin/rm "$kept" ;;
      *) exit 64 ;;
    esac`,
  id: `
    [[ "$*" == "-u bumbo" ]] || exit 64
    sed -n 's/^UniqueID: //p' "$MAC/ds/Users/bumbo" 2>/dev/null | grep .`,
  stat: `
    [[ $1 == -f ]] || exit 64
    case "$2" in
      %Lp) /usr/bin/stat -c %a "$3" ;;
      %m) /usr/bin/stat -c %Y "$3" ;;
      %Su) cat "$MAC/owners/\${3//\\//_}" 2>/dev/null || echo root ;;
      *) exit 64 ;;
    esac`,
  chown: `echo "\${1%%:*}" >"$MAC/owners/\${2//\\//_}"`,
  mv: `
    [[ $1 == -f && $# == 3 ]] || exit 64
    /usr/bin/mv -f "$2" "$3"
    rm -f "$MAC/owners/\${3//\\//_}"`,
  install: `
    [[ "$1 $2 $4 $6" == "-d -o -g -m" && $# == 8 ]] || exit 64
    /usr/bin/mkdir -p -m "$7" "$8"
    echo "$3" >"$MAC/owners/\${8//\\//_}"`,
  visudo: `
    [[ $1 == -cf && $# == 2 ]] || exit 64
    [[ -z "\${visudo_refuses:-}" ]] || { echo "$2:1: syntax error" >&2; exit 1; }
    echo "$2: parsed OK"`,
  launchctl: `
    case "$1 $2" in
      "print system") exit "\${launchd_says:-0}" ;;
      "print system/"*)
        job="$MAC/loaded/\${2#system/}"
        [[ -z "\${launchd_breaks:-}" ]] || exit 1
        [[ -f "$job" ]] || exit "\${not_loaded_says:-113}"
        # A job that is on its way out is so for some looks more.
        left="$(cat "$job")"
        if [[ "$left" == 0 ]]; then /bin/rm "$job"; elif [[ -n "$left" ]]; then echo $((left - 1)) >"$job"; fi
        exit 0 ;;
      "enable system/"*) ;;
      "bootstrap system")
        [[ -f "$3" ]] || exit 5
        label="$(basename "$3" .plist)"
        [[ ! -f "$MAC/loaded/$label" ]] || exit 5
        tried="$(cat "$MAC/tried" 2>/dev/null || echo 0)"
        echo $((tried + 1)) >"$MAC/tried"
        ((tried >= \${bootstrap_fails:-0})) || { echo 'Bootstrap failed: 5: Input/output error' >&2; exit 5; }
        # The supervisor's job, with no update to make, unloads itself.
        if [[ $label == *.supervisor && -z "\${supervisor_stays:-}" ]]; then left=2; else left=; fi
        echo "$left" >"$MAC/loaded/$label" ;;
      "bootout system/"*)
        [[ -f "$MAC/loaded/\${2#system/}" ]] || exit 3
        if [[ -n "\${stays:-}" && $2 == *"$stays" ]]; then exit 0; fi
        # The supervisor starts Bumbo again in its last moments.
        if [[ $2 == *.supervisor && -n "\${starts_the_other:-}" ]]; then
          echo >"$MAC/loaded/$(basename "$2" .supervisor | sed 's/^system.//')"
        fi
        echo "\${bootout_takes:-0}" >"$MAC/loaded/\${2#system/}" ;;
      *) exit 64 ;;
    esac`,
  ps: `
    case "$*" in
      "-axww -o user= -o ppid= -o pid= -o command=") [[ -z "\${ps_broken:-}" ]] || exit 1; cat "$MAC/ps" ;;
      "-o lstart= -p "*) grep -q " $4 " "$MAC/ps" && echo "\${ps_started:-Tue Dec 29 11:00:00 2026}    " ;;
      *) exit 64 ;;
    esac`,
  date: `
    if [[ "$*" == +%s ]]; then exec /usr/bin/date +%s; fi
    [[ "$1 $2" == "-j -f" && $# == 5 ]] || exit 64
    case "$3" in
      %s) /usr/bin/date -d "@$4" "$5" ;;
      '%a %b %e %H:%M:%S %Y') /usr/bin/date -d "$4" "$5" ;;
      *) exit 64 ;;
    esac`,
  sudo: `
    [[ "$1 $2 $3 $4" == "-u bumbo -H --" ]] || exit 64
    shift 4
    HOME="$BUMBO_HOME" exec "$@"`,
  sw_vers: `
    (($# == 0)) || exit 64
    printf 'ProductName:\\t\\tmacOS\\nProductVersion:\\t\\t%s\\nBuildVersion:\\t\\t25A1\\n' "\${macos:-13.5}"`,
  "xcode-select": `[[ "$*" == -p ]] || exit 64; [[ -z "\${no_tools:-}" ]] || exit 2; echo /Library/Developer/CommandLineTools`,
  git: `if [[ $1 == --version && -n "\${no_git:-}" ]]; then exit 1; fi; exec /usr/bin/git "$@"`,
  df: `
    [[ "$*" == "-k /Users" ]] || exit 64
    echo 'Filesystem   1024-blocks      Used Available Capacity iused ifree %iused  Mounted on'
    echo "/dev/disk3s5   482797652 300000000 \${free_kib:-5242880}    63% 1000 2000 33%   /System/Volumes/Data"`,
  curl: `[[ "$*" == "--silent --head --max-time 10 --output /dev/null https://"* ]] || exit 64; [[ "\${!#}" != "\${down:-}" ]] || exit 28`,
  sntp: `[[ "$*" == "-t 4 time.apple.com" ]] || exit 64; echo "\${sntp_says-+0.012345 +/- 0.004 time.apple.com 17.253.4.125}"`,
  sleep: ":",
};

export type Mac = ReturnType<typeof standInMac>;

export const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);

/** A file of `deploy/macos/` as HEAD has it, which is what the install writes. */
export const fromHead = (file: string) =>
  spawnSync("git", ["show", `HEAD:deploy/macos/${file}`], { cwd: CHECKOUT, encoding: "utf8" })
    .stdout;

const CHANGES =
  /^(chown|mv|install|dscl \. -(?!list|read)|launchctl (?!print)|visudo|sudo|xcode-select --install)/;

/** What was asked of the stand-ins that would have changed something of the Mac. */
export const changes = (mac: Mac) => mac.asked().filter((line) => CHANGES.test(line));

/** A made-up Mac: its programs, its files under one directory, and a user Daniel beside the system's. */
export function standInMac() {
  const mac = emptyDir();
  for (const dir of [
    "bin",
    "ds/Users",
    "ds/Groups",
    "owners",
    "loaded",
    "Users",
    "etc/sudoers.d",
  ]) {
    mkdirSync(join(mac, dir), { recursive: true });
  }
  for (const dir of ["Library/LaunchDaemons", "Library/Logs"]) {
    mkdirSync(join(mac, dir), { recursive: true });
  }
  for (const [name, does] of Object.entries(STAND_INS)) {
    const noted = `echo "${name} $*" >>"$MAC/asked"`;
    writeFileSync(join(mac, "bin", name), `#!/bin/bash\n${noted}\n${does}\n`, { mode: 0o755 });
  }
  const write = (path: string, text: string) => writeFileSync(join(mac, path), text);
  write("asked", "");
  write("ps", "");
  write("ds/Users/_www", "UniqueID: 70\nPrimaryGroupID: 70\n");
  write("ds/Users/daniel", "UniqueID: 501\nPrimaryGroupID: 20\n");
  write("ds/Groups/staff", "PrimaryGroupID: 20\n");
  write("etc/sudoers", "root ALL=(ALL) ALL\n#includedir /private/etc/sudoers.d\n");

  const paths = {
    BUMBO_HOME: join(mac, "Users/bumbo"),
    SUDOERS: join(mac, "etc/sudoers"),
    SUDO_RULE: join(mac, "etc/sudoers.d/bumbo"),
    SERVICE_PLIST: join(mac, `Library/LaunchDaemons/${SERVICE}.plist`),
    SUPERVISOR_PLIST: join(mac, `Library/Bumbo/${SUPERVISOR}.plist`),
    LOGS: join(mac, "Library/Logs/Bumbo"),
  };

  const at = (path: string) => join(mac, path);
  return {
    paths,
    host: { dir: mac, file: "darwin.sh", paths, bin: join(mac, "bin"), pidsBefore: 1 },
    at,
    write,
    read: (path: string) => readFileSync(at(path), "utf8"),
    has: (path: string) => existsSync(at(path)),
    /** Whose a file is, as the stand-ins have it. */
    owner: (path: string) => {
      const kept = at(`owners/${path.replaceAll("/", "_")}`);
      return existsSync(kept) ? readFileSync(kept, "utf8").trim() : "root";
    },
    /** What the stand-ins were asked since the last time this was called, a line each. */
    asked(): string[] {
      const lines = readFileSync(at("asked"), "utf8").split("\n").slice(0, -1);
      write("asked", "");
      return lines;
    },
    /**
     * Runs these lines after `deploy/host/darwin.sh`, the door's file, `deploy/shared.sh` and the
     * install's own functions, in a shell as strict as the install's, with the stand-ins first on
     * its `PATH` and the Mac's paths here.
     * Without `--norc` bash would read this machine's startup files: its stdin is a socket.
     */
    run(lines: string[], vars: Record<string, string> = {}) {
      const install = readFileSync(join(CHECKOUT, "deploy/install.sh"), "utf8");
      const script = [
        `source '${join(CHECKOUT, "deploy/host/darwin.sh")}'`,
        `source '${join(CHECKOUT, `deploy/door/${CHOSEN}.sh`)}'`,
        `source '${join(CHECKOUT, "deploy/shared.sh")}'`,
        ...(install.match(/^\w+\(\) \{$[\s\S]*?^\}$/gm) ?? []),
        ...Object.entries(paths).map(([name, path]) => `${name}='${path}'`),
        "NEEDED_PROGRAMS=(/bin/sh)",
        'PATH="$MAC/bin:$PATH" APP="$BUMBO_HOME/app"',
        `checkout='${CHECKOUT}' check=false failed_checks=0 changed=false`,
        ...lines,
      ];
      const { stdout, stderr, status } = spawnSync(
        process.env.BUMBO_TEST_BASH ?? "bash",
        ["--norc", "-eu", "-o", "pipefail", "-c", script.join("\n")],
        {
          env: { PATH: process.env.PATH, ...vars, MAC: mac, BUMBO_HOME: paths.BUMBO_HOME },
          encoding: "utf8",
        },
      );
      return { stdout, stderr, status };
    },
  };
}
