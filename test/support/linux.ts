import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { emptyDir } from "./home.ts";
import { writeStandIns } from "./uninstall.ts";

/**
 * What the programs of a Linux host answer. Each notes what it was asked, and ends with 64 on a
 * form it does not know. Their state is files under `$HOST`: the lines of the user and the group
 * in `passwd` and `group`, whether the user lingers in `linger`, the units that run in `units/`,
 * and the owner of a file that is not root's in `owners/`. The manager of the user's units runs as
 * long as the list of processes has it. A variable of the same spelling as one read here makes one
 * of them fail.
 */
const STAND_INS: Record<string, string> = {
  id: `
    [[ "$*" == "-u bumbo" ]] || exit 64
    cut -d: -f3 "$HOST/passwd" | grep .`,
  getent: `
    [[ "$*" == "passwd bumbo" || "$*" == "group bumbo" ]] || exit 64
    grep . "$HOST/$1" || exit 2`,
  stat: `
    [[ "$1 $2" == "-c %U" && $# == 3 ]] || exit 64
    [[ -e $3 ]] || exit 1
    cat "$HOST/owners/\${3//\\//_}" 2>/dev/null || echo root`,
  loginctl: `
    [[ -z "\${logind_is_down:-}" ]] || { echo 'Failed to connect to bus: No such file or directory' >&2; exit 1; }
    case "$*" in
      "show-user bumbo --property=Linger --value")
        grep -q . "$HOST/linger" || { echo 'Failed to get user: User ID 999 is not logged in or lingering' >&2; exit 1; }
        echo yes ;;
      list-users) echo '1000 daniel' ;;
      "disable-linger bumbo")
        [[ -z "\${linger_stays:-}" ]] || exit 1
        : >"$HOST/linger" ;;
      *) exit 64 ;;
    esac`,
  systemctl: `
    if [[ "$1 $2" == "is-active user@999.service" ]]; then
      if grep -q '^bumbo .* systemd$' "$HOST/ps"; then echo active; exit 0; fi
      echo inactive
      exit 3
    fi
    [[ "$1 $2 $3" == "--user -M bumbo@" ]] || exit 64
    grep -q '^bumbo .* systemd$' "$HOST/ps" || { echo "the manager was started" >>"$HOST/asked"; exit 65; }
    shift 3
    case "$1" in
      list-units)
        [[ -z "\${systemd_says_nothing:-}" ]] || exit 1
        [[ "$*" == "list-units --state=active,reloading,activating,deactivating --plain --no-legend --full bumbo.service bumbo-update-*.service" ]] || exit 64
        for unit in "$HOST"/units/*; do
          if [[ -e $unit ]]; then echo "\${unit##*/} loaded active running A made-up unit"; fi
        done ;;
      stop)
        (($# == 2)) || exit 64
        for unit in "$HOST"/units/$2; do
          [[ -e $unit ]] || continue
          if [[ -n "\${stays:-}" && $unit == *"$stays"* ]]; then continue; fi
          /bin/rm "$unit"
          if [[ $unit == *bumbo-update-* && -n "\${starts_the_other:-}" ]]; then : >"$HOST/units/bumbo.service"; fi
        done ;;
      *) exit 64 ;;
    esac`,
  ps: `[[ "$*" == "-e -o user= -o pid= -o comm=" ]] || exit 64; [[ -z "\${ps_broken:-}" ]] || exit 1; cat "$HOST/ps"`,
  userdel: `
    [[ "$*" == bumbo ]] || exit 64
    [[ -z "\${user_stays:-}" ]] && ! grep -q '^bumbo ' "$HOST/ps" || { echo 'userdel: user bumbo is currently used by process 1' >&2; exit 8; }
    : >"$HOST/passwd"
    [[ -n "\${keeps_group:-}" ]] || : >"$HOST/group"`,
  groupdel: `[[ "$*" == bumbo ]] || exit 64; : >"$HOST/group"`,
};

export type Linux = ReturnType<typeof standInLinux>;

/** A made-up Linux host, without a user `bumbo`: its programs, and its files under one directory. */
export function standInLinux() {
  const dir = emptyDir();
  for (const made of ["owners", "units", "home"]) mkdirSync(join(dir, made));
  writeStandIns(join(dir, "bin"), STAND_INS);
  const at = (path: string) => join(dir, path);
  const write = (path: string, text: string) => writeFileSync(at(path), text);
  for (const file of ["asked", "passwd", "group", "linger"]) write(file, "");
  write("ps", "root 1 systemd\ndaniel 100 systemd\n");
  const paths = { BUMBO_HOME: at("home/bumbo") };
  return {
    host: { dir, file: "linux.sh", paths, bin: at("bin"), pidsBefore: 0 },
    at,
    write,
    read: (path: string) => readFileSync(at(path), "utf8"),
    has: (path: string) => existsSync(at(path)),
    remove: (path: string) => rmSync(at(path), { recursive: true }),
    own: (path: string, user: string) => write(`owners/${path.replaceAll("/", "_")}`, `${user}\n`),
  };
}
