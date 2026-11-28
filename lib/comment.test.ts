import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTHOR, PAGES, findComment, ghApi, statusOf } from './comment.ts';
import type { Api } from './comment.ts';

describe('statusOf', () => {
  it("reads an error's status, or the one gh's message names", () => {
    expect(statusOf(Object.assign(new Error('x'), { status: 404 }))).toBe(404);
    expect(statusOf({ stderr: 'gh: Forbidden (HTTP 403)' })).toBe(403);
    expect(statusOf(new Error('timeout'))).toBeNull();
    expect(statusOf(null)).toBeNull();
  });

  it("reads gh's status from the message alone", () => {
    expect(statusOf(new Error('gh: Not Found (HTTP 404)'))).toBe(404);
  });

  it('takes only a number of 100 or more as the status, else reads the message', () => {
    expect(statusOf({ status: 100 })).toBe(100);
    expect(statusOf({ status: 1, message: 'gh: Not Found (HTTP 404)' })).toBe(404);
    expect(statusOf({ status: '503', message: 'gh: Not Found (HTTP 404)' })).toBe(404);
  });

  it('reads nothing from what is not an object, a function included', () => {
    expect(statusOf(Object.assign(() => {}, { status: 404 }))).toBeNull();
    expect(statusOf('gh: Not Found (HTTP 404)')).toBeNull();
  });
});

describe('findComment', () => {
  const marker = '<!-- tool -->';

  it("finds the marked comment AUTHOR wrote, not anyone else's", () => {
    const api: Api = () => [
      { id: 1, body: `${marker} x`, user: { login: 'someone' } },
      { id: 2, body: 'other', user: { login: AUTHOR } },
      { id: 4, body: null, user: { login: AUTHOR } },
      { id: 3, body: `${marker}\nmine`, user: { login: AUTHOR } },
    ];
    expect(findComment(api, 'o/r', 5, marker)).toEqual({ id: 3, body: `${marker}\nmine` });
    expect(findComment(api, 'o/r', 5, '<!-- other -->')).toBeNull();
    expect(findComment(() => null, 'o/r', 5, marker)).toBeNull();
  });

  it('pages until a short page, at most PAGES', () => {
    const routes: string[] = [];
    const full = Array.from({ length: 100 }, (_, i) => ({ id: i, body: '', user: null }));
    const api: Api = (_method, route) => (routes.push(route), full);
    expect(findComment(api, 'o/r', 5, marker)).toBeNull();
    expect(routes).toHaveLength(PAGES);
    expect(routes[1]).toBe('repos/o/r/issues/5/comments?per_page=100&page=2');
  });

  it('stops at a short page', () => {
    const routes: string[] = [];
    const api: Api = (_method, route) => (routes.push(route), [{ id: 1, body: '', user: null }]);
    expect(findComment(api, 'o/r', 5, marker)).toBeNull();
    expect(routes).toEqual(['repos/o/r/issues/5/comments?per_page=100&page=1']);
  });
});

describe('ghApi', () => {
  it('gives a call its own token, and the next call GH_TOKEN as before', () => {
    // A stand-in `gh` that answers with the token it was run with.
    const dir = mkdtempSync(path.join(tmpdir(), 'gh-'));
    const script = '#!/bin/sh\nprintf \'{"token":"%s"}\' "$GH_TOKEN"\n';
    writeFileSync(path.join(dir, 'gh'), script, { mode: 0o755 });
    const saved = { token: process.env.GH_TOKEN, path: process.env.PATH };
    process.env.GH_TOKEN = 'actions';
    process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
    try {
      expect(ghApi('GET', 'user', undefined, { token: 'person' })).toEqual({ token: 'person' });
      expect(ghApi('GET', 'user')).toEqual({ token: 'actions' });
      expect(process.env.GH_TOKEN).toBe('actions');
    } finally {
      process.env.PATH = saved.path;
      if (saved.token === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = saved.token;
    }
  });

  /**
   * Runs `call` with a stand-in `gh` first on PATH: a Node script that
   * answers with its arguments and what it read, or with `answer` when given
   * (from a file, as an environment variable can't hold a large one).
   */
  function withStandIn<T>(call: () => T, answer?: string): T {
    const dir = mkdtempSync(path.join(tmpdir(), 'gh-'));
    const script = [
      '#!/usr/bin/env node',
      "const { readFileSync } = require('node:fs');",
      'const args = process.argv.slice(2);',
      "if (process.env.GH_STAND_IN_ANSWER) process.stdout.write(readFileSync(process.env.GH_STAND_IN_ANSWER, 'utf8'));",
      "else process.stdout.write(JSON.stringify({ args, input: args.includes('--input') ? readFileSync(0, 'utf8') : null }));",
      '',
    ].join('\n');
    writeFileSync(path.join(dir, 'gh'), script, { mode: 0o755 });
    const saved = { path: process.env.PATH, answer: process.env.GH_STAND_IN_ANSWER };
    delete process.env.GH_STAND_IN_ANSWER;
    process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
    if (answer !== undefined) {
      process.env.GH_STAND_IN_ANSWER = path.join(dir, 'answer');
      writeFileSync(process.env.GH_STAND_IN_ANSWER, answer);
    }
    try {
      return call();
    } finally {
      process.env.PATH = saved.path;
      if (saved.answer === undefined) delete process.env.GH_STAND_IN_ANSWER;
      else process.env.GH_STAND_IN_ANSWER = saved.answer;
    }
  }

  it('sends a body as JSON on stdin, and no --input without one', () => {
    expect(withStandIn(() => ghApi('PATCH', 'repos/o/r/issues/1', { body: 'hi' }))).toEqual({
      args: ['api', '-X', 'PATCH', 'repos/o/r/issues/1', '--input', '-'],
      input: '{"body":"hi"}',
    });
    expect(withStandIn(() => ghApi('GET', 'repos/o/r'))).toEqual({
      args: ['api', '-X', 'GET', 'repos/o/r'],
      input: null,
    });
  });

  it('is null for an answer of only whitespace', () => {
    expect(withStandIn(() => ghApi('DELETE', 'repos/o/r/issues/comments/1'), '\n')).toBeNull();
  });

  it('reads an answer far over the 1 MB default, as a large blob comes back', () => {
    const content = 'a'.repeat(3 * 1024 * 1024);
    expect(withStandIn(() => ghApi('GET', 'blob'), JSON.stringify({ content }))).toEqual({
      content,
    });
  });
});
