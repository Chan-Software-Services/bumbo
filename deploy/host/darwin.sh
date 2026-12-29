# shellcheck shell=bash
# shellcheck disable=SC2034,SC2154 # The install uses what this sets, and sets what this uses.
# shellcheck disable=SC2016 # Backticks quote a command for Daniel to read; nothing is to expand.
#
# What the install and its removal need of a Mac. `deploy/host/linux.sh` says what each constant and
# function that the two files share is for, and what those may use of the two scripts; here is only
# what is a Mac's. It also uses the install's `name` and `NODE_BIN`.
#
# macOS has bash 3.2 and BSD's tools, and the manual pages that have the options used here are:
# awk(1), chmod(1), chown(8), curl(1), date(1), df(1), dscl(1), git(1), grep(1), id(1), install(1),
# launchctl(1), ln(1), mv(1), ps(1), rm(1), shasum(1), sntp(1), stat(1), sw_vers(1), sysctl(8),
# tail(1), visudo(8) and xcode-select(1). The forms of the files are in launchd.plist(5) and
# sudoers(5).
#
# Of `launchctl print` only the status is read, since its page says that its text is no interface.

# Only macOS's own programs, so root runs nothing that Homebrew or a user's directory holds under
# the same name. Every program started from here has it too.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin

# With their paths, since Bumbo's own code for a Mac runs some of them by path.
NEEDED_PROGRAMS=(
  /bin/launchctl /bin/ps /usr/bin/caffeinate /usr/bin/curl /usr/bin/dscl /usr/bin/git
  /usr/bin/install /usr/bin/shasum /usr/bin/sntp /usr/bin/stat /usr/bin/sudo /usr/bin/sw_vers
  /usr/bin/tar /usr/bin/xcode-select /usr/sbin/sysctl /usr/sbin/visudo
)

BUMBO_HOME=/Users/bumbo

