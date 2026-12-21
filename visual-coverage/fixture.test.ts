import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as graphql from 'graphql';
import { describe, expect, it } from 'vitest';
import { checkFixture, fixtureFindings, schemaPath } from './fixture.ts';
import type { GraphQL } from './fixture.ts';

const gql = graphql as unknown as GraphQL;

const SDL = `
enum Level { EASY HARD }
type Game { id: ID! name: String! level: Level! tags: [String!]! note: String author: Author }
type Author { name: String! }
type Query { games: [Game!]! }
type Mutation { rename(id: ID!): Game }
`;
const Q = 'query Games { games { id name level tags note author { name } } }';
const game = (o: Record<string, unknown> = {}) => ({
  id: '1',
  name: 'Catan',
  level: 'EASY',
  tags: ['trade'],
  note: 'x',
  author: { name: 'Klaus' },
  ...o,
});

describe('fixtureFindings', () => {
  it('finds nothing when every selected field is filled somewhere and every enum value occurs', () => {
    const answers = [{ query: Q, data: { games: [game(), game({ level: 'HARD', note: null })] } }];
    expect(fixtureFindings(gql, SDL, answers)).toEqual([]);
  });

  it('names a selected field that is empty in every answer', () => {
    const answers = [
      {
        query: Q,
        data: { games: [game({ note: null, tags: [] }), game({ level: 'HARD', note: '' })] },
      },
    ];
    expect(fixtureFindings(gql, SDL, answers)).toEqual([
      'fixture: Game.note is selected by the app and empty in every answer: give a fixture row a value for it',
    ]);
  });

  it('names a nullable object that is always null, and an enum value no answer holds', () => {
    const answers = [{ query: Q, data: { games: [game({ author: null })] } }];
    expect(fixtureFindings(gql, SDL, answers)).toEqual([
      'fixture: Game.author is selected by the app and empty in every answer: give a fixture row a value for it',
      'fixture: no answer holds Level.HARD: add a fixture row with that value',
    ]);
  });

  it('counts a selected field the answer leaves out as empty', () => {
    const bare: Record<string, unknown> = game();
    delete bare.note;
    expect(fixtureFindings(gql, SDL, [{ query: Q, data: { games: [bare] } }])).toContain(
      'fixture: Game.note is selected by the app and empty in every answer: give a fixture row a value for it',
    );
  });

  it('ignores a field the app never selects, and one added to the schema but not asked for', () => {
    const q = 'query Games { games { id name } }';
    const sdl = `${SDL} extend type Game { extra: String }`;
    expect(fixtureFindings(gql, sdl, [{ query: q, data: { games: [{ id: '1', name: 'a' }] } }])).toEqual([]);
  });

  it('follows aliases, fragments and inline fragments', () => {
    const q = `query Games { all: games { ...G ... on Game { tags } } } fragment G on Game { id label: name level }`;
    const data = {
      all: [
        { id: '1', label: 'Catan', level: 'EASY', tags: [] },
        { id: '2', label: 'B', level: 'HARD', tags: ['x'] },
      ],
    };
    expect(fixtureFindings(gql, SDL, [{ query: q, data }])).toEqual([]);
  });

  it('reads a mutation answer against the mutation type', () => {
    const q = 'mutation Rename { rename(id: "1") { id name } }';
    expect(fixtureFindings(gql, SDL, [{ query: q, data: { rename: { id: '1', name: '' } } }])).toEqual([
      'fixture: Game.name is selected by the app and empty in every answer: give a fixture row a value for it',
    ]);
  });

  it('skips an answer with no data', () => {
    expect(fixtureFindings(gql, SDL, [{ query: Q, data: null }])).toEqual([]);
  });
});

