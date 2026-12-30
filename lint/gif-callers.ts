// Rules for callers of jbhirsh/ci's PR GIF workflows (ci#92), app and own (ci#176). lint/actions.ts
// runs them. A wrong copy puts BOT_PR_TOKEN, which alone attaches files, in a run
// holding PR code, or wakes nothing. So they are checked as defence in depth. gif/callers/ holds the
// shape, synced per sync/manifest.json.
//
// Pure functions over the parsed workflow, so a test can mutate the canonical copies and see each
// rule fail.

export type Doc = Record<string, unknown>;

const isObject = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The workflow's trigger names (`on:`; the yaml package reads YAML 1.2, where
 * `on` is a plain key).
 */
export function triggers(doc: Doc): Set<string> {
  const on = doc.on;
  if (typeof on === 'string') return new Set([on]);
  if (Array.isArray(on)) return new Set(on.map(String));
  return new Set(isObject(on) ? Object.keys(on as Doc) : []);
}

const squash = (expression: unknown) => String((expression as string | undefined) ?? '').replace(/\s+/g, '');

/** The token expression a recording caller may pass. */
const EVENT = "${{ github.event_name == 'workflow_dispatch' && secrets.BOT_PR_TOKEN || '' }}";
const EVENT_ONLY = squash(EVENT);

/**
 * Problems in one job that calls a PR GIF workflow.
 *
 * @param where
 * @param kind
 * @param job
 * @param doc the whole workflow
 * @param appNames the names of the app's workflows, when known
 */
function lintJob(where: string, kind: 'record' | 'attach', job: Doc, doc: Doc, appNames: Set<string> | null): string[] {
  const errors: string[] = [];
  const on = triggers(doc);
  const secrets = job.secrets;
  if (secrets === 'inherit') errors.push(`${where}: \`secrets: inherit\` hands every secret to it`);
  if (on.has('pull_request_target')) {
    errors.push(`${where}: pull_request_target runs with secrets in the PR's reach: never`);
  }
  const permissions = isObject(job.permissions) ? (job.permissions as Doc) : {};
  const token = (isObject(secrets) ? (secrets as Doc)['bot-token'] : undefined) as string | undefined;
  const caller = { where, permissions, token };
  if (kind === 'record') {
    /** The workflow runs only when started by hand (sift: its CI is the recording). */
    const manual = on.size === 1 && on.has('workflow_dispatch');
    errors.push(...recordingProblems(caller, manual));
  } else errors.push(...attachingProblems(caller, { on, doc, appNames }));
  return errors;
}

type Caller = { where: string; permissions: Doc; token: string | undefined };

/** What a caller of the recording workflow may not grant or pass. */
function recordingProblems({ where, permissions, token }: Caller, manual: boolean): string[] {
  const errors: string[] = [];
  const allowed = manual ? ['contents', 'actions', 'pull-requests'] : ['contents'];
  for (const [name, level] of Object.entries(permissions)) {
    const ok = allowed.includes(name) && (name === 'actions' || level === 'read');
    if (!ok) errors.push(`${where}: permission \`${name}: ${String(level)}\` isn't allowed on the recording caller`);
  }
  if (permissions.contents !== 'read') {
    errors.push(`${where}: the recording caller needs \`contents: read\``);
  }
  if (!manual && token !== undefined && squash(token) !== EVENT_ONLY) {
    errors.push(
      `${where}: bot-token must be empty unless the event is workflow_dispatch: ${EVENT}, not ${String(token)}`,
    );
  }
  return errors;
}

/** Problems in how a caller of the attaching workflow is woken, and in what it grants and passes. */
function attachingProblems(
  caller: Caller,
  { on, doc, appNames }: { on: ReturnType<typeof triggers>; doc: Doc; appNames: Set<string> | null },
): string[] {
  return [...wakeProblems(caller.where, { on, doc, appNames }), ...grantProblems(caller)];
}

function wakeProblems(
  where: string,
  { on, doc, appNames }: { on: ReturnType<typeof triggers>; doc: Doc; appNames: Set<string> | null },
): string[] {
  const errors: string[] = [];
  if (!(on.size === 1 && on.has('workflow_run'))) {
    errors.push(
      `${where}: the attach caller runs only on \`workflow_run\` (this copy has ${[...on].join(', ') || 'no trigger'}): any other trigger runs a branch's copy with the token`,
    );
  }
  const run = isObject(doc.on) ? (doc.on as Doc).workflow_run : undefined;
  const wanted = isObject(run) ? (run as Doc).workflows : undefined;
  const listed = (Array.isArray(wanted) ? wanted : typeof wanted === 'string' ? [wanted] : []).map(String);
  if (!on.has('workflow_run') || listed.length === 0) {
    errors.push(
      `${where}: the attach caller is woken by \`workflow_run\` with \`workflows:\` naming the recording workflow`,
    );
  } else if (appNames) {
    for (const name of listed) {
      if (!appNames.has(name))
        errors.push(`${where}: workflow_run waits for "${name}", which no workflow of the app is named`);
    }
  }
  return errors;
}

