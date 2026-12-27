// A Playwright reporter that says how far a screenshot job is (ci#435). Synced to the apps.
// - It logs tests done out of all, and reads the crawl's own lines (generate.ts, crawl.ts).
// - With ROW_TOKEN, it writes this job's count in the PR's row: "Screenshots: P1 63/140 · P2 done".
// - The code under test can read that token. So the branch rule takes the row's result only
//   from the CI app (lib/status-source.ts) before a job gets it.

import type { FullResult, Reporter, Suite, TestCase } from '@playwright/test/reporter';

/** The least time between two posts. */
const EVERY_MS = 60_000;
/**
 * The repo's workflows share 1,000 calls an hour, the required statuses' posts among them. With
 * fewer left than this, only a job's last count is written.
 */
const SPARE_CALLS = 300;
/** How the row begins: a screenshot run's state (visual-review/status.ts). */
const PREFIX = 'Screenshots: ';
/** One part's count in the row. */
const SEGMENT = /^P(\d+) (\S+)$/;

type Env = Record<string, string | undefined>;
type Options = { out?: (line: string) => void; env?: Env; fetch?: typeof fetch; now?: () => number };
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
  private readonly out: (line: string) => void;
  private readonly env: Env;
  private readonly send: typeof fetch;
  private readonly now: () => number;

  constructor(options: Options = {}) {
    this.out = options.out ?? ((line) => process.stdout.write(`${line}\n`));
    this.env = options.env ?? process.env;
    this.send = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  printsToStdio(): boolean {
    return false;
  }

  onBegin(_config: unknown, suite: Suite): void {
    this.total = suite.allTests().length;
  }

  onStdOut(chunk: string | Buffer): void {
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
    const count = result.status === 'passed' ? 'done' : 'failed';
    this.row(count, true);
    await this.sending;
  }

  /** Posts `count` as this job's part of the row, at most once in EVERY_MS until the last. */
  private row(count: string, last = false): void {
    const { ROW_TOKEN, ROW_CONTEXT, ROW_PART } = this.env;
    if (!ROW_TOKEN || !ROW_CONTEXT || !ROW_PART) return;
    if (!last && (this.left < SPARE_CALLS || this.now() - this.posted < EVERY_MS)) return;
    this.posted = this.now();
    this.sending = this.sending.then(async () => {
      try {
        await this.write(Number(ROW_PART), count);
        // Another part may have written over the last count: write it back once.
        if (last && (await this.read()).get(Number(ROW_PART)) !== count) await this.write(Number(ROW_PART), count);
      } catch (error) {
        // The row is a courtesy: the shots carry on.
        if (!this.failed) this.out(`progress: couldn't update the PR's row: ${String(error)}`);
        this.failed = true;
      }
    });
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
    return new Map(parts.flatMap((m) => (m ? [[Number(m[1]), m[2] as string]] : [])));
  }

  private runUrl(): string {
    const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = this.env;
    return `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
  }

  private async write(part: number, count: string): Promise<void> {
    const parts = await this.read();
    parts.set(part, count);
    const { GITHUB_SHA, ROW_CONTEXT } = this.env;
    await this.call(`statuses/${GITHUB_SHA}`, {
      state: 'pending',
      context: ROW_CONTEXT,
      description: `${PREFIX}${[...parts]
        .toSorted(([a], [b]) => a - b)
        .map(([n, c]) => `P${n} ${c}`)
        .join(' · ')}`,
      target_url: this.runUrl(),
    });
  }
}