# An Apple processor, and any other. A Mac without the first has no such value to print.
if [[ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" == 1 ]]; then
  NODE_BUILD=darwin-arm64
else
  NODE_BUILD=darwin-x64
fi
NODE_PIN_KEY="sha256-$NODE_BUILD"

SUM_CHECK=(shasum -a 256 -c -q)

USER_WORDS='The user bumbo, its home at 700 and its sudo rule'
HOME_WORDS="The home, OpenCode's config, the launchd jobs and their logs"
ENABLED_WORDS='Bumbo enabled in launchd, and bumbo doctor'
STARTED_WORDS='Bumbo enabled and started, and its self-check'

JOBS_WORDS='The launchd jobs of Bumbo and of its updates'

# This file's own, down to `host_checks`: launchd's names of the two jobs, and where the install puts
# their files, their logs and the `sudo` rule. `src/host/macos/` and `deploy/macos/` have the same.
SERVICE=com.chan-software-services.bumbo
SUPERVISOR="$SERVICE.supervisor"
SERVICE_PLIST="/Library/LaunchDaemons/$SERVICE.plist"
SUPERVISOR_PLIST="/Library/Bumbo/$SUPERVISOR.plist"
LOGS=/Library/Logs/Bumbo
SUDOERS=/etc/sudoers
SUDO_RULE=/etc/sudoers.d/bumbo

# What to do when macOS does not let `dscl` make or delete a record.
FULL_DISK_ACCESS='allow Terminal under System Settings, Privacy & Security, Full Disk Access, and run this again.'

# Prints one attribute of a record as `dscl . -read` prints it, and nothing of one it does not have.
# A value with a space in it has a line of its own, after the attribute's name.
attribute() {
  awk -v key="$2:" '
    below { below = 0; if (sub(/^ /, "")) { print; next } }
    { sub(/^dsAttrTypeNative:/, "") }
    index($0, key) == 1 {
      value = substr($0, length(key) + 1)
      if (value == "") below = 1
      else { sub(/^ /, "", value); print value }
    }
  ' <<<"$1"
}

# Prints what keeps a user `bumbo`, given its record, from being the install's. One that lacks its
# home or its shell is what an earlier install left unfinished.
not_ours() {
  local home shell
  home="$(attribute "$1" NFSHomeDirectory)"
  shell="$(attribute "$1" UserShell)"
  if [[ -n "$home" && "$home" != "$BUMBO_HOME" ]]; then
    echo "the user bumbo is there, but its home is $home"
  elif [[ -n "$shell" && "$shell" != /bin/bash ]]; then
    echo "the user bumbo is there, but its shell is $shell"
  fi
}

check_version() {
  local what='macOS 13.5 or later' version
  version="$(sw_vers | awk '$1 == "ProductVersion:" { print $2 }' || true)"
  if [[ "$version" =~ ^([0-9]+)(\.([0-9]+))? ]] &&
    ((BASH_REMATCH[1] > 13 || (BASH_REMATCH[1] == 13 && ${BASH_REMATCH[3]:-0} >= 5))); then
    ok "$what"
  else
    bad "$what" "this is macOS ${version:-of an unknown version}, and Node 24 needs 13.5: update it under System Settings, General, Software Update"
  fi
}

check_tools() {
  local what='The Command Line Tools'
  if xcode-select -p >/dev/null 2>&1 && git --version >/dev/null 2>&1; then
    ok "$what"
  else
    bad "$what" 'run `xcode-select --install`, and run this again once it is done'
  fi
}

check_programs() {
  local what='The programs of macOS that Bumbo runs' needed missing=''
  for needed in "${NEEDED_PROGRAMS[@]}"; do
    if [[ ! -x "$needed" ]]; then missing="$missing $needed"; fi
  done
  if [[ -z "$missing" ]]; then
    ok "$what"
  else
    bad "$what" "this macOS does not have$missing: send the team this line"
  fi
}

check_space() {
  local what='5 GiB free on the disk of /Users' free
  free="$(df -k /Users | awk 'NR == 2 { print $4 }' || true)"
  if [[ "$free" =~ ^[0-9]+$ ]] && ((free >= 5 * 1024 * 1024)); then
    ok "$what"
  else
    bad "$what" 'make room on it, and run this again'
  fi
}

# Any answer will do: what the install fetches is not at these addresses themselves.
check_network() {
  local address
  for address in https://nodejs.org https://github.com https://registry.npmjs.org; do
    if curl --silent --head --max-time 10 --output /dev/null "$address"; then
      ok "$address answers"
    else
      bad "$address answers" 'it did not within 10 seconds: look at the network of this Mac, and run this again'
    fi
  done
}

# macOS has this line as it comes. Without it the `sudo` rule of step 1 would do nothing.
check_sudoers() {
  local what='/etc/sudoers reads /etc/sudoers.d'
  if grep -Eqs '^[[:space:]]*[#@]includedir[[:space:]]+(/private)?/etc/sudoers\.d/?[[:space:]]*$' "$SUDOERS"; then
    ok "$what"
  else
    bad "$what" 'run `sudo visudo`, add the line `#includedir /private/etc/sudoers.d` at its end, and run this again'
  fi
}

check_launchd() {
  local what='launchd answers as Bumbo expects' status=0
  if ! launchctl print system >/dev/null 2>&1; then
    bad "$what" 'it did not answer: restart the Mac, and run this again'
    return
  fi
  launchctl print "system/$SERVICE.none" >/dev/null 2>&1 || status=$?
  if ((status == 113)); then
    ok "$what"
  else
    bad "$what" "it says $status and not 113 of a job that is not there: send the team this line"
  fi
}

# Bumbo tells by it whether the Mac's clock is right, and goes on without it.
check_clock() {
  local said
  said="$(sntp -t 4 time.apple.com 2>/dev/null || true)"
  if grep -Eq '(^|[[:space:]])[+-][0-9]+\.[0-9]+' <<<"$said"; then
    ok "Apple's time server answers"
  else
    warn "Apple's time server did not say how far this Mac's clock is off: Bumbo runs, but cannot tell when the clock is wrong"
  fi
}

check_place() {
  local what="Nothing of another's is in Bumbo's place" users record wrong=''
  if ! users="$(dscl . -list /Users 2>/dev/null)"; then
    bad "$what" '`dscl . -list /Users` failed, so its users are not known: restart the Mac, and run this again'
    return
  fi
  if grep -qx bumbo <<<"$users"; then
    if record="$(dscl . -read /Users/bumbo 2>/dev/null)"; then
      wrong="$(not_ours "$record")"
    else
      wrong='`dscl . -read /Users/bumbo` failed'
    fi
  elif [[ -e "$BUMBO_HOME" || -L "$BUMBO_HOME" ]]; then
    wrong="$BUMBO_HOME is there, but there is no user bumbo"
  fi
  if [[ -z "$wrong" ]]; then
    ok "$what"
  else
    bad "$what" "$wrong: the install does not touch what it did not make, so move it away or remove it, and run this again"
  fi
}

host_checks() {
  check_version
  check_tools
  check_programs
  check_space
  check_network
  check_sudoers
  check_launchd
  check_clock
  check_place
}

mode_of() {
  stat -f %Lp "$1"
}

written_at() {
  stat -f %m "$1"
}

owner_of() {
  stat -f %Su "$1"
}

# Whether a file is there with this mode and exactly this content, and is root's. This file's own,
# as is `draft`.
in_place() {
  holds "$1" "$3" && [[ "$(mode_of "$1")" == "$2" && "$(owner_of "$1")" == root ]]
}

# Writes `<file>.new` with this mode and content, for a rename to put in the place of the file.
draft() {
  rm -f "$1.new"
  (umask 077 && printf '%s\n' "$3" >"$1.new")
  chmod "$2" "$1.new"
}

# Lists the names of one kind of record, or with a second argument that attribute of each that has
# it. This file's own, like all from here to `make_user`.
records() {
  local listed
  listed="$(dscl . -list "/$1" ${2+"$2"})" || return 1
  awk '{ print $NF }' <<<"$listed"
}

there_is() {
  local names
  names="$(records "$1")" || fail "The Mac did not list its $1: dscl . -list /$1"
  grep -qx bumbo <<<"$names"
}

# Makes a record, or sets one attribute of it.
create() {
  dscl . -create "$@" ||
    fail "macOS did not let the install make the user bumbo: $FULL_DISK_ACCESS"
  changed=true
}

# Sets an attribute that does not have this value, given its record as it was read.
attribute_is() {
  if [[ "$(attribute "$1" "$3")" != "$4" ]]; then create "$2" "$3" "$4"; fi
}

# Prints the id for a user or a group that has none: that of the other when its own kind has not
# given it away, else the first that no user and no group has.
free_id() {
  local other="$1" kind="$2" users groups own id
  users="$(records Users UniqueID)" && groups="$(records Groups PrimaryGroupID)" || return 1
  if [[ "$kind" == Users ]]; then own="$users"; else own="$groups"; fi
  if [[ -n "$other" ]] && ! grep -qx "$other" <<<"$own"; then
    echo "$other"
    return
  fi
  for ((id = 600; id < 700; id++)); do
    if ! grep -qx "$id" <<<"$users"$'\n'"$groups"; then
      echo "$id"
      return
    fi
  done
  return 1
}

NO_ID='No id from 600 to 699 is free for the user bumbo and its group, or the Mac did not list them.'

make_records() {
  local user='' group='' uid gid wrong
  if there_is Users; then
    user="$(dscl . -read /Users/bumbo)"
    wrong="$(not_ours "$user")"
    if [[ -n "$wrong" ]]; then fail "The ${wrong#the }."; fi
  elif [[ -e "$BUMBO_HOME" || -L "$BUMBO_HOME" ]]; then
    fail "$BUMBO_HOME is there, but there is no user bumbo."
  fi
  if there_is Groups; then group="$(dscl . -read /Groups/bumbo)"; fi

  uid="$(attribute "$user" UniqueID)"
  gid="$(attribute "$group" PrimaryGroupID)"
  if [[ -z "$gid" ]]; then gid="$(free_id "$uid" Groups)" || fail "$NO_ID"; fi
  if [[ -z "$uid" ]]; then uid="$(free_id "$gid" Users)" || fail "$NO_ID"; fi

  if [[ -z "$group" ]]; then create /Groups/bumbo; fi
  attribute_is "$group" /Groups/bumbo PrimaryGroupID "$gid"
  if [[ -z "$user" ]]; then create /Users/bumbo; fi
  attribute_is "$user" /Users/bumbo UniqueID "$uid"
  attribute_is "$user" /Users/bumbo PrimaryGroupID "$gid"
  attribute_is "$user" /Users/bumbo UserShell /bin/bash
  attribute_is "$user" /Users/bumbo NFSHomeDirectory "$BUMBO_HOME"
  # Not among the users of the login window, and no password is this one's.
  attribute_is "$user" /Users/bumbo IsHidden 1
  attribute_is "$user" /Users/bumbo Password '*'
}

make_home() {
  # `install` makes the directory as root's and then gives it to the user, so a cut between the two
  # leaves an empty one of root's. That one is made anew; `rmdir` leaves one that holds anything.
  if [[ -d "$BUMBO_HOME" && ! -L "$BUMBO_HOME" && "$(owner_of "$BUMBO_HOME")" == root ]]; then
    rmdir "$BUMBO_HOME" 2>/dev/null || true
  fi
  if [[ ! -e "$BUMBO_HOME" && ! -L "$BUMBO_HOME" ]]; then
    install -d -o bumbo -g bumbo -m 700 "$BUMBO_HOME"
    changed=true
  fi
  [[ -d "$BUMBO_HOME" && ! -L "$BUMBO_HOME" ]] || fail "$BUMBO_HOME is no directory."
  [[ "$(owner_of "$BUMBO_HOME")" == bumbo ]] ||
    fail "$BUMBO_HOME belongs to $(owner_of "$BUMBO_HOME") and not to bumbo."
  if [[ "$(mode_of "$BUMBO_HOME")" != 700 ]]; then
    chmod 700 "$BUMBO_HOME"
    changed=true
  fi
}

# What lets an update, which `bumbo` runs, stop and start the two jobs, and nothing else as root.
# sudo reads no file with a dot in its name, so it never reads the draft.
make_sudo_rule() {
  local rule
  rule="$(git -C "$checkout" show HEAD:deploy/macos/sudoers)"
  if in_place "$SUDO_RULE" 440 "$rule"; then return; fi
  draft "$SUDO_RULE" 440 "$rule"
  if ! visudo -cf "$SUDO_RULE.new" >/dev/null; then
    rm -f "$SUDO_RULE.new"
    fail "visudo does not take deploy/macos/sudoers, so $SUDO_RULE is as it was: send the team its lines above."
  fi
  mv -f "$SUDO_RULE.new" "$SUDO_RULE"
  changed=true
}

make_user() {
  local waited=0
  make_records
  # A new user is known to the rest of macOS a moment after `dscl` has made it.
  until id -u bumbo >/dev/null 2>&1; do
    ((waited < 10)) || fail 'macOS did not know its new user bumbo after 10 seconds: run this again.'
    sleep 1
    waited=$((waited + 1))
  done
  make_home
  make_sudo_rule
}

# Whether launchd has the job of this label. This file's own, like all from here to `write_service`.
loaded() {
  local status=0
  launchctl print "system/$1" >/dev/null 2>&1 || status=$?
  case "$status" in
    0) return 0 ;;
    113) return 1 ;;
    *) fail "launchd did not say whether it has $1, but $status: restart the Mac, and run this again." ;;
  esac
}

