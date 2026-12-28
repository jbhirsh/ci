import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ghApi } from './comment.ts';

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
   * Runs `call` with a fake `gh` that answers with its args and input. Or with
   * `answer`, from a file, as env vars can't hold large ones.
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
