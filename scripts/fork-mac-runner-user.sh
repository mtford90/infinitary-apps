#!/bin/bash
# Moves the fork's self-hosted Mac runner into a standard macOS user of its own
# (docs/testing.md, "The fork's one Mac runner"), so a job on it cannot read the
# account that ran it before, that account's keychains or its keychain search
# list. An administrator runs it once, with sudo, from the account the runner
# ran as:
#
#   sudo scripts/fork-mac-runner-user.sh --token-file <file>
#
# The file holds a runner registration token from
# POST /repos/{owner}/{repo}/actions/runners/registration-token. The script
# reads it once and deletes it, so the token never reaches a command line.
# sysadminctl asks for the new user's password; that password logs the user in.
set -euo pipefail

RUNNER_USER=${FORK_RUNNER_USER:-forkrunner}
REPO_URL=${FORK_RUNNER_REPO_URL:-https://github.com/mtford90/infinitary-apps}
RUNNER_NAME=${FORK_RUNNER_NAME:-mill-fork-mac}
# The labels the runner carried before the move, so no job's routing changes.
LABELS=${FORK_RUNNER_LABELS:-mini-mac-check,mini-mac-journeys,mini-mac-phone,mini-mac-phone-small,mini-mac-release-phone}
RUNNER_VERSION=2.339.1
# From the release's own notes for actions-runner-osx-x64-2.339.1.tar.gz.
RUNNER_SHA256=f959dbe3ace5e5a606cddbdd3ea71f0fedaffcb9b65e1d1e12732a4282287c35
# Only system folders: the jobs bring their own Node and pnpm, and a folder in
# another account's home would be unreadable anyway.
RUNNER_PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

die() { printf >&2 'fork-mac-runner-user: %s\n' "$1"; exit 1; }
home_of() { dscl . -read "/Users/$1" NFSHomeDirectory | sed 's/^NFSHomeDirectory: //'; }
as_runner() { sudo -u "$RUNNER_USER" -H env PATH="$RUNNER_PATH" "$@"; }

TOKEN_FILE=
while [ $# -gt 0 ]; do
  case "$1" in
    --token-file) TOKEN_FILE=${2:-}; shift 2 ;;
    *) die "unknown argument $1" ;;
  esac
done

[ "$(uname -s)" = Darwin ] || die "this sets up a Mac runner; run it on the Mac."
[ "$(id -u)" = 0 ] || die "run it with sudo."
CREW_USER=${SUDO_USER:-}
[ -n "$CREW_USER" ] && [ "$CREW_USER" != root ] || die "run it with sudo from the account the runner ran as."
[ "$CREW_USER" != "$RUNNER_USER" ] || die "run it from the account the runner ran as, not $RUNNER_USER."
[ -n "$TOKEN_FILE" ] && [ -f "$TOKEN_FILE" ] || die "--token-file must name the file holding a registration token."
ACTIONS_RUNNER_INPUT_TOKEN=$(tr -d '[:space:]' <"$TOKEN_FILE")
rm -f "$TOKEN_FILE"
[ -n "$ACTIONS_RUNNER_INPUT_TOKEN" ] || die "the token file was empty."
# config.sh reads any ACTIONS_RUNNER_INPUT_<argument> variable as that argument.
export ACTIONS_RUNNER_INPUT_TOKEN

CREW_HOME=$(home_of "$CREW_USER")
CREW_UID=$(id -u "$CREW_USER")
# macOS makes a home drwxr-x--- with the group staff, which every local user
# is in, so a second user could list it and read whatever it left group-readable.
chmod go-rwx "$CREW_HOME"
echo "Home of $CREW_USER is now $(stat -f %Sp "$CREW_HOME")."

if ! id "$RUNNER_USER" >/dev/null 2>&1; then
  echo "Creating the standard user $RUNNER_USER. Choose its password; you type it again to log it in."
  # sysadminctl's own password prompt echoes what is typed.
  if [ -t 0 ]; then trap 'stty echo' EXIT; stty -echo; fi
  # It can end with a non-fatal Error:-14987 having made the user, so the id
  # check below decides whether it worked.
  sysadminctl -addUser "$RUNNER_USER" -fullName "Fork CI runner" -password - || true
  if [ -t 0 ]; then stty echo; trap - EXIT; echo; fi
