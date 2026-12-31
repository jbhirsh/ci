// A Playwright reporter that says how far a screenshot job is (ci#435). Synced to the apps.
// - It logs tests done out of all, reading the crawl's lines too.
// - With ROW_TOKEN, it writes this job's count in the PR's row: "Screenshots: P1 63/140 · P2 done".
// - A crashed check (`crashLine`) stops its job, then through the row the others. Findings don't.
// - The code under test can read that token. So the branch rule takes the row only from the CI
//   app (lib/status-source.ts).

import type { FullResult, Reporter, Suite, TestCase } from '@playwright/test/reporter';

/** The least time between two posts. */
const EVERY_MS = 60_000;
/**
 * The repo's workflows share 1,000 calls an hour, the required statuses' posts among them. With
 * fewer left than this, only a job's last count is written.
 */
const SPARE_CALLS = 300;
/** How the line starts that a job prints when a screenshot check itself crashes. */
const CRASHED = 'screenshot check crashed: ';
/** A part's count once a check crashed in it, which turns the row red and stops the other parts. */
const CRASH = 'crashed';

/** The line to print for what a check threw, or '' when the page or browser went, not the check. */
export function crashLine(name: string, error: unknown): string {
  const [why = ''] = String(error instanceof Error ? error.message : error).split('\n');
  return /has been closed|crashed/i.test(why) ? '' : `${CRASHED}${name}: ${why.slice(0, 300)}`;
}

/** How the row begins: a screenshot run's state (visual-review/status.ts). */
const PREFIX = 'Screenshots: ';
/** One part's count in the row. */
const SEGMENT = /^P(\d+) (\S+)$/;

type Env = Record<string, string | undefined>;
type Options = {
  out?: (line: string) => void;
  env?: Env;
  fetch?: typeof fetch;
  now?: () => number;
  stop?: () => void;
};
type Status = {
  context: string;
  description: string | null;
  target_url?: string | null;
  creator?: { login?: string } | null;
};

export default class Progress implements Reporter {
  // By id, so a test run again counts once.
  private readonly done = new Set<string>();
  private total = 0;
  /** what the crawl last logged: "finding", then "63/140" */
  private crawl = '';
  private posted = -Infinity;
  private sending: Promise<void> = Promise.resolve();
  private failed = false;
  private left = Infinity;
  /** whether a check crashed here, and whether this run is stopping for a crash, here or elsewhere */
  private crashed = false;
  private stopped = false;
  private ended = false;
  private readonly out: (line: string) => void;
  private readonly env: Env;
  private readonly send: typeof fetch;
  private readonly now: () => number;
  private readonly stop: () => void;

  constructor(options: Options = {}) {
    this.out = options.out ?? ((line) => process.stdout.write(`${line}\n`));
    this.env = options.env ?? process.env;
    this.send = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    // As Ctrl-C: Playwright ends its workers, then writes its reports.
    this.stop = options.stop ?? (() => process.kill(process.pid, 'SIGINT'));
  }

  printsToStdio(): boolean {
    return false;
  }

  onBegin(_config: unknown, suite: Suite): void {
    this.total = suite.allTests().length;
    // A job that starts after another's crash stops before it shoots.
    if (this.posts()) this.queue(async () => this.heed(await this.read()));
  }

  onStdOut(chunk: string | Buffer): void {
    const crash = String(chunk)
      .split('\n')
      .find((line) => line.startsWith(CRASHED));
    if (crash && !this.stopped) {
      this.crashed = true;
      this.out(`::error::This run is stopping, as a ${crash}`);
      this.row(CRASH, true);
      this.halt();
    }
    const lines = [...String(chunk).matchAll(/^(?:shot (\d+) of (\d+)|(finding) routes: )/gm)];
    const last = lines.at(-1);
    if (!last) return;
    this.crawl = last[3] ?? `${last[1]}/${last[2]}`;
    this.row(this.crawl);
  }

  onTestEnd(test: Pick<TestCase, 'id'>): void {
    this.done.add(test.id);
    // One test says nothing: the crawl's own lines do.
    if (this.total <= 1) return;
    this.out(`progress: ${this.done.size} of ${this.total} tests`);
    if (!this.crawl) this.row(`${this.done.size}/${this.total}`);
  }

