import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGuard, normalUrl, resolved } from './guard.ts';

const top = mkdtempSync(path.join(tmpdir(), 'review-guard-edge-'));
const repo = path.join(top, 'app');
mkdirSync(path.join(repo, 'real'), { recursive: true });
symlinkSync(path.join(repo, 'real'), path.join(repo, 'link'));
const guard = () => createGuard({ roots: [repo], cwd: repo });

describe('resolved, on its edges', () => {
  it('resolves the part of a new path that exists through its links', () => {
    const real = resolved(path.join(repo, 'real'), '/');
    expect(resolved(path.join(repo, 'link', 'new', 'deep.ts'), '/')).toBe(
      path.join(real, 'new', 'deep.ts'),
    );
  });
});

describe('createGuard, on its edges', () => {
  it('allows a root itself, and no sibling that shares its start', () => {
    const g = guard();
    expect(g.before('Grep', { pattern: 'x', path: repo })).toEqual({ allow: true });
    expect(g.before('Grep', { pattern: 'x', path: `${repo}2` }).allow).toBe(false);
    expect(g.before('Grep', { pattern: 'x', path: path.join(repo, 'link') })).toEqual({
      allow: true,
    });
  });
  it('refuses a path that is not a string, without throwing', () => {
    const g = guard();
    for (const bad of [5, true, ['a'], {}, null]) {
      expect(g.before('Read', { file_path: bad })).toEqual({ allow: false, reason: 'not a path' });
      expect(g.before('Grep', { path: bad })).toEqual({ allow: false, reason: 'not a path' });
      expect(g.before('Glob', { pattern: '*', path: bad })).toEqual({
        allow: false,
        reason: 'not a path',
      });
    }
  });
  it('lets a Glob with no pattern through, and one that is not text', () => {
    const g = guard();
    expect(g.before('Glob', {})).toEqual({ allow: true });
    expect(g.before('Glob', { pattern: 5 })).toEqual({ allow: true });
  });
  it('names the tool when it is not one of the review', () => {
    expect(guard().before('Bash', { url: 'https://a.b/c' })).toEqual({
      allow: false,
      reason: "Bash is not one of the review's tools",
    });
  });
  it('fetches only an http or https URL it was shown, and nothing that is not text', () => {
    const g = guard();
    g.after('WebSearch', 'http://plain.example/a and https://secure.example/b');
    expect(g.before('WebFetch', { url: 'http://plain.example/a' })).toEqual({ allow: true });
    expect(g.before('WebFetch', { url: 'https://secure.example/b' })).toEqual({ allow: true });
    const only = { allow: false, reason: 'only http(s) URLs' };
    for (const url of [
      'ftp://secure.example/b',
      'x https://secure.example/b',
      '',
      5,
      ['https://secure.example/b'],
    ]) {
      expect(g.before('WebFetch', { url }), String(url)).toEqual(only);
    }
    expect(g.before('WebFetch', {})).toEqual(only);
  });
});

describe('normalUrl, on its edges', () => {
  it('strips every trailing punctuation mark and slash, not just one', () => {
    expect(normalUrl('https://a.b/c..')).toBe('https://a.b/c');
    expect(normalUrl('https://a.b/c?!')).toBe('https://a.b/c');
    expect(normalUrl('https://a.b/c//')).toBe('https://a.b/c');
    expect(normalUrl('https://a.b/c/.')).toBe('https://a.b/c');
    expect(normalUrl('https://a.b/c#x#y')).toBe('https://a.b/c');
  });
});
