// A Playwright reporter that logs how many tests are done, out of the run's total (ci#435). An
// app names it beside its other reporters. The crawl is one test, so generate.ts counts its shots
// itself. Synced to the apps, so it imports only types.

import type { Reporter, Suite, TestCase } from '@playwright/test/reporter';

export default class Progress implements Reporter {
  // By id, so a test run again counts once.
  private readonly done = new Set<string>();
  private total = 0;
  private readonly out: (line: string) => void;

  constructor(options: { out?: (line: string) => void } = {}) {
    this.out = options.out ?? ((line) => process.stdout.write(`${line}\n`));
  }

  printsToStdio(): boolean {
    return false;
  }

  onBegin(_config: unknown, suite: Suite): void {
    this.total = suite.allTests().length;
  }

  onTestEnd(test: Pick<TestCase, 'id'>): void {
    this.done.add(test.id);
    // One test says nothing: the crawl's own lines do.
    if (this.total > 1) this.out(`progress: ${this.done.size} of ${this.total} tests`);
  }
}
