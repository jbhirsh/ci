// A WebKit whose close can't hang (ci#428). On Linux a helper process sometimes outlives the
// browser and holds its output, which Playwright's close waits for. Killing the process group
// releases it. Nothing is lost: the browser is headless, with a throwaway profile.

/** What of Playwright's `webkit` this needs: the app's own, or this repo's. */
export type BrowserKind<B> = {
  launchServer(options: object): Promise<{ wsEndpoint(): string; kill(): Promise<void> }>;
  connect(wsEndpoint: string): Promise<B>;
};

/** The browsers launched here and not yet closed, for a test run to kill what it leaves (lib/test-webkit.ts). */
export const running = new Set<{ kill(): Promise<void> }>();

/**
 * Launches a browser of `kind`; its close kills it.
 *
 * @param kind - Playwright's `webkit`
 * @param options - `launch`'s own options
 */
export async function launchKillable<B extends { close(): Promise<void> }>(
  kind: BrowserKind<B>,
  options: object = {},
): Promise<B> {
  // this machine's address alone: the default listens on every interface
  const server = await kind.launchServer({ ...options, host: '127.0.0.1' });
  running.add(server);
  try {
    const browser = await kind.connect(server.wsEndpoint());
    const disconnect = browser.close.bind(browser);
    browser.close = async () => {
      await server.kill();
      running.delete(server);
      // then drops the connection, so the browser reads as closed when this returns
      await disconnect();
    };
    return browser;
  } catch (error) {
    await server.kill();
    running.delete(server);
    throw error;
  }
}
