#!/usr/bin/env bash
# The check step of action.yml. Its inputs are the ONRECORD_ variables.
set -euo pipefail
shopt -s nullglob

fail() {
  echo "::error title=onrecord::$1"
  exit 2
}

# One value per line, without the spaces around it and without empty lines.
lines() {
  sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e '/^$/d' <<<"$1"
}

# Older versions would read ** as *, and miss files.
shopt -s globstar 2>/dev/null || [[ $ONRECORD_FILES != *'**'* ]] || fail '** in files needs Bash 4 or newer'

files=()
while IFS= read -r pattern; do
  # Without IFS the pattern is expanded, but not split at spaces.
  IFS=
  # shellcheck disable=SC2206
  matches=($pattern)
  unset IFS
  [[ ${#matches[@]} -gt 0 ]] || fail "no file matches $pattern"
  files+=("${matches[@]}")
done < <(lines "$ONRECORD_FILES")
[[ ${#files[@]} -gt 0 ]] || fail 'files is empty'

# "--name=value", so that no value is read as an option.
args=("--format=$ONRECORD_FORMAT")
[[ -z $ONRECORD_CONFIG ]] || args+=("--config=$ONRECORD_CONFIG")
while IFS= read -r tool; do
  args+=("--require=$tool")
done < <(lines "$ONRECORD_REQUIRE")

flag() {
  case $2 in
    true) args+=("--$1") ;;
    false) ;;
    *) fail "$1 must be true or false, not \"$2\"" ;;
  esac
}
flag fail-on-unverified "$ONRECORD_FAIL_ON_UNVERIFIED"
flag fail-on-unclaimed-effects "$ONRECORD_FAIL_ON_UNCLAIMED_EFFECTS"
flag fail-on-repeated-calls "$ONRECORD_FAIL_ON_REPEATED_CALLS"
flag allow-recovered-calls "$ONRECORD_ALLOW_RECOVERED_CALLS"

# Results quote the agent. The runner must not take that text for its commands.
token=$(node -p 'require("node:crypto").randomUUID()')
echo "::stop-commands::$token"
code=0
node "$(dirname "$0")/../packages/cli/bin/onrecord.js" check "${args[@]}" -- "${files[@]}" </dev/null 2>&1 || code=$?
echo "::$token::"

[[ $code -ne 1 ]] || echo '::error title=onrecord::At least one run is not verified.'
exit "$code"
