import { describe, expect, it, vi } from 'vitest';
import { launchKillable, running } from './webkit.ts';

describe('launchKillable, over a fake browser', () => {
  const fake = (connect: () => Promise<{ close(): Promise<void> }>) => {
    const kill = vi.fn(async () => {});
    const launchServer = vi.fn(() => Promise.resolve({ wsEndpoint: () => 'the-endpoint', kill }));
    return { kind: { launchServer, connect }, kill, launchServer };
  };

  it("listens on this machine alone, and passes launch's options on", async () => {
    const { kind, launchServer } = fake(() => Promise.resolve({ close: async () => {} }));
    await launchKillable(kind, { handleSIGINT: false });
    expect(launchServer).toHaveBeenCalledWith({ handleSIGINT: false, host: '127.0.0.1' });
  });

  it('kills the browser before it drops the connection', async () => {
    const order: string[] = [];
    const { kind, kill } = fake(() => Promise.resolve({ close: () => Promise.resolve(void order.push('disconnect')) }));
    kill.mockImplementation(() => Promise.resolve(void order.push('kill')));
    await (await launchKillable(kind)).close();
    expect(order).toEqual(['kill', 'disconnect']);
  });

  it('kills a browser it could not connect to', async () => {
    const { kind, kill } = fake(() => {
      return Promise.reject(new Error('refused'));
    });
    await expect(launchKillable(kind)).rejects.toThrow('refused');
    expect(kill).toHaveBeenCalledOnce();
    expect(running.size).toBe(0);
  });

  it('counts a browser as running until it is closed', async () => {
    const { kind } = fake(() => Promise.resolve({ close: async () => {} }));
    const before = running.size;
    const browser = await launchKillable(kind);
    expect(running.size).toBe(before + 1);
    await browser.close();
    expect(running.size).toBe(before);
  });
});
