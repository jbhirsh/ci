import { beforeEach, describe as suite, expect, it, vi } from 'vitest';
import { describe } from './describe.ts';
import { realRun, realRunAll } from './preflight.ts';

vi.mock('./describe.ts', async (original) => ({
  ...(await original<typeof import('./describe.ts')>()),
  describe: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(describe).mockReset();
  vi.mocked(describe).mockResolvedValue({ body: 'live', todo: [] });
});

suite('realRun and realRunAll', () => {
  const node = (code: string, timeoutMs = 10_000) => ({
    command: process.execPath,
    args: ['-e', code],
    cwd: process.cwd(),
    timeoutMs,
  });

  it('runs programs at once and keeps their order, exit codes and output', async () => {
    const ran = await realRunAll([
      node("process.stdout.write('out'); process.stderr.write('err')"),
      node('process.exit(3)'),
    ]);
    expect(ran[0]).toEqual({ status: 0, output: 'outerr' });
    expect(ran[1]).toEqual({ status: 3, output: '' });
  });

  it('runs in the job directory', async () => {
    const [ran] = await realRunAll([{ ...node('process.stdout.write(process.cwd())'), cwd: '/' }]);
    expect(ran.output).toBe('/');
  });

  it('says null, with the reason, for a program that cannot start', async () => {
    const [ran] = await realRunAll([{ ...node(''), command: '/no/such/program' }]);
    expect(ran.status).toBeNull();
    expect(ran.output).toContain('ENOENT');
  });

  it('says null for a program stopped at its time limit, even when it exits with a code on the signal (vitest does)', async () => {
    // A shell traps the signal within milliseconds, so the limit can be short.
    const trap = "trap 'exit 143' TERM; while :; do :; done";
    const [ran] = await realRunAll([{ command: 'sh', args: ['-c', trap], cwd: process.cwd(), timeoutMs: 80 }]);
    expect(ran.status).toBeNull();
  });

  it('runs one program through realRun', async () => {
    const job = node("process.stdout.write('one')");
    expect(await realRun(job.command, job.args, job.cwd, job.timeoutMs)).toEqual({
      status: 0,
      output: 'one',
    });
  });
});