describe('fixtureFindings, on what the answers and queries hold', () => {
  const miss = (field: string) =>
    `fixture: ${field} is selected by the app and empty in every answer: give a fixture row a value for it`;
  const run = (query: string, data: unknown, sdl = SDL) => fixtureFindings(gql, sdl, [{ query, data }]);

  it('counts a list that is empty in every answer as empty, on its own', () => {
    expect(run('query { games { tags } }', { games: [{ tags: [] }] })).toEqual([miss('Game.tags')]);
  });

  it('lists findings in name order, whatever order the query selects them in', () => {
    const data = { games: [{ note: null, author: null }] };
    expect(run('query { games { note author { name } } }', data)).toEqual([miss('Game.author'), miss('Game.note')]);
    const two = `${SDL} enum Mode { A B } type Rule { mode: Mode level: Level } extend type Query { rules: [Rule!]! }`;
    const rules = { rules: [{ mode: 'A', level: 'EASY' }] };
    expect(run('query { rules { level mode } }', rules, two)).toEqual([
      'fixture: no answer holds Level.HARD: add a fixture row with that value',
      'fixture: no answer holds Mode.B: add a fixture row with that value',
    ]);
  });

  it('ignores a field the schema does not have', () => {
    expect(run('query { games { id ghost } }', { games: [{ id: '1', ghost: null }] })).toEqual([]);
  });

  it('reads an enum list, skipping a null in it, and a null enum', () => {
    const sdl = `enum Level { EASY HARD } type Game { id: ID! levels: [Level] pick: Level } type Query { games: [Game!]! }`;
    const data = { games: [{ id: '1', levels: ['EASY', null], pick: null }] };
    expect(run('query { games { levels pick } }', data, sdl)).toEqual([
      miss('Game.pick'),
      'fixture: no answer holds Level.HARD: add a fixture row with that value',
    ]);
  });

  it('walks only objects: a null or a lone value in an object list is passed over', () => {
    expect(run('query { games { author { name } } }', { games: [{ author: null }, { author: 'x' }] })).toEqual([]);
    expect(run('query { games { id } }', { games: [null, { id: '1' }] })).toEqual([]);
  });

  it('reads the fields of a named fragment, and of an inline one with or without a type', () => {
    const data = { games: [{ id: '1', note: null, name: '', tags: [] }] };
    expect(run('query { games { ...F } } fragment F on Game { note }', data)).toEqual([miss('Game.note')]);
    expect(run('query { games { ... on Game { name } } }', data)).toEqual([miss('Game.name')]);
    expect(run('query { games { ... { tags } } }', data)).toEqual([miss('Game.tags')]);
  });

  it('passes over a fragment that is not defined, or on a type the schema lacks', () => {
    const data = { games: [{ id: '1', note: null }] };
    expect(run('query { games { id ...Missing } }', data)).toEqual([]);
    expect(run('query { games { id ...F } } fragment F on Ghost { note }', data)).toEqual([]);
    expect(run('query { games { id ... on Ghost { note } } }', data)).toEqual([]);
  });

  it('does not read a fragment nothing uses, or take it for an operation', () => {
    const data = { games: [{ id: '1', note: null }] };
    expect(run('query { games { id } } fragment F on Game { games { note } }', data)).toEqual([]);
  });

  it('reads every operation of a document, and every answer', () => {
    const q = 'query A { games { note } } mutation B { rename(id: "1") { name } }';
    const data = { games: [{ note: '' }], rename: { name: '' } };
    expect(run(q, data)).toEqual([miss('Game.name'), miss('Game.note')]);
    expect(
      fixtureFindings(gql, SDL, [
        { query: 'query { games { note } }', data: { games: [{ note: '' }] } },
        { query: 'query { games { note } }', data: { games: [{ note: 'x' }] } },
      ]),
    ).toEqual([]);
  });

  it('says nothing for a mutation when the schema has none', () => {
    const sdl = 'type Game { id: ID } type Query { games: [Game] }';
    expect(run('mutation { rename { id } }', { rename: { id: null } }, sdl)).toEqual([]);
  });
});

describe('schemaPath', () => {
  it('takes a .graphql or .gql schema named in codegen.ts, and no other', () => {
    expect(schemaPath("schema: './api/_schema.graphql',", '/app')).toBe('/app/api/_schema.graphql');
    expect(schemaPath('schema: "x/y.gql"', '/app')).toBe('/app/x/y.gql');
    expect(schemaPath("schema: './api/_schema.ts',", '/app')).toBeUndefined();
    expect(schemaPath("schema:'a.graphql'", '/app')).toBe('/app/a.graphql');
    expect(schemaPath('schema:   "a.gql"', '/app')).toBe('/app/a.gql');
    expect(schemaPath('schema: `a.graphql`', '/app')).toBeUndefined();
    expect(schemaPath("other: 'a.graphql'", '/app')).toBeUndefined();
  });
});

describe('checkFixture', () => {
  const app = (files: Record<string, string>) => {
    const root = mkdtempSync(path.join(tmpdir(), 'fixture-'));
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      writeFileSync(path.join(root, name), text);
    }
    return root;
  };
  const answers = [{ query: Q, data: { games: [game({ note: null })] } }];

  it('says so for an app with no recorded answers', async () => {
    expect(await checkFixture(app({}), [])).toEqual({
      findings: [],
      note: 'fixture check skipped: no GraphQL answers were recorded',
    });
  });

  it('skips, with the reason, when the schema or an answer cannot be read', async () => {
    const root = app({ 'codegen.ts': "schema: './s.graphql'", 's.graphql': 'type {' });
    mkdirSync(path.join(root, 'node_modules'));
    symlinkSync(path.resolve('node_modules/graphql'), path.join(root, 'node_modules/graphql'));
    expect((await checkFixture(root, answers)).note).toMatch(
      /^fixture check skipped: the schema or an answer could not be read \(Syntax Error/,
    );
  });

  it('says why it skips an app with no codegen.ts or a schema that is not a .graphql file', async () => {
    expect((await checkFixture(app({}), answers)).note).toBe('fixture check skipped: the app has no codegen.ts');
    expect((await checkFixture(app({ 'codegen.ts': "schema: './s.ts'" }), answers)).note).toBe(
      'fixture check skipped: its schema is not a .graphql file named in codegen.ts',
    );
  });

  it('skips when the app has no graphql package to load', async () => {
    const root = app({ 'codegen.ts': "schema: './s.graphql'", 's.graphql': SDL });
    expect((await checkFixture(root, answers)).note).toBe(
      "fixture check skipped: the app's graphql package could not be loaded",
    );
  });

  it('reads the schema and the answers with the app’s own graphql package', async () => {
    const root = app({ 'codegen.ts': "schema: './s.graphql'", 's.graphql': SDL });
    mkdirSync(path.join(root, 'node_modules'));
    symlinkSync(path.resolve('node_modules/graphql'), path.join(root, 'node_modules/graphql'));
    const result = await checkFixture(root, answers);
    expect(result.note).toBeUndefined();
    expect(result.findings).toEqual([
      'fixture: Game.note is selected by the app and empty in every answer: give a fixture row a value for it',
      'fixture: no answer holds Level.HARD: add a fixture row with that value',
    ]);
  });
});
