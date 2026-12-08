import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAsScript } from '../lib/test-script.ts';
import {
  caretFor,
  dependabotFindings,
  expoManaged,
  ignoreFilesArgs,
  isPinnedImage,
  isPinnedRange,
  packageFindings,
  pinOnLine,
  rangeOf,
  typeCoverageFindings,
  yamlFiles,
  yamlFindings,
} from './check.ts';

function checkout(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'pins-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

describe('rangeOf, only an alias at the start and to the end', () => {
  it('does not read an alias out of the middle of a spec', () => {
    expect(rangeOf('git+npm:foo@1.0')).toBeNull();
    expect(rangeOf('npm:foo@1.0\nx')).toBeNull();
  });

  it('does not take a scheme from the middle of a range', () => {
    expect(rangeOf('^1.0.0 || x:y')).toBe('^1.0.0 || x:y');
  });
});

describe('isPinnedRange, the edges', () => {
  it.each(['1 - 2', '1.2.3 - 2.0.0', '<2.1', '<10.1', '1.0 - 2'])('pins %s', (range) => {
    expect(isPinnedRange(range)).toBe(true);
  });

  it.each([
    '<10',
    '<10.0',
    '<2.0.0',
    '<v2',
    '< 2',
    '^1.0.0 || >=1.2.3',
    '<2 >=1.2',
    '1 -2',
    '1.x1',
    '~>1',
    'latest.x',
  ])('leaves %s free', (range) => {
    expect(isPinnedRange(range)).toBe(false);
  });

  it('pins an exact or tilde version named in any part of an || range', () => {
    expect(isPinnedRange('^1 || ~>1.2')).toBe(true);
    expect(isPinnedRange('^1 || =v1.2')).toBe(true);
    expect(isPinnedRange('^1 ||  v1.2.3 ')).toBe(true);
  });

  it('offers a caret for a version with spaces around it', () => {
    expect(caretFor('1.2.3 ')).toBe('^1.2.3');
    expect(caretFor(' 1.2.3')).toBe('^1.2.3');
  });
});

describe('packageFindings, odd package.json', () => {
  it('reads a dependency field that is null as empty', () => {
    expect(packageFindings('{"dependencies": null, "overrides": null}')).toEqual([]);
  });

  it('puts an override finding on line 1 when its name is not written as a key', () => {
    const text = JSON.stringify({ overrides: { 'foo@^1': '1.2.3' } }, null, 2);
    const found = packageFindings(text);
    expect(found).toHaveLength(1);
    expect(found[0].line).toBe(1);
    expect(found[0].message).toBe(
      'the override of foo has no reason: say why, and when to delete it, in "//overrides".',
    );
  });

  it('cuts a version selector only up to the end of a line', () => {
    const text = JSON.stringify({ overrides: { 'foo@1\nbar': '1.2.3' } }, null, 2);
    expect(packageFindings(text)[0].message).toContain('the override of foo@1\nbar has no');
  });

  it('does not throw for an Expo app with no exclude list', () => {
    const root = checkout({
      'node_modules/expo/bundledNativeModules.json': '{"a": "1"}',
    });
    expect([...expoManaged(root, { dependencies: { expo: '1' } })].sort()).toEqual([
      '@types/react',
      'a',
      'expo',
    ]);
  });
});

describe('ignoreFilesArgs, shell words', () => {
  it('reads commands joined without spaces round the operator', () => {
    for (const joined of [
      'echo;type-coverage --ignore-files x',
      'echo&type-coverage --ignore-files x',
      'echo|type-coverage --ignore-files x',
      'echo&&type-coverage --ignore-files x',
      'echo||type-coverage --ignore-files x',
      'echo\ntype-coverage --ignore-files x',
    ]) {
      expect(ignoreFilesArgs(joined)).toEqual(['x']);
    }
  });

  it('does not make a word of the spaces between words', () => {
    expect(ignoreFilesArgs('type-coverage  --ignore-files   a')).toEqual(['a']);
    expect(ignoreFilesArgs('  type-coverage --ignore-files a  ')).toEqual(['a']);
    expect(ignoreFilesArgs('type-coverage --ignore-files ')).toEqual([]);
    expect(ignoreFilesArgs('type-coverage --ignore-files  ; echo')).toEqual([]);
    expect(ignoreFilesArgs('type-coverage --ignore-files')).toEqual([]);
  });

  it('reads an unterminated quote to the end, as it is', () => {
    expect(ignoreFilesArgs('type-coverage --ignore-files "a')).toEqual(['a']);
    expect(ignoreFilesArgs("type-coverage --ignore-files 'a")).toEqual(['a']);
    expect(ignoreFilesArgs('type-coverage --ignore-files a\\')).toEqual(['a']);
  });
});

describe('typeCoverageFindings, which note a glob needs', () => {
  const pkg = (extra: Record<string, unknown>) => JSON.stringify(extra, null, 2);

  it('keeps where a glob came from the config when a script ignores it too', () => {
    const found = typeCoverageFindings(
      pkg({
        scripts: { tc: 'type-coverage --ignore-files a/b' },
        typeCoverage: { ignoreFiles: ['a/b'] },
      }),
    );
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain('(typeCoverage.ignoreFiles)');
  });

  it('takes a reason only from after the glob', () => {
    // The glob alone holds three words: it is not the reason.
    const glob = 'ios/native/modules/**';
    const found = typeCoverageFindings(
      pkg({ typeCoverage: { ignoreFiles: [glob] }, '//typeCoverage': [`${glob}: v2.9.0`] }),
    );
    expect(found).toHaveLength(1);
    expect(found[0].message).toContain(`type-coverage ignores ${glob}`);
    expect(
      typeCoverageFindings(
        pkg({
          typeCoverage: { ignoreFiles: [glob] },
          '//typeCoverage': [`${glob}: generated by the native toolchain`],
        }),
      ),
    ).toEqual([]);
  });

  it('skips a script that is not a string', () => {
    expect(typeCoverageFindings(pkg({ scripts: { a: 7, b: null } }))).toEqual([]);
  });
});

describe('dependabotFindings, where a list ends and a reason starts', () => {
  const found = (text: string) => dependabotFindings(text, 'd.yml').map((f) => f.line);

  it('takes a reason comment on the first line of the file', () => {
    expect(found('# held because of a broken release\nignore:\n  - dependency-name: a\n')).toEqual(
      [],
    );
  });

  it('reads a whole block of comments above, not only the nearest line', () => {
    expect(
      found('# held because\n# of a broken release\nignore:\n  - dependency-name: a\n'),
    ).toEqual([]);
    expect(found('# one\n# two\nignore:\n  - dependency-name: a\n')).toEqual([4]);
  });

  it('wants ignore: to be the whole of the key, alone on its line', () => {
    expect(found('  reignore:\n    - dependency-name: a\n')).toEqual([]);
    expect(found('  ignore: foo\n    - dependency-name: a\n')).toEqual([]);
    expect(found('  -  ignore:\n      - dependency-name: a\n')).toEqual([2]);
    expect(found('  ignore: # none\n    - dependency-name: a\n')).toEqual([2]);
  });

  it('reads an entry past blank and whitespace-only lines', () => {
    expect(
      found('    ignore:\n      - dependency-name: a\n\n      - dependency-name: b\n'),
    ).toEqual([2, 4]);
    expect(
      found('    ignore:\n      - dependency-name: a\n  \n      - dependency-name: b\n'),
    ).toEqual([2, 4]);
  });

  it('ends the list at a line of lower indent, or a sibling key at its own', () => {
    expect(
      found('  x:\n    ignore:\n      - dependency-name: a\n  y:\n  - dependency-name: z\n'),
    ).toEqual([3]);
    expect(found('ignore:\n- dependency-name: a\nother:\n- dependency-name: z\n')).toEqual([2]);
    expect(found('ignore:\n- dependency-name: a\n- dependency-name: b\n')).toEqual([2, 3]);
  });

  it('reads only a list item that opens with a dependency name', () => {
    expect(found('ignore:\n  x: - dependency-name: foo\n')).toEqual([]);
    expect(found('ignore:\n  -  dependency-name:  foo\n')).toEqual([2]);
    expect(found('ignore:\n  - dependency-name:\tfoo\n')).toEqual([2]);
    expect(found('ignore:\n  - dependency-name:"foo"\n')).toEqual([2]);
  });
});

describe('docker images and versions on a line', () => {
  it('knows a pinned image tag by its first two numbers, and an untagged one not', () => {
    expect(isPinnedImage('nginx:1.2')).toBe(true);
    expect(isPinnedImage('nginx:v1.2')).toBe(true);
    expect(isPinnedImage('nginx:1')).toBe(false);
    expect(isPinnedImage('nginx')).toBe(false);
    expect(isPinnedImage('host:5000/nginx')).toBe(false);
  });

  it('reads an image on a docker command only when it is a whole token', () => {
    expect(pinOnLine('run: docker run nginx:1.25)')).toBeNull();
    expect(pinOnLine('run: docker run nginx:1.25')).toBe(
      'the image nginx:1.25 is pinned to a version',
    );
    expect(pinOnLine('run: docker run  --rm   nginx:1.25')).toBe(
      'the image nginx:1.25 is pinned to a version',
    );
    expect(pinOnLine('run: docker run nginx:1.25;')).toBeNull();
  });

  it('reads an action at version 1.2 or a longer one', () => {
    expect(pinOnLine('- uses: foo/bar@v1.2')).toBe('foo/bar is used at v1.2, below its major');
    expect(pinOnLine('- uses: foo/bar@1.2.3')).toBe('foo/bar is used at 1.2.3, below its major');
    expect(pinOnLine('- uses: foo/bar@v1')).toBeNull();
    expect(pinOnLine('  version: 1.2')).toBe('version holds 1.2, below its major');
    expect(pinOnLine('  version: 1')).toBeNull();
  });
});

describe('yamlFindings, where the reason may be', () => {
  const found = (text: string) => yamlFindings(text, 'w.yml').map((f) => f.line);

  it('takes a reason right after # with no space', () => {
    expect(found('  node-version: 20.1 #because of this reason\n')).toEqual([]);
    expect(found('  node-version: 20.1 # x\n')).toEqual([1]);
    expect(found('  node-version: 20.1 #\tbecause of this reason\n')).toEqual([]);
  });

  it('takes the reason above the step a pin is in, past comments and blank lines', () => {
    const above = '# we hold this because of some reason\n';
    expect(found(`${above}- name: outer\n  with:\n    - uses: foo@1.2.3\n`)).toEqual([4]);
    expect(found(`${above}- name: a\n# inner note\n  uses: foo@1.2.3\n`)).toEqual([]);
    expect(found(`${above}- name: a\n\n  uses: foo@1.2.3\n`)).toEqual([]);
    expect(found(`${above}- name: a\n  with:\n    key: v\n  uses: foo@1.2.3\n`)).toEqual([]);
    expect(found(`${above}- name: parent\n  - run: x\n  uses: foo@1.2.3\n`)).toEqual([]);
  });

  it('reads an input default only under a key that names a version', () => {
    const under = (key: string, between = '') =>
      found(`inputs:\n  ${key}:\n${between}    default: '20.1'\n`);
    expect(under('node-version')).toEqual([3]);
    expect(under('node-version', '\n')).toEqual([4]);
    expect(under('node-version', '# a note\n')).toEqual([4]);
    expect(under('name')).toEqual([]);
    expect(under('name', '\n')).toEqual([]);
    expect(found('inputs:\n  - version:\n      default: 20.1\n')).toEqual([3]);
  });

  it('cuts a trailing comment before it reads the pin', () => {
    expect(found('  node-version: 20.1 # x\n')).toEqual([1]);
    expect(found('  node-version: 20.1 # x\n  other: 1\n')).toEqual([1]);
  });
});

describe('yamlFiles, in order and by exact name', () => {
  it('lists workflow and action files by their whole names, sorted', () => {
    const root = checkout({
      'z/action.yml': '',
      'action.yaml': '',
      'm/action.yml': '',
      'myaction.yml': '',
      'action.yml.bak': '',
      '.github/workflows/ci.yml': '',
      '.github/workflows/b.yaml': '',
      '.github/workflows/c.yml.bak': '',
      '.github/workflows/d.ymlx': '',
      'other/ci.yml': '',
      '.github/other/x.yml': '',
    });
    expect(yamlFiles(root)).toEqual([
      '.github/workflows/b.yaml',
      '.github/workflows/ci.yml',
      'action.yaml',
      'm/action.yml',
      'z/action.yml',
    ]);
  });
});

describe('the command line', () => {
  it('prints and exits 0 for a clean checkout, 1 for a pin', async () => {
    const file = new URL('./check.ts', import.meta.url).pathname;
    const clean = checkout({ 'package.json': '{"dependencies": {"a": "^1.0.0"}}' });
    expect(await runAsScript(file, [], { APP_ROOT: clean })).toBe(0);
    const pinned = checkout({ 'package.json': '{"dependencies": {"a": "1.0.0"}}' });
    expect(await runAsScript(file, [], { APP_ROOT: pinned })).toBe(1);
  });
});

describe('yamlFindings: comment lines', () => {
  it('does not read a comment at the start of a line as a docker command', () => {
    for (const line of [
      '# docker run node:20.1',
      '# docker pull node:20.1',
      '#docker run node:20.1 --x',
    ]) {
      expect(yamlFindings(`${line}\n`, 'w.yml')).toEqual([]);
    }
    expect(yamlFindings('run: docker run node:20.1\n', 'w.yml')).toHaveLength(1);
  });
});

describe('ignoreFilesArgs, which word runs type-coverage', () => {
  const globs = (script: string) => ignoreFilesArgs(script);

  it('takes the bin bare, by path, or with any version, and only as the whole name', () => {
    expect(globs('type-coverage --ignore-files a')).toEqual(['a']);
    expect(globs('npx type-coverage@1.2.3 --ignore-files a')).toEqual(['a']);
    expect(globs('./node_modules/.bin/type-coverage --ignore-files a')).toEqual(['a']);
    expect(globs('npx type-coverage@ --ignore-files a')).toEqual(['a']);
    expect(globs('type-coverage-extra --ignore-files a')).toEqual([]);
    expect(globs('xtype-coverage --ignore-files a')).toEqual([]);
    expect(globs('type-coverage@a/b --ignore-files a')).toEqual([]);
    expect(globs('echo type-coverage/x --ignore-files a')).toEqual([]);
  });
});

describe('yamlFindings: an input default and its parent', () => {
  const found = (text: string) => yamlFindings(text, 'w.yml').map((f) => f.line);

  it('reads the key on the first line of the file, past a whitespace-only line shorter than the indent', () => {
    expect(found('version:\n  default: 20.1\n')).toEqual([2]);
    expect(found('inputs:\n  version:\n    description: x\n \n    default: 20.1\n')).toEqual([5]);
    expect(found('inputs:\n  name:\n    description: x\n \n    default: 20.1\n')).toEqual([]);
  });

  it('reads the key after a dash, trimmed', () => {
    expect(found('inputs:\n  - version:\n      default: 20.1\n')).toEqual([3]);
    expect(found('inputs:\n  -   name:\n      default: 20.1\n')).toEqual([]);
    expect(found('inputs:\n  -version:\n      default: 20.1\n')).toEqual([3]);
  });
});

describe('dependabotFindings: the list ends at a key of its own level', () => {
  it('stops at a same-indent line that is not an entry', () => {
    const text = 'x:\n  ignore:\n  other: 1\n  - dependency-name: foo\n';
    expect(dependabotFindings(text, 'd.yml')).toEqual([]);
  });

  it('reads both lines of a two-line reason', () => {
    const text = '# pinned\n# because of a regression upstream\nignore:\n  - dependency-name: a\n';
    expect(dependabotFindings(text, 'd.yml')).toEqual([]);
    const split = '# held back\n# upstream regression\nignore:\n  - dependency-name: a\n';
    expect(dependabotFindings(split, 'd.yml')).toEqual([]);
    const only = '# pinned\n\n# short\nignore:\n  - dependency-name: a\n';
    expect(dependabotFindings(only, 'd.yml')).toHaveLength(1);
  });
});

describe('yamlFiles skips the folders that are not the app’s', () => {
  it.each(['node_modules', 'dist', 'build', 'coverage', 'ios', 'android'])('%s', (dir) => {
    const root = checkout({ [`${dir}/x/action.yml`]: '', 'keep/action.yml': '' });
    expect(yamlFiles(root)).toEqual(['keep/action.yml']);
  });
});
