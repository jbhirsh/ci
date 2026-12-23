<!--
The task Claude autofix's scheduled mode (jbhirsh/ci autofix/scheduled) gets
when the weekly Semgrep scan of an app's main finds something (ci#290), the
same in every app: its `semgrep-autofix.yml` (jbhirsh/ci
sync/callers/semgrep-autofix.yml) passes `task_from: ci`. The globs a fix may
change are the scan's `allowed` output (semgrep/scan.ts); keep what this says
in step with that job's `refused` and `refused_lines`. -->

The weekly Semgrep scan (jbhirsh/ci `semgrep/scan.ts`) runs Semgrep's registry
rules (`--config auto`) over the app's main. It leaves out a short shared
allowlist of rules that conflict with a convention all the apps chose. A pull
request with any of these findings could not merge. So each is either a new
registry rule matching code already merged, or code that reached main another
way. The report above lists them: rule, file, line and Semgrep's message.

- **You can't run Semgrep in this pass** (it isn't installed, and your
  commands are git, npm, npx and make). Read each rule's message, and the rule
  itself where the message isn't enough. Its id names it in the registry:
  `semgrep.dev/r/<id>`. Fix the code so the rule no longer matches. The
  recheck job proves it, running the same scan on your change.
- **A real finding** (the code does what the rule warns of): fix it the way
  the rule's message says. Make the smallest change that does, with a test
  where the behaviour changes. Run the app's own tests and checks.
- **A false positive.** The rule matches, but the code is safe, for a reason
  you can state. Change nothing for it, and say why in `findings.md`, with the
  rule's id. The owner can then add it to `EXCLUDED_RULES` in jbhirsh/ci's
  `semgrep/scan.ts`, where every app's allowlist is. Never use `nosemgrep`:
  the scan ignores it, and a patch adding one is refused. Never use
  `.semgrepignore`.
- **A finding in a workflow file** (`.github/`): no fix may change one, so
  it's findings, with the change you'd make.
- Several findings of one rule are one fix where the code allows.