fi
id "$RUNNER_USER" >/dev/null 2>&1 || die "the user $RUNNER_USER was not created."
if dseditgroup -o checkmember -m "$RUNNER_USER" admin >/dev/null 2>&1; then
  die "$RUNNER_USER is an administrator; a runner user must be a standard user."
fi
RUNNER_HOME=$(home_of "$RUNNER_USER")
RUNNER_UID=$(id -u "$RUNNER_USER")
[ -d "$RUNNER_HOME" ] || createhomedir -c -u "$RUNNER_USER" >/dev/null
[ -d "$RUNNER_HOME" ] || die "no home folder for $RUNNER_USER."
chmod go-rwx "$RUNNER_HOME"

RUNNER_DIR="$RUNNER_HOME/actions-runner"
if [ ! -x "$RUNNER_DIR/config.sh" ]; then
  tarball="actions-runner-osx-x64-$RUNNER_VERSION.tar.gz"
  as_runner mkdir -p "$RUNNER_DIR"
  as_runner curl -fsSL -o "$RUNNER_DIR/$tarball" \
    "https://github.com/actions/runner/releases/download/v$RUNNER_VERSION/$tarball"
  echo "$RUNNER_SHA256  $RUNNER_DIR/$tarball" | shasum -a 256 -c - >/dev/null ||
    die "the runner download does not match its published checksum."
  as_runner tar -xzf "$RUNNER_DIR/$tarball" -C "$RUNNER_DIR"
  as_runner rm -f "$RUNNER_DIR/$tarball"
fi

LABEL="actions.runner.$(echo "${REPO_URL#https://github.com/}" | tr / -).$RUNNER_NAME"
OLD_PLIST="$CREW_HOME/Library/LaunchAgents/$LABEL.plist"
OLD_DIR=
if [ -f "$OLD_PLIST" ]; then
  OLD_DIR=$(/usr/libexec/PlistBuddy -c 'Print :WorkingDirectory' "$OLD_PLIST" 2>/dev/null || true)
  # Stopping the old listener cancels a job it is running, so let one finish.
  while pgrep -u "$CREW_USER" -f 'Runner.Worker' >/dev/null; do
    echo "Waiting for the job running as $CREW_USER to finish (Ctrl-C stops the move)."
    sleep 20
  done
  launchctl bootout "gui/$CREW_UID/$LABEL" 2>/dev/null || true
  rm -f "$OLD_PLIST"
  echo "Stopped the runner that ran as $CREW_USER."
fi

if [ ! -f "$RUNNER_DIR/.runner" ]; then
  # --replace takes over the old registration of the same name, which also
  # makes the old copy's saved credentials useless.
  (cd "$RUNNER_DIR" && sudo -u "$RUNNER_USER" -H --preserve-env=ACTIONS_RUNNER_INPUT_TOKEN \
    env PATH="$RUNNER_PATH" ./config.sh --unattended --replace \
    --url "$REPO_URL" --name "$RUNNER_NAME" --labels "$LABELS" --work _work)
fi
unset ACTIONS_RUNNER_INPUT_TOKEN

PLIST="$RUNNER_HOME/Library/LaunchAgents/$LABEL.plist"
if [ ! -f "$PLIST" ]; then
  (cd "$RUNNER_DIR" && as_runner ./svc.sh install)
  # Desktop journeys open windows, which needs the user's login session; an
  # agent loaded anywhere else would take those jobs and fail them.
  as_runner /usr/libexec/PlistBuddy -c 'Add :LimitLoadToSessionType string Aqua' "$PLIST"
fi

if [ -n "$OLD_DIR" ] && [ -f "$OLD_DIR/.runner" ] && [ -x "$OLD_DIR/config.sh" ] &&
   [ "${OLD_DIR#"$CREW_HOME"/}" != "$OLD_DIR" ]; then
  rm -rf "$OLD_DIR"
  echo "Removed the old runner folder $OLD_DIR."
fi

if launchctl print "gui/$RUNNER_UID" >/dev/null 2>&1; then
  launchctl bootstrap "gui/$RUNNER_UID" "$PLIST" 2>/dev/null ||
    launchctl kickstart -k "gui/$RUNNER_UID/$LABEL"
  echo "The runner is running as $RUNNER_USER."
else
  echo "Log $RUNNER_USER in once (fast user switching or Screen Sharing), then switch back;"
  echo "the runner starts in that session, and again whenever $RUNNER_USER logs in."
fi