# Returns once launchd does not have the job. It is given 90 seconds by its file to end by itself.
unload() {
  local waited=0
  if ! loaded "$1"; then return; fi
  # What counts is that the job goes, whatever this says of one that is on its way out.
  launchctl bootout "system/$1" >/dev/null 2>&1 || true
  while loaded "$1"; do
    ((waited < 120)) || fail "launchd has not ended $1 after 120 seconds: run this again."
    sleep 1
    waited=$((waited + 1))
  done
}

# Gives launchd the job of this file, which starts it. Right after a job has gone, launchd may
# refuse it for a moment.
bootstrap() {
  local said='' try
  for try in 1 2 3; do
    if said="$(launchctl bootstrap system "$1" 2>&1)"; then return; fi
    if ((try < 3)); then sleep 1; fi
  done
  fail "launchd did not take $1: look under System Settings, General, Login Items & Extensions, for Bumbo's switch, turn it on, and run this again. It said: $said"
}

# Makes a directory that only root writes to, or puts right the one that is there.
root_directory() {
  if [[ ! -d "$1" ]]; then
    install -d -o root -g wheel -m 755 "$1"
    changed=true
  elif [[ "$(owner_of "$1")" != root || "$(mode_of "$1")" != 755 ]]; then
    chown root:wheel "$1"
    chmod 755 "$1"
    changed=true
  fi
}

