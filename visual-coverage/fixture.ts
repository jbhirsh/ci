// The fixture check (ci#362): fails when the app can show data its fixture lacks. The visual run's
// stubbed GraphQL answers (saved by generate.ts) are read against the app's schema. The fix is a
// fixture row. Owner answers (owner.ts) are not saved.
//
// A field or enum value counts once the app selects it. A fragment applies to every object
// under it, whatever its type. JSON inside one field is opaque: the app tests that itself.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { importFromApp } from '../lib/app.ts';

import type { Answer } from './generate.ts';
import { must } from '../lib/must.ts';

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
        const def = must(type.getFields?.bind(type))()[must(node.name).value];
        const key = node.alias?.value ?? must(node.name).value;
        if (!def) continue;
        const field = `${type.name}.${must(node.name).value}`;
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
        if (on) walk(must(node.selectionSet).selections, on, data, fragments);
      } else {
        const frag = fragments.get(must(node.name).value);
        const on = frag && schema.getType(must(frag.typeCondition).name.value);
        if (frag && on) walk(must(frag.selectionSet).selections, on, data, fragments);
      }
    }
  };

  for (const { query, data } of answers) {
    if (!data || typeof data !== 'object') continue;
    const doc = gql.parse(query);
    const fragments = new Map(
      doc.definitions.filter((d) => d.kind === 'FragmentDefinition').map((d) => [must(d.name).value, d]),
    );
    for (const op of doc.definitions) {
      if (op.kind !== 'OperationDefinition') continue;
      const root = op.operation === 'mutation' ? schema.getMutationType() : schema.getQueryType();
      if (root) walk(must(op.selectionSet).selections, root, data as Record<string, unknown>, fragments);
    }
  }

  const findings: string[] = [];
  for (const field of [...selected].sort())
    if (!filled.has(field))
      findings.push(
        `fixture: ${field} is selected by the app and empty in every answer: give a fixture row a value for it`,
      );
  for (const name of [...enums].sort()) {
    const named = must(schema.getType(name));
    for (const v of must(named.getValues?.bind(named))())
      if (!seen.has(`${name}.${v.name}`))
        findings.push(`fixture: no answer holds ${name}.${v.name}: add a fixture row with that value`);
  }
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
