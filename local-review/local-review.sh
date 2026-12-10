#!/usr/bin/env bash
# Runs an app's branch on the owner's Mac and keeps it current: one command for a Remote
# Control helper session to start, so a cloud thread only pushes. Read
# claude-rules/LOCAL-REVIEW.md first; it says when to use this and what the owner sees.
#
#   local-review.sh start <branch>   fetch <branch>, serve it, then follow it every 30 s
#   local-review.sh stop             stop the server and the follower this script started
#   local-review.sh status           the commit served, the address, and whether both run
#
# Run it from the app's own folder on the Mac (no clone). The branch is served from a
# separate git worktree, ../<repo>-local-review, so the owner's working folder, branch and
# staged changes are never touched. Nothing is pushed and no branch is deleted. The worktree
# is reset hard to the branch each time it moves; untracked files, vite.local.config.ts
# included, are kept.
#
# The server is the app's Vite dev server with vite.local.config.ts, which this script
# writes into the worktree: the app's own config plus a proxy of /api to the branch's Vercel
# preview (below), so the page shows the preview database's data. A signed-in session can't
# exist on localhost (its cookie belongs to the live host), so every owner-only call, a vote
# or a save included, is refused: the copy reads, never writes.
# The 30-second follow is a poll on purpose, by the owner's decision (2026-12-10): nothing can
# reach the Mac when the cloud session pushes (it can't message this helper, and the Mac has
# no address GitHub could call), and she won't send "pull" after each push. It runs on her
# machine only, never in CI, a test or a workflow.
# Settings (environment): PORT (5173), LOCAL_API_ORIGIN, LOCAL_REVIEW_INTERVAL (30 seconds),
# LOCAL_REVIEW_DEV (the command that starts the server, in place of Vite's).
set -euo pipefail

cmd="${1:-}"
branch="${2:-}"
here="$(git rev-parse --show-toplevel)"
repo="$(basename "$here")"
tree="$(dirname "$here")/$repo-local-review"
state="$tree.state"
port="${PORT:-5173}"
interval="${LOCAL_REVIEW_INTERVAL:-30}"

# The branch's own Vercel preview serves /api over the preview database, so edits made on
# preview show here. Previews sit behind Vercel login: a Protection Bypass secret for the
# project (Vercel, Settings, Deployment Protection) goes in ~/.local-review-bypass/<repo>
# (one line, chmod 600) or LOCAL_REVIEW_BYPASS, and is sent as x-vercel-protection-bypass.
# LOCAL_API_ORIGIN replaces the target (the live site, say), with no secret needed.
project_for() {
  case "$repo" in
    BoardGames) echo board-games ;;
    fog-and-frontier) echo fog-and-frontier ;;
    *) echo "$repo" ;;
  esac
}

preview_origin() {
  local slug; slug="$(echo "$branch" | tr 'A-Z' 'a-z' | sed 's/[^a-z0-9]/-/g')"
  echo "https://$(project_for)-git-$slug-jbhirshs-projects.vercel.app"
}

write_config() {
  local api bypass="$HOME/.local-review-bypass/$repo"
  if [ -n "${LOCAL_API_ORIGIN:-}" ]; then
    api="$LOCAL_API_ORIGIN"
  else
    api="$(preview_origin)"
    [ -n "${LOCAL_REVIEW_BYPASS:-}" ] || [ -s "$bypass" ] \
      || { echo "No bypass secret for $api: put the project's Protection Bypass secret in $bypass (chmod 600), or set LOCAL_API_ORIGIN" >&2; exit 1; }
  fi
  cat > "$tree/vite.local.config.ts" <<TS
import { readFileSync } from 'node:fs';
import { defineConfig, mergeConfig } from 'vite';
import app from './vite.config.ts';

// The app's own config, plus /api served by '$api' (written by local-review.sh).
const secret = process.env.LOCAL_REVIEW_BYPASS ?? (() => {
  try { return readFileSync('$bypass', 'utf8').trim(); } catch { return ''; }
})();
export default defineConfig(async (env) =>
  mergeConfig(typeof app === 'function' ? await app(env) : app, {
    server: {
      host: '127.0.0.1',
      proxy: {
        '/api': {
          target: '$api',
          changeOrigin: true,
          secure: true,
          headers: secret ? { 'x-vercel-protection-bypass': secret } : {},
        },
      },
    },
  }),
);
TS
}

sync_tree() {
  git -C "$here" fetch --quiet origin "$branch"
  local tip; tip="$(git -C "$here" rev-parse "origin/$branch")"
  [ "$(git -C "$tree" rev-parse HEAD)" = "$tip" ] && return 1
  local before; before="$(git -C "$tree" rev-parse "HEAD:package-lock.json")"
  git -C "$tree" reset --hard --quiet "$tip"
  if [ "$before" != "$(git -C "$tree" rev-parse "HEAD:package-lock.json")" ]; then
    (cd "$tree" && npm ci --no-audit --no-fund)
  fi
  echo "$(date +%T) now on ${tip:0:7}" >> "$state/follow.log"
}

case "$cmd" in
  start)
    [ -n "$branch" ] || { echo "usage: local-review.sh start <branch>" >&2; exit 2; }
    node -e 'process.exit(+process.versions.node.split(".")[0] >= 24 ? 0 : 1)' \
      || { echo "Node 24 or newer is needed; this is $(node -v)" >&2; exit 1; }
    "$0" stop >/dev/null 2>&1 || true
    mkdir -p "$state"
    git -C "$here" fetch --quiet origin "$branch"
    [ -d "$tree" ] || git -C "$here" worktree add --detach --quiet "$tree" "origin/$branch"
    git -C "$tree" reset --hard --quiet "origin/$branch"
    (cd "$tree" && npm ci --no-audit --no-fund)
    write_config
    echo "$branch" > "$state/branch"
    echo "$port" > "$state/port"
    (cd "$tree" && exec ${LOCAL_REVIEW_DEV:-npx vite --config vite.local.config.ts --port "$port" --strictPort} \
      > "$state/server.log" 2>&1) &
    echo $! > "$state/server.pid"
    (while sleep "$interval"; do sync_tree || true; done) > "$state/follow.out" 2>&1 &
    echo $! > "$state/follow.pid"
    echo "serving $(git -C "$tree" rev-parse --short HEAD) of $branch at http://localhost:$port"
    ;;
  stop)
    for p in server follow; do
      [ -f "$state/$p.pid" ] && { pkill -P "$(cat "$state/$p.pid")" 2>/dev/null || true
        kill "$(cat "$state/$p.pid")" 2>/dev/null || true; rm -f "$state/$p.pid"; }
    done
    echo stopped
    ;;
  status)
    for p in server follow; do
      if [ -f "$state/$p.pid" ] && kill -0 "$(cat "$state/$p.pid")" 2>/dev/null; then echo "$p: running"; else echo "$p: not running"; fi
    done
    [ -d "$tree" ] || { echo "not started"; exit 0; }
    echo "commit: $(git -C "$tree" rev-parse --short HEAD) of $(cat "$state/branch")"
    echo "address: http://localhost:$(cat "$state/port")"
    ;;
  *) echo "usage: local-review.sh start <branch> | stop | status" >&2; exit 2 ;;
esac
