import { describe, expect, it } from 'vitest';
import { pageHtml } from './html.ts';
import type { Json } from '../../lib/test-json.ts';
import { pageFunction } from '../../lib/test-page-function.ts';

describe('pageHtml', () => {
  it('is one self-contained page whose names can reach it only as data', () => {
    const html = pageHtml({
      title: 'App#1 <x>',
      pages: [{ name: '</script><img src=x onerror=alert(1)>', screens: [] }],
      until: 'Mar 22',
    });
    expect(html).toContain('<title>App#1 &lt;x&gt;: before and after</title>');
    expect(html).not.toContain('</script><img');
    expect(html).not.toMatch(/<(script|link|img)[^>]+(src|href)=/i);
    const data = html.match(/<script type="application\/json" id="data">(.*?)<\/script>/is)?.[1] ?? '';
    expect((JSON.parse(data) as Json).pages[0].name).toBe('</script><img src=x onerror=alert(1)>');
  });

  it('counts no GIF as a screen, and draws one without a note about views', () => {
    const script = pageHtml({ title: 't', pages: [] });
    expect(script).toContain('!s.motion && near(v) < 3');
    expect(script).toContain('return !s.motion; }).length');
  });

  it('parses as a script', () => {
    const script = [...pageHtml({ title: 't', pages: [] }).matchAll(/<script>(.*?)<\/script>/gis)][0][1];
    expect(() => pageFunction(script)).not.toThrow();
  });
});