function grantProblems({ where, permissions, token }: Caller): string[] {
  const errors: string[] = [];
  /** What the reusable workflow's jobs ask for, and no more. */
  const grants: [string, string[]][] = [
    ['contents', ['read']],
    ['pull-requests', ['read']],
    ['actions', ['read', 'write']],
    ['statuses', ['write']],
  ];
  for (const [name, wants] of grants) {
    if (!wants.includes(String(permissions[name]))) {
      errors.push(`${where}: the attach caller must grant \`${name}: ${wants[0]}\`, or its run fails at startup`);
    }
  }
  for (const name of Object.keys(permissions)) {
    if (!grants.some(([granted]) => granted === name)) {
      errors.push(`${where}: the attach caller must not grant \`${name}\`: it asks for none`);
    }
  }
  if (squash(token) !== squash('${{ secrets.BOT_PR_TOKEN }}')) {
    errors.push(
      `${where}: the attach caller must pass \`bot-token: \${{ secrets.BOT_PR_TOKEN }}\`, the only token that may attach files`,
    );
  }
  return errors;
}

/**
 * A job's steps in order, with a `parallel:` block's steps in its place.
 */
export function stepsOf(job: Doc): Doc[] {
  const flat = (steps: unknown): Doc[] =>
    (Array.isArray(steps) ? steps : []).flatMap((step) => {
      const own = isObject(step) ? (step as Doc) : {};
      return Array.isArray(own.parallel) ? flat(own.parallel) : [own];
    });
  return flat(job.steps);
}

/** Whether a job's steps run jbhirsh/ci's recorder, the PR's code. */
const runsRecorder = (job: Doc) => stepsOf(job).some((step) => /^jbhirsh\/ci\/gif\/record@/i.test(String(step.uses)));

/**
 * Problems in a job that records a PR's GIFs in its own steps. It runs the PR's code (ci#230), so
 * it may hold no secret and nothing past `contents: read`.
 *
 * @param where
 * @param job
 * @param doc the whole workflow
 */
function lintRecorder(where: string, job: Doc, doc: Doc): string[] {
  const errors: string[] = [];
  if (triggers(doc).has('pull_request_target')) {
    errors.push(`${where}: pull_request_target runs with secrets in the PR's reach: never`);
  }
  const permissions = isObject(job.permissions) ? (job.permissions as Doc) : {};
  for (const [name, level] of Object.entries(permissions)) {
    if (name !== 'contents' || level !== 'read') {
      errors.push(
        `${where}: permission \`${name}: ${String(level)}\` isn't allowed on the recording job, which runs the PR's code`,
      );
    }
  }
  if (permissions.contents !== 'read') {
    errors.push(`${where}: the recording job needs \`contents: read\``);
  }
  if (/\bsecrets\b/.test(JSON.stringify(job))) {
    errors.push(`${where}: the recording job names a secret, and it runs the PR's code`);
  }
  return errors;
}

/**
 * Problems in an app workflow's calls of the PR GIF workflows.
 *
 * @param file
 * @param doc the parsed workflow
 * @param appNames the names of the app's workflows
 */
export function lintGifCallers(file: string, doc: Doc, appNames: Set<string> | null = null): string[] {
  const jobs = isObject(doc.jobs) ? (doc.jobs as Doc) : {};
  const errors: string[] = [];
  for (const [id, raw] of Object.entries(jobs)) {
    const job = isObject(raw) ? (raw as Doc) : {};
    // The reusable workflows run it too, with what their caller grants.
    if (runsRecorder(job) && !triggers(doc).has('workflow_call'))
      errors.push(...lintRecorder(`${file}: job ${id}`, job, doc));
    // Callers are found by what they `uses`, never by file name. A local call is refused, as every
    // caller names `jbhirsh/ci/...@main` and none may slip past these rules.
    const local = /^\.\/\.github\/workflows\/(pr-gif|pr-gif-attach)\.yml$/i.exec(String(job.uses));
    if (local) {
      errors.push(
        `${file}: job ${id}: call \`jbhirsh/ci/.github/workflows/${local[1]}.yml@main\`, as the apps do, not \`${String(job.uses)}\`, which no rule here checks`,
      );
      continue;
    }
    const m = /^jbhirsh\/ci\/\.github\/workflows\/(pr-gif|pr-gif-attach)\.yml@/i.exec(String(job.uses));
    if (!m) continue;
    errors.push(...lintJob(`${file}: job ${id}`, m[1] === 'pr-gif' ? 'record' : 'attach', job, doc, appNames));
  }
  return errors;
}
