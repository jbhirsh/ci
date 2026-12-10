# Sourced by an app's .githooks/pre-push (synced from jbhirsh/ci's
# sync/githooks/typecov.sh: change it there, never in an app).
#
# CI's Type coverage step (`npm run typecov`, 100%) has a local twin here, run
# beside the tests and the build rather than after them: it only reads the
# tsconfig projects, so it overlaps them instead of adding to them.
#
#   . "$(git rev-parse --show-toplevel)/.githooks/typecov.sh"
#   trap typecov_stop EXIT     # or call typecov_stop at the end of your own trap
#   typecov_start              # before the slow steps
#   ...                        # tests, build
#   typecov_wait || exit 1     # after them: prints the findings when it failed
#
# Plain sh, as the sync writes plain files only (never a mode): source it, don't run it.

typecov_pid=
typecov_log=

typecov_start() {
  typecov_log=$(mktemp)
  echo "▶ pre-push: type coverage (in parallel)"
  npm run -s typecov >"$typecov_log" 2>&1 &
  typecov_pid=$!
}

# Kills a run still going (an earlier step failed) and removes its log.
typecov_stop() {
  [ -n "$typecov_pid" ] && kill "$typecov_pid" 2>/dev/null
  [ -n "$typecov_log" ] && rm -f "$typecov_log"
  typecov_pid=
  typecov_log=
  return 0
}

# Waits for the run typecov_start began; returns its status.
typecov_wait() {
  [ -n "$typecov_pid" ] || return 0
  if wait "$typecov_pid"; then
    typecov_pid=
    echo "✔ pre-push: type coverage"
    return 0
  fi
  typecov_pid=
  cat "$typecov_log"
  echo "✖ pre-push: type coverage failed: an identifier is typed any (the list above names each one)"
  return 1
}