# Writes a job's file as HEAD has it. launchd keeps what it read of a file, so the job goes first,
# and step 7 loads it again.
write_job() {
  local label="$1" file="$2" plist
  plist="$(git -C "$checkout" show "HEAD:deploy/macos/$label.plist")"
  if in_place "$file" 644 "$plist"; then return; fi
  unload "$label"
  draft "$file" 644 "$plist"
  mv -f "$file.new" "$file"
  changed=true
}

# Makes a log that only `bumbo` can read, and leaves what is in one that is there.
write_log() {
  if [[ ! -e "$1" ]]; then
    (umask 077 && : >>"$1")
    changed=true
  fi
  if [[ "$(owner_of "$1")" != bumbo ]]; then
    chown bumbo:bumbo "$1"
    changed=true
  fi
  if [[ "$(mode_of "$1")" != 600 ]]; then
    chmod 600 "$1"
    changed=true
  fi
}

write_service() {
  root_directory "${SUPERVISOR_PLIST%/*}"
  root_directory "$LOGS"
  write_job "$SERVICE" "$SERVICE_PLIST"
  write_job "$SUPERVISOR" "$SUPERVISOR_PLIST"
  write_log "$LOGS/service.log"
  write_log "$LOGS/supervisor.log"
}

# launchd does not say in a form to rely on whether a label is enabled, so this asks for it each
# time and leaves `changed` alone.
service_enable() {
  launchctl enable "system/$SERVICE"
}

