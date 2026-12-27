# Reviewing a feature live on the owner's Mac

This is for a UI change the owner wants to click through, not read about. The app's own dev
server runs on her Mac and follows a branch the cloud session pushes. It shows in her desktop
app's browser pane.

Every push appears by itself, with no PR, no CI and no artifact publish. This file is not
loaded in every session. Read it when she asks for a live copy, or when a screen change is
ready to look at. It works for BoardGames and fog-and-frontier. Sift is an iOS app with no dev
server: use its Simulator flows instead.

## How it fits together

1. **A throwaway branch, no PR.** The cloud session pushes to `claude/local-run-<topic>` (the
   first one is `claude/local-run-temp`). CI and eval workflows run only on a PR or on `main`.
   So a push there costs nothing (a Vercel preview may build). The owner chose to keep these
   branches: never delete one.

   Its push is quick too:
   - The push preflight hook skips a `HEAD:refs/heads/claude/local-run-*` push.
   - Each app's `.githooks/pre-push` skips its tests, build and type coverage for one. The
     pre-commit lint and typecheck still run at commit.
   - Every other branch keeps the full checks, so nothing reaches a PR without them.

2. **A helper on the Mac.** A Remote Control session in her existing app folder (no clone) runs
   `local-review/local-review.sh` from this repo. It serves a separate git worktree, so her
   working folder, branch and staged changes are never touched. It fetches the branch every 5
   seconds, hard-resetting to it and running `npm ci` when the lockfile changed. Vite
   hot-reloads each change.
3. **Her browser pane.** The page is `http://localhost:5173` in the desktop app's built-in
   browser. The cloud session can drive the same pane with the Claude_Browser tools (read the
   `built-in-browser` skill first). The pointer icon at the right end of the pane's URL bar
   lets her pick an element to talk about. The comment pointer of a published artifact page
   doesn't exist on localhost.

## Steps

1. **Ask once.** Say what this is and that the helper needs the Mac's Remote Control. Don't
   start one she hasn't approved (`list_devices` shows her approved folders).
2. **Push** the work, after committing, with Node 24 first on `PATH`. Otherwise the pre-push
   unit tests fail on `evalRun` and `evalGrading`:

   ```sh
   N=$(dirname $(npx -y node@24 -p "process.execPath"))
   PATH=$N:$PATH git push origin HEAD:refs/heads/claude/local-run-temp
   ```

3. **Start the helper** with `start_remote_control`, `folder` the app's folder on the Mac, and
   the instructions below. Put the contents of `local-review/local-review.sh` after them. The
   Mac has no clone of this repo, and the cloud session can't copy a file to it:

   ```text
   Run the app on this Mac and keep it on a branch. Don't touch this folder's branch or staged
   changes, never push, never delete a branch. Save the script below as
   ~/local-review.sh (chmod +x), then from this folder run
   `~/local-review.sh start claude/local-run-temp` and report the commit and address it prints.
   Keep the session open: the script's background loop follows the branch every 5 seconds.
   To stop it later, run `~/local-review.sh stop`. Then check that the page loads and report
   any console errors.
   ```

4. **Open the pane** at `http://localhost:5173`, check the page loads, and tell her it is
   ready. From then on, push to the same branch and tell her it updated; nobody says "pull".
5. **When she is done**, stop the helper (`stop_remote_control`, or `local-review.sh stop`
   through her own message). Stopping returns the folder tools.

## Traps

- **The 5-second follow is a poll on purpose.** It is an exception to "No fixed-time waits"
  that Jess chose (2026-12-10). Nothing can notify her Mac of a push, and she won't say "pull"
  each time. It runs only on her machine, never in CI, a test or a workflow.
- **The cloud session can't message the helper.** Only the owner's own messages reach it, so
  the script's loop does the pulling. Any change to the helper is a message from her.
- **The copy reads the preview database.** `/api` is proxied to the branch's own Vercel preview
  (`<project>-git-<branch>-jbhirshs-projects.vercel.app`), so data edited on preview shows.
  - **Previews sit behind Vercel login.** The owner puts the project's Protection Bypass secret
    in `~/.local-review-bypass/<repo>` (one line, `chmod 600`). The script sends it as
    `x-vercel-protection-bypass`. Without it `start` refuses and says so.
  - `LOCAL_API_ORIGIN` points at the live site instead.
  - **It never writes.** Game data and art are real, but her session cookie belongs to the live
    host. So votes, saves and every owner-only call fail.
  - Box-art edge colours, expansion labels and nested keywords can be blank for the same
    reason. They come from data the live API serves differently. Say so before she asks.
- **Her pushes of the app folder are untouched**: the worktree is `../<repo>-local-review`, its
  logs `../<repo>-local-review.state/`.
- **Node 24 is needed** on the Mac too: the script refuses an older one and says so.
- **Run only the script's server.** A second dev server in her app folder has no `/api` proxy.
  So Vite tries to open `api/graphql.ts?query=…` as a file and fails with `ENAMETOOLONG`. Stop
  any other one; the script's config proxies `/api` (to the branch's preview) before Vite
  serves files.
- **One branch name per thread** when several threads review at once. The port is the same, so
  stop one helper before starting another (`PORT=5174` for a second).
- **A live copy doesn't replace the screens review.** For a plan that changed a screen, the
  review page of finished screens still applies. So does the owner's "Screens approved" tick
  (`FEATURES.md`, step 10).
