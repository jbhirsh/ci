// The Vitest reporter that records what each test and `beforeAll` took (ci#483), for run.ts to
// judge. It writes JSON to the file named by TEST_TIMES. A test's line needs
// `--includeTaskLocation`, and is 0 where Vitest finds none: a test made deep inside helpers. Its
// time counts `beforeEach` and `afterEach`, not `beforeAll`.

import { writeFileSync } from 'node:fs';
import type { Start } from './starts.ts';

/** `failed` marks a test that didn't pass: its time measures nothing. */
export type Timed = { file: string; line: number; name: string; ms: number; failed?: true };
/** `starts` is run.ts's to add, from starts.ts's record. */
export type Times = { tests: Timed[]; hooks: Timed[]; starts?: Start[] };

/** The parts of Vitest's reported entities that are read. */
type Entity = {
  type?: string;
  fullName?: string;
  location?: { line: number };
  module?: { moduleId: string };
  moduleId?: string;
};
type Case = Entity & {
  diagnostic(): { duration: number } | undefined;
  result(): { state: string };
};
type Hook = { name: string; entity: Entity };

const fileOf = (e: Entity) => e.module?.moduleId ?? e.moduleId ?? '';

export default class TimesReporter {
  private times: Times = { tests: [], hooks: [] };
  private started = new Map<Entity, number>();
  private out: string | undefined;
  private now: () => number;

  constructor(options: { out?: string; now?: () => number } = {}) {
    this.out = options.out ?? process.env.TEST_TIMES;
    this.now = options.now ?? (() => performance.now());
  }

  onTestCaseResult(test: Case) {
    const ms = test.diagnostic()?.duration;
    // a skipped test has none
    if (ms === undefined) return;
    const failed = test.result().state === 'failed' ? { failed: true as const } : {};
    this.times.tests.push({
      file: fileOf(test),
      line: test.location?.line ?? 0,
      name: test.fullName ?? '',
      ms,
      ...failed,
    });
  }

  onHookStart(hook: Hook) {
    if (hook.name === 'beforeAll') this.started.set(hook.entity, this.now());
  }

  onHookEnd(hook: Hook) {
    const from = hook.name === 'beforeAll' ? this.started.get(hook.entity) : undefined;
    if (from === undefined) return;
    const { entity } = hook;
    this.times.hooks.push({
      file: fileOf(entity),
      line: entity.location?.line ?? 0,
      name: entity.type === 'module' ? '' : (entity.fullName ?? ''),
      ms: this.now() - from,
    });
  }

  onTestRunEnd() {
    if (this.out) writeFileSync(this.out, JSON.stringify(this.times));
  }
}