# This file's own: prints the process id of the Bumbo that launchd runs, or nothing.
bumbo_process() {
  LC_ALL=C ps -axww -o user= -o ppid= -o pid= -o command= |
    awk '$1 == "bumbo" && $2 == 1 && / run$/ { pid = $3 } END { if (pid) print pid }'
}

service_state() {
  if ! loaded "$SERVICE"; then
    echo stopped
  elif [[ -n "$(bumbo_process)" ]]; then
    echo running
  else
    echo waiting
  fi
}

service_start() {
  if ! loaded "$SERVICE"; then bootstrap "$SERVICE_PLIST"; fi
}

service_stop() {
  unload "$SERVICE"
}

service_restart() {
  service_stop
  service_start
}

service_started_at() {
  local pid started
  pid="$(bumbo_process)"
  if [[ -z "$pid" ]]; then return; fi
  # It may have ended since.
  started="$(LC_ALL=C ps -o lstart= -p "$pid" | awk '{ $1 = $1; print }' || true)"
  if [[ -z "$started" ]]; then return; fi
  LC_ALL=C date -j -f '%a %b %e %H:%M:%S %Y' "$started" +%s
}

# Each line that Bumbo logs starts with its time in UTC. One that does not goes with the line before.
log_since() {
  local since
  since="$(TZ=UTC0 date -j -f %s "$1" +%Y-%m-%dT%H:%M:%S)"
  if [[ ! -f "$LOGS/service.log" ]]; then return; fi
  LC_ALL=C awk -v since="$since" '
    $1 ~ /^[0-9]+-[0-9]+-[0-9]+T[0-9:.]+Z$/ { shown = ($1 "" >= since "") }
    shown
  ' "$LOGS/service.log"
}

