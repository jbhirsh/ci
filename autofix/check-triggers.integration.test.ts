import { describe, expect, it } from 'vitest';
import { testApp } from '../review/testApp.ts';
import { checkTriggers, STUB } from './check-triggers.ts';

const EXEMPT = { 'PR pictures': 'wants pictures' };

describe('checkTriggers', () => {
  it("reads the app's workflows and exemptions", async () => {
    const yaml = (doc: unknown) => JSON.stringify(doc);
    const root = testApp({
      [`.github/workflows/${STUB}`]: yaml({
        name: 'Autofix',
        on: { workflow_run: { workflows: ['CI'] } },
      }),
      '.github/workflows/ci.yml': yaml({ name: 'CI', on: 'pull_request' }),
      '.github/workflows/pr-pictures.yaml': yaml({ name: 'PR pictures', on: 'pull_request' }),
      '.github/workflows/README.md': '# not a workflow',
      '.github/ci.json': JSON.stringify({ autofix: { exempt: EXEMPT } }),
    });
    const { workflows, problems } = await checkTriggers(root, { parse: JSON.parse });
    expect(workflows.map((w) => w.file)).toEqual(['ci.yml', STUB, 'pr-pictures.yaml']);
    expect(problems).toEqual([]);
  });
  it("uses the app's own yaml package by default", async () => {
    const root = testApp({
      'node_modules/yaml/package.json': JSON.stringify({ name: 'yaml', main: 'index.js' }),
      'node_modules/yaml/index.js': 'exports.parse = (text) => JSON.parse(text);',
      [`.github/workflows/${STUB}`]: JSON.stringify({ on: { workflow_run: { workflows: [] } } }),
    });
    const { problems } = await checkTriggers(root);
    expect(problems).toEqual([expect.stringContaining('must list the workflows that wake it')]);
  });
});