  async onEnd(result: Pick<FullResult, 'status'>): Promise<void> {
    this.ended = true;
    const count = result.status === 'passed' ? 'done' : this.stopped ? 'stopped' : 'failed';
    this.row(this.crashed ? CRASH : count, true);
    await this.sending;
  }

  /** Posts `count` as this job's part of the row, at most once in EVERY_MS until the last. */
  private row(count: string, last = false): void {
    if (!this.posts()) return;
    // A crashed part's count stays "crashed".
    if (this.crashed && count !== CRASH) return;
    if (!last && (this.left < SPARE_CALLS || this.now() - this.posted < EVERY_MS)) return;
    this.posted = this.now();
    const part = Number(this.env.ROW_PART);
    this.queue(async () => {
      await this.write(part, count);
      // Another part may have written over the last count: write it back once.
      if (last && (await this.read()).get(part) !== count) await this.write(part, count);
    });
  }

  private posts(): boolean {
    const { ROW_TOKEN, ROW_CONTEXT, ROW_PART } = this.env;
    return Boolean(ROW_TOKEN && ROW_CONTEXT && ROW_PART);
  }

  private queue(work: () => Promise<void>): void {
    this.sending = this.sending.then(async () => {
      try {
        await work();
      } catch (error) {
        // The row is a courtesy: the shots carry on.
        if (!this.failed) this.out(`progress: couldn't update the PR's row: ${String(error)}`);
        this.failed = true;
      }
    });
  }

  /** Stops this job's run once the row says another part's check crashed. */
  private heed(parts: Map<number, string>): void {
    if (this.stopped || this.ended || ![...parts.values()].includes(CRASH)) return;
    this.out("::error::Stopping: another job's screenshot check crashed. Re-run failed jobs once it's fixed.");
    this.halt();
  }

  private halt(): void {
    this.stopped = true;
    this.stop();
  }

  private async call(route: string, body?: Record<string, unknown>): Promise<unknown> {
    const { GITHUB_API_URL = 'https://api.github.com', GITHUB_REPOSITORY, ROW_TOKEN } = this.env;
    const answer = await this.send(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${ROW_TOKEN}`, accept: 'application/vnd.github+json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
    this.left = Number(answer.headers.get('x-ratelimit-remaining') ?? Infinity);
    return answer.json();
  }

  /** Each part's count, from the row as it stands: none when it holds other text. */
  private async read(): Promise<Map<number, string>> {
    const list = (await this.call(`commits/${this.env.GITHUB_SHA}/statuses?per_page=100`)) as Status[];
    // Newest first. Only this run's row, by the Actions token.
    // An earlier run's counts are stale. The CI app's rows say how a run started or ended.
    const run = this.runUrl();
    const row = list.find(
      (s) => s.context === this.env.ROW_CONTEXT && s.target_url === run && s.creator?.login === 'github-actions[bot]',
    );
    const parts = (row?.description ?? '')
      .replace(PREFIX, '')
      .split(' · ')
      .map((segment) => SEGMENT.exec(segment));
    return new Map(parts.flatMap((m) => (m ? [[Number(m[1]), String(m[2])]] : [])));
  }

  private runUrl(): string {
    const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT = '1' } = this.env;
    // A re-run's own address, so it doesn't stop for the crash the attempt before it left.
    const attempt = GITHUB_RUN_ATTEMPT === '1' ? '' : `/attempts/${GITHUB_RUN_ATTEMPT}`;
    return `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}${attempt}`;
  }

  private async write(part: number, count: string): Promise<void> {
    const parts = await this.read();
    this.heed(parts);
    parts.set(part, count);
    const { GITHUB_SHA, ROW_CONTEXT } = this.env;
    await this.call(`statuses/${GITHUB_SHA}`, {
      state: [...parts.values()].includes(CRASH) ? 'failure' : 'pending',
      context: ROW_CONTEXT,
      description: `${PREFIX}${[...parts]
        .toSorted(([a], [b]) => a - b)
        .map(([n, c]) => `P${n} ${c}`)
        .join(' · ')}`,
      target_url: this.runUrl(),
    });
  }
}
