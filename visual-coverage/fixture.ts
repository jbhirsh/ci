// The fixture check (ci#362): the crawl fails when the app can show data its
// fixture lacks. The visual run's own stubbed answers to the app's GraphQL
// operations (generate.ts saves them) are read against the app's schema:
//
//   - a field the app selects that is empty (null, "", [] or left out) in every answer:
//     nothing the fixture holds fills it, so no shot ever shows it;
//   - a value of an enum whose field the app selects that no answer holds.
//
// A new field or enum value in the schema fails the check only once the app
// selects it (an operation that asks for it), which is when the page could
// show it. The failure names the field or value; the fix is a fixture row.
// An app whose schema is not a `.graphql` file named in its `codegen.ts`, or
// that has no answers (no GraphQL, no stubs), is skipped, and the report
// says so. A fragment is applied to every object under it, whatever its
// type. JSON inside one field (a stored card's body) is opaque here: the
// app tests it itself.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { importFromApp } from '../lib/app.ts';

import type { Answer } from './generate.ts';

// The part of the `graphql` package this reads (the app's own copy).
interface Named {
  name: string;
}
interface Def {
  type: unknown;
}
interface TypeLike extends Named {
  getFields?(): Record<string, Def>;
  getValues?(): { name: string }[];
}
interface Node {
  kind: string;
  name?: { value: string };
  alias?: { value: string };
  selectionSet?: { selections: Node[] };
  typeCondition?: { name: { value: string } };
  operation?: string;
}
export interface GraphQL {
  buildSchema(sdl: string): {
    getType(name: string): TypeLike | undefined;
    getQueryType(): TypeLike | null | undefined;
    getMutationType(): TypeLike | null | undefined;
  };
  parse(source: string): { definitions: Node[] };
  getNamedType(type: unknown): TypeLike;
  isEnumType(type: unknown): boolean;
}

const empty = (v: unknown): boolean =>
  v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

/**
 * What the answers leave unshown, as findings.
 *
 * @param gql the app's `graphql` package
 * @param sdl the schema
 * @param answers the stubbed answers
 */
export function fixtureFindings(gql: GraphQL, sdl: string, answers: readonly Answer[]): string[] {
  const schema = gql.buildSchema(sdl);
  const selected = new Set<string>();
  const filled = new Set<string>();
  const enums = new Set<string>();
  const seen = new Set<string>();

  const walk = (
    selections: Node[],
    type: TypeLike,
    data: Record<string, unknown>,
    fragments: Map<string, Node>,
  ): void => {
    for (const node of selections) {
      if (node.kind === 'Field') {
        const def = type.getFields!()[node.name!.value];
        const key = node.alias?.value ?? node.name!.value;
        if (!def) continue;
        const field = `${type.name}.${node.name!.value}`;
        const named = gql.getNamedType(def.type);
        const value = data[key];
        selected.add(field);
        if (!empty(value)) filled.add(field);
        if (gql.isEnumType(named)) {
          enums.add(named.name);
          for (const v of [value].flat()) if (typeof v === 'string') seen.add(`${named.name}.${v}`);
        }
        if (node.selectionSet)
          for (const item of [value].flat())
            if (item && typeof item === 'object')
              walk(node.selectionSet.selections, named, item as Record<string, unknown>, fragments);
      } else if (node.kind === 'InlineFragment') {
        const on = node.typeCondition ? schema.getType(node.typeCondition.name.value) : type;
        if (on) walk(node.selectionSet!.selections, on, data, fragments);
      } else {
        const frag = fragments.get(node.name!.value);
        const on = frag && schema.getType(frag.typeCondition!.name.value);
        if (frag && on) walk(frag.selectionSet!.selections, on, data, fragments);
      }
    }
  };

  for (const { query, data } of answers) {
    if (!data || typeof data !== 'object') continue;
    const doc = gql.parse(query);
    const fragments = new Map(
      doc.definitions.filter((d) => d.kind === 'FragmentDefinition').map((d) => [d.name!.value, d]),
    );
    for (const op of doc.definitions) {
      if (op.kind !== 'OperationDefinition') continue;
      const root = op.operation === 'mutation' ? schema.getMutationType() : schema.getQueryType();
      if (root) walk(op.selectionSet!.selections, root, data as Record<string, unknown>, fragments);
    }
  }

  const findings: string[] = [];
  for (const field of [...selected].sort())
    if (!filled.has(field))
      findings.push(
        `fixture: ${field} is selected by the app and empty in every answer: give a fixture row a value for it`,
      );
  for (const name of [...enums].sort())
    for (const v of schema.getType(name)!.getValues!())
      if (!seen.has(`${name}.${v.name}`))
        findings.push(`fixture: no answer holds ${name}.${v.name}: add a fixture row with that value`);
  return findings;
}

/** The schema file `codegen.ts` names, when it is a .graphql file. */
export function schemaPath(codegen: string, root: string): string | undefined {
  const file = /schema:\s*['"]([^'"]+\.(?:graphql|gql))['"]/.exec(codegen)?.[1];
  return file && path.resolve(root, file);
}

/**
 * The check for an app's checkout: its findings, and a note when it is skipped.
 *
 * @param root the app's checkout
 * @param answers the answers the visual run recorded (none: nothing is said)
 */
export async function checkFixture(
  root: string,
  answers: readonly Answer[],
): Promise<{ findings: string[]; note?: string }> {
  const skip = (why: string) => ({ findings: [], note: `fixture check skipped: ${why}` });
  if (answers.length === 0) return skip('no GraphQL answers were recorded');
  let codegen: string;
  try {
    codegen = readFileSync(path.join(root, 'codegen.ts'), 'utf8');
  } catch {
    return skip('the app has no codegen.ts');
  }
  const file = schemaPath(codegen, root);
  if (!file) return skip('its schema is not a .graphql file named in codegen.ts');
  let gql: GraphQL;
  try {
    gql = (await importFromApp('graphql', root)) as GraphQL;
  } catch {
    return skip("the app's graphql package could not be loaded");
  }
  try {
    return { findings: fixtureFindings(gql, readFileSync(file, 'utf8'), answers) };
  } catch (error) {
    return skip(
      `the schema or an answer could not be read (${String(error instanceof Error ? error.message : error).split('\n')[0]})`,
    );
  }
}
