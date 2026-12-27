<!--
The task Claude autofix's scheduled mode (jbhirsh/ci autofix/scheduled) gets
when the weekly audit finds something (ci#291), the same in every app: each of
the app's three autofix jobs in weekly-audit.yml passes `task_from: ci` and
`task: audit/autofix.md`, and its `name` (`audit-knip`, `audit-jscpd` or
`audit-lychee`) says which check this pass is for. Its recheck is
`node "$CI_DIR/audit/run.ts" recheck <check>`, then the app's tests. The check runs first,
before the fixed tree's own code does. Deleting code can break tests. -->

The weekly audit (jbhirsh/ci `audit/run.ts`) runs three checks over the whole
repository, each keeping one tracking issue labelled `weekly-audit`. This pass
is for the one the check's name above (`CHECK`) gives: `audit-knip`,
`audit-jscpd` or `audit-lychee`. The report is that check's issue body as this
week's audit wrote it. The shared rule: **fix the findings rather than
suppress them**; the audit is expected to report nothing.

- **Edit only what this check needs.** The app's job limits the files, and a fix outside them is
  refused. `audit-knip` and `audit-jscpd` change source, tests and scripts. `audit-lychee` changes
  Markdown and `.lycheeignore`. Anything else goes in `findings.md`.
- **At most 15 findings a pass**, the plainest first. Say in `pr.md` which
  ones you fixed, and in `findings.md` which are left and why. `findings.md`
  becomes a comment on the tracking issue, never a second issue.
- The recheck job runs the check again on your change, with no token. It
  passes when there are fewer findings than the audit's and none it didn't
  have. Then it runs the app's tests. A fix that moves a finding
  elsewhere, or breaks a test, fails it.
- Run the app's own tests and checks on what you change.

**Dead code (`audit-knip`).** knip's report, with the app's knip config
(`knip.json` or `knip.jsonc`).

- An unused export, type or file: delete it, and what only it used.
- An unused dependency: say so in `findings.md`; `package.json` is out of this
  pass's reach.
- Something used in a way knip can't see (a file a tool loads by name):
  findings, saying how it's used. Never add an `ignore*` option, a loosened
  rule or an `@public` tag (the audit fails on one). The knip config is out of
  reach.

**Duplicated code (`audit-jscpd`).** jscpd's clones, with the app's
`.jscpd.json`.

- A real duplicate: pull it into one shared function or component beside its
  users, and have both call it. Behaviour must not change: the tests that
  cover each copy still pass, unchanged.
- A repeat that reads better spelled out twice, such as two tests' setup:
  leave it, and say why in `findings.md`. A person decides whether to ignore it.

**Broken links (`audit-lychee`).** lychee's broken links in the Markdown, by
doc.

- A moved page: the new URL, from the site itself. This pass has no web, so
  only if the repo already names it. Or remove the link and reword its
  sentence.
- A missing local file or anchor: the right path or heading.
- A host that refuses scripts but works in a browser: a line in
  `.lycheeignore`. Give the reason in a comment above it.
- A link you can't replace without the web: findings.
