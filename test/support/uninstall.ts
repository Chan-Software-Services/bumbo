import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { emptyDir } from "./home.ts";

const CHECKOUT = fileURLToPath(new URL("../..", import.meta.url));

/** Writes stand-ins for programs, each of which notes in `$HOST/asked` what it was asked. */
export function writeStandIns(dir: string, standIns: Record<string, string>) {
  mkdirSync(dir, { recursive: true });
  for (const [name, does] of Object.entries(standIns)) {
    const noted = `echo "${name} $*" >>"$HOST/asked"`;
    writeFileSync(join(dir, name), `#!/bin/bash\n${noted}\n${does}\n`, { mode: 0o755 });
  }
}

/**
 * The programs that `deploy/uninstall.sh` calls itself. `kill` never ends a real process: it takes
 * lines out of the made-up list `$HOST/ps`. A variable of the same spelling as one read here makes
 * one of them fail.
 */
const STAND_INS: Record<string, string> = {
  kill: `
    [[ $1 == -s ]] || exit 64
    if [[ $2 == TERM && -n "\${clings:-}" || -n "\${immortal:-}" ]]; then exit 0; fi
    signal="$2"
    shift 2
    for pid in "$@"; do
      left="$(sed "/^bumbo  *\\([0-9]*  *\\)\\{$PIDS_BEFORE\\}$pid /d" "$HOST/ps")"
      echo "$left" >"$HOST/ps"
    done
    # What a process may do in its last moments.
    if [[ -n "\${on_kill:-}" ]]; then eval "$on_kill"; fi`,
  tar: `
    if [[ $1 == -c* ]]; then
      echo "COPYFILE_DISABLE=\${COPYFILE_DISABLE:-} with $(grep -c '^bumbo ' "$HOST/ps") processes" >>"$HOST/asked"
      [[ -z "\${disk_full:-}" ]] || { echo 'tar: write error' >&2; exit 2; }
      if [[ -n "\${tar_leaves_out:-}" ]]; then set -- --exclude "$tar_leaves_out" "$@"; fi
    elif [[ -n "\${tar_reads_nothing:-}" ]]; then
      echo 'tar: Unexpected EOF' >&2
      exit 2
    fi
    exec /usr/bin/tar "$@"`,
  chown: `
    [[ -z "\${chown_refuses:-}" ]] || exit 1
    echo "$1" >"$HOST/owners/\${2//\\//_}"`,
  rm: `
    last="\${!#}"
    if [[ -n "\${rm_refuses:-}" && $last == *"$rm_refuses" ]]; then
      # What a disk that fails half way leaves.
      if [[ -d $last ]]; then /bin/rm -rf "$last/home"; fi
      echo "rm: $last: Operation not permitted" >&2
      exit 1
    fi
    exec /bin/rm "$@"`,
  sleep: ":",
};

/** What the removal needs to know of a made-up host. */
export interface Host {
  /** Where all of the host is. */
  dir: string;
  /** The file of `deploy/host/` it is run with. */
  file: string;
  /** The constants of that file that name a path, and where each is on the made-up host. */
  paths: Record<string, string>;
  /** Where the stand-ins for the host's own programs are. */
  bin: string;
  /** How many numbers stand between the user and the process id in the host's list of processes. */
  pidsBefore: number;
}

/**
 * Runs `deploy/uninstall.sh` on a made-up host, from a made-up checkout whose file of
 * `deploy/host/` is the real one with its paths moved. Only what asks whether it is root is changed.
 */
export function uninstall(
  host: Host,
  args: string[],
  {
    input = "",
    vars = {},
    cwd = host.dir,
  }: { input?: string; vars?: Record<string, string>; cwd?: string } = {},
) {
  const checkout = join(emptyDir(), "clone");
  mkdirSync(join(checkout, "deploy/host"), { recursive: true });
  const script = readFileSync(join(CHECKOUT, "deploy/uninstall.sh"), "utf8");
  if (!script.includes("((EUID == 0))")) throw new Error("the script does not ask for root");
  writeFileSync(
    join(checkout, "deploy/uninstall.sh"),
    script.replace("((EUID == 0))", "((0 == 0))"),
  );
  chmodSync(join(checkout, "deploy/uninstall.sh"), 0o755);
  cpSync(join(CHECKOUT, "deploy/shared.sh"), join(checkout, "deploy/shared.sh"));
  cpSync(join(CHECKOUT, "deploy/door"), join(checkout, "deploy/door"), { recursive: true });
  cpSync(join(CHECKOUT, "deploy/host", host.file), join(checkout, "deploy/host/real.sh"));
  const programs = join(host.dir, "uninstall-bin");
  writeStandIns(programs, STAND_INS);
  writeFileSync(
    join(checkout, `deploy/host/${process.platform}.sh`),
    [
      `source '${join(checkout, "deploy/host/real.sh")}'`,
      ...Object.entries(host.paths).map(([name, path]) => `${name}='${path}'`),
      `PATH='${programs}:${host.bin}:/usr/bin:/bin'`,
      "",
    ].join("\n"),
  );
  const { stdout, stderr, status } = spawnSync(
    process.env.BUMBO_TEST_BASH ?? "bash",
    [join(checkout, "deploy/uninstall.sh"), ...args],
    {
      cwd,
      env: {
        PATH: process.env.PATH,
        SUDO_UID: "501",
        SUDO_GID: "20",
        ...vars,
        HOST: host.dir,
        MAC: host.dir,
        PIDS_BEFORE: String(host.pidsBefore),
      },
      input,
      encoding: "utf8",
    },
  );
  return { stdout, stderr, status, checkout };
}