log_name() {
  echo "sudo tail -n 50 $LOGS/service.log"
}

# This file's own: points `supervisor` at the release, as `bumbo_point` does `current`.
bumbo_supervisor() {
  local app="$HOME/app"
  ln -sfn "$app/releases/$1" "$app/supervisor.new"
  "$2/node" -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' \
    "$app/supervisor.new" "$app/supervisor"
}

# An update has launchd run the supervisor, which stops and starts Bumbo. With no update recorded it
# only looks whether it may, and unloads its own job. So the job that goes by itself has shown that
# the `sudo` rule, the file and the switch in System Settings are all right.
try_supervisor() {
  local waited=0
  if updating; then return; fi
  unload "$SUPERVISOR"
  as_bumbo bumbo_supervisor "$name" "$NODE_BIN"
  bootstrap "$SUPERVISOR_PLIST"
  while loaded "$SUPERVISOR"; do
    if ((waited >= 30)); then
      unload "$SUPERVISOR"
      fail "An update could not stop and start Bumbo, so no release will go in by itself: send the team the last lines of $LOGS/supervisor.log."
    fi
    sleep 1
    waited=$((waited + 1))
  done
  # Without `ok`, which says it with `--check` alone: this is told at each run, and is no change.
  echo 'ok    An update may stop and start Bumbo'
}

way_on() {
  echo 'You may run this again, and it goes on from here. Or `sudo ./deploy/uninstall.sh` takes out what it did.' >&2
}

# The removal.

# A run of the install that was cut short may have left a draft beside a file.
removed_paths() {
  printf '%s\n' "$SERVICE_PLIST" "$SERVICE_PLIST.new" "${SUPERVISOR_PLIST%/*}" \
    "$SUDO_RULE" "$SUDO_RULE.new" "$LOGS" "$BUMBO_HOME"
}

why_not_ours() {
  local record
  if ! there_is Users; then return; fi
  record="$(dscl . -read /Users/bumbo)" ||
    fail 'The Mac did not say what its user bumbo is: restart it, and run this again.'
  not_ours "$record"
}

stop_jobs() {
  local found=false label
  for label in "$SERVICE" "$SUPERVISOR"; do
    if loaded "$label"; then found=true; fi
  done
  "$found" || already_gone
  for label in "$SERVICE" "$SUPERVISOR" "$SERVICE"; do
    unload "$label"
  done
  for label in "$SERVICE" "$SUPERVISOR"; do
    if loaded "$label"; then fail "launchd has $label again: run this again."; fi
  done
}

# launchd itself, which is root's, has the jobs, so there is no manager to leave out.
user_processes() {
  LC_ALL=C ps -axww -o user= -o ppid= -o pid= -o command= | awk '$1 == "bumbo" { print $3 }'
}

remove_own_parts() {
  part "$SERVICE_PLIST" delete_paths "$SERVICE_PLIST" "$SERVICE_PLIST.new"
  part "$SUPERVISOR_PLIST" delete_paths "$SUPERVISOR_PLIST" "$SUPERVISOR_PLIST.new"
  part "${SUPERVISOR_PLIST%/*}" delete_paths "${SUPERVISOR_PLIST%/*}"
  part "$SUDO_RULE" delete_paths "$SUDO_RULE" "$SUDO_RULE.new"
  part "$LOGS" delete_paths "$LOGS"
}

# This file's own. `dscl` deletes a user whose processes still run, and the next run would then not
# know them for Bumbo's.
delete_record() {
  local left
  there_is "$1" || already_gone
  left="$(list_processes all)"
  [[ -z "$left" ]] ||
    fail "kept, since the user bumbo still has processes: restart this Mac, and run this again."
  dscl . -delete "/$1/bumbo" || fail "macOS did not let the removal delete /$1/bumbo: $FULL_DISK_ACCESS"
}

remove_user() {
  part 'The user bumbo' delete_record Users
  part 'The group bumbo' delete_record Groups
}

left_by_hand() {
  echo '  the Command Line Tools, which other programs of this Mac may use'
}
