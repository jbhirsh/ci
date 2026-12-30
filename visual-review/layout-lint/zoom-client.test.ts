import { describe, expect, it } from 'vitest';
import { ZOOM_CLIENT, ZOOM_CSS } from './zoom-client.ts';
import { pageFunction } from '../../lib/test-page-function.ts';

describe('the zoom', () => {
  it("is a script a page can hold, defining openZoom, with its layer's styles", () => {
    expect(typeof pageFunction(`${ZOOM_CLIENT}\nreturn openZoom;`)()).toBe('function');
    expect(ZOOM_CLIENT).not.toContain('</');
    expect(ZOOM_CSS).toContain('.zoomer{');
  });
});
