import { beforeEach, describe, expect, it, vi } from 'vitest';

// Loaded afresh for each test, or Stryker would miss changes to its constants.
let dropBlock: (typeof import('./changes.ts'))['dropBlock'];
let fill: (typeof import('./changes.ts'))['fill'];
let ownBlock: (typeof import('./changes.ts'))['ownBlock'];
let placed: (typeof import('./changes.ts'))['placed'];
let putBlock: (typeof import('./changes.ts'))['putBlock'];
let renderChange: (typeof import('./changes.ts'))['renderChange'];
let shielded: (typeof import('./changes.ts'))['shielded'];
beforeEach(async () => {
  vi.resetModules();
  ({ dropBlock, fill, ownBlock, placed, putBlock, renderChange, shielded } = await import('./changes.ts'));
});

const WHERE = { repo: 'jbhirsh/app', number: 7, n: 1 };
const SHA = 'abcdef0123456789abcdef0123456789abcdef01';
const commit = (path: string) => ({
  sha: SHA,
  subject: 'x',
  files: [{ path, added: 1, removed: 0 }],
});
const START = '<!-- pr-changes:change:1 -->';
const END = '<!-- /pr-changes:change:1 -->';
const slot = `${START}\n${END}`;

describe('a path written as code', () => {
  const written = (path: string) =>
    /^- \[(.*)\]\(https:/.exec(
      renderChange(commit(path), WHERE)
        .split('\n')
        .find((l) => l.startsWith('- ['))!,
    )?.[1];

  it('turns a run of line breaks into one space', () => {
    expect(written('a\r\n\r\nb')).toBe('`a b`');
    expect(written('a\n\nb')).toBe('`a b`');
  });

  it('fences by more backticks than its longest run', () => {
    expect(written('a``b')).toBe('```a``b```');
    expect(written('a`b``c`d')).toBe('```a`b``c`d```');
    expect(written('a`b')).toBe('``a`b``');
  });

  it('pads the path with a space when it starts or ends with a backtick', () => {
    expect(written('`a')).toBe('`` `a ``');
    expect(written('a`')).toBe('`` a` ``');
    expect(written('`a`')).toBe('`` `a` ``');
    expect(written('a`b')).toBe('``a`b``');
    expect(written('ab')).toBe('`ab`');
  });
});

describe('shielded', () => {
  it('shields a tilde fence, but not two tildes or a fence indented four', () => {
    expect(shielded('~~~\nx\n~~~\n')).toHaveLength(1);
    expect(shielded('~~\nx\n~~\n')).toEqual([]);
    expect(shielded('    ```\nx\n    ```\n')).toEqual([]);
    expect(shielded('   ```\nx\n   ```\n')).toHaveLength(1);
    expect(shielded('``\nx\n``\n')).toEqual([]);
  });

  it('closes a fence only by its own character, and one that starts on the second line', () => {
    expect(placed(`\`\`\`\n~~~\n${slot}`)).toEqual([]);
    expect(placed(`\n\`\`\`\nx\n\`\`\`\n${slot}`)).toEqual([1]);
    expect(placed(`~~~\n\`\`\`\n${slot}`)).toEqual([]);
  });

  it('shields from another tool’s start to its end, a key of any length', () => {
    expect(placed(`<!-- describe:abc -->\n${slot}\n<!-- /describe:abc -->`)).toEqual([]);
    expect(placed(`<!-- describe:a -->\n${slot}\n<!-- /describe:a -->`)).toEqual([]);
    expect(placed(`<!-- describe:abc -->\nno end\n${slot}`)).toEqual([1]);
  });

  it('does not shield a block that only ends inside a fence', () => {
    expect(placed(`${START}\nx\n\`\`\`\n${END}\n\`\`\`\n`)).toEqual([1]);
    expect(ownBlock(`${START}\nx\n\`\`\`\n${END}\n\`\`\`\n`, 'change:1')).not.toBeNull();
  });
});

describe('a pair that is not one', () => {
  it('shields nothing for a start with no end', () => {
    expect(shielded('<!-- describe:abc -->\nno end')).toEqual([]);
  });

  it('is no slot when its end comes before its start', () => {
    expect(placed(`${END}\nx\n${START}`)).toEqual([]);
  });
});

describe('putBlock and dropBlock', () => {
  const marked = (text: string) => `${START}\n${text}\n${END}`;

  it('appends after the text with its trailing space trimmed, and keeps its start', () => {
    expect(putBlock('  text  \n\n', 'change:1', 'x')).toBe(`  text\n\n${marked('x')}\n`);
    expect(putBlock('  \n', 'change:1', 'x')).toBe(`${marked('x')}\n`);
  });

  it('drops a block with the blank lines that kept it apart', () => {
    expect(dropBlock(`a  \n\n${slot}\nb`, 'change:1')).toBe('a\n\nb');
    expect(dropBlock(`  a\n\n\n${slot}\n\n\n\nb`, 'change:1')).toBe('  a\n\nb');
    expect(dropBlock(`a\n\n${slot}\n\nb\nc`, 'change:1')).toBe('a\n\nb\nc');
    expect(dropBlock(`a\n\n${slot}\n`, 'change:1')).toBe('a');
    expect(dropBlock(`${slot}\n\n\nb`, 'change:1')).toBe('b');
    expect(dropBlock(`${slot}\n`, 'change:1')).toBe('');
    expect(dropBlock('no block', 'change:1')).toBe('no block');
    expect(dropBlock(`\`\`\`\n${slot}\n\`\`\`\n`, 'change:1')).toBe(`\`\`\`\n${slot}\n\`\`\`\n`);
  });
});

describe('placed, which slots count', () => {
  it('counts a slot only for a key of its own shape: change, a number from one, nothing after', () => {
    const key = (name: string) => `<!-- pr-changes:${name} -->\n<!-- /pr-changes:${name} -->`;
    expect(placed(key('change:1'))).toEqual([1]);
    expect(placed(key('change:12'))).toEqual([12]);
    expect(placed(key('change:1x'))).toEqual([]);
    expect(placed(key('change:0'))).toEqual([]);
    expect(placed(key('xchange:1'))).toEqual([]);
    expect(placed(key('change:01'))).toEqual([]);
  });

  it('wants one start and one end of it, each', () => {
    expect(placed(`${START}\n${START}\nx\n${END}`)).toEqual([]);
    expect(placed(`${START}\nx\n${END}\n${END}`)).toEqual([]);
    expect(placed(`${START}\nx\n${END}`)).toEqual([1]);
  });

  it('is empty when the end comes before the start', () => {
    expect(placed(`${END}\n${START}`)).toEqual([]);
  });
});

describe('fill, when the slots are not 1..n', () => {
  const two = (n: number) => `<!-- pr-changes:change:${n} -->\n<!-- /pr-changes:change:${n} -->`;
  const commits = [
    { sha: SHA, subject: 'one', files: [] },
    { sha: SHA, subject: 'two', files: [] },
  ];

  it('says a gap in the numbers is a problem, even with the right count', () => {
    for (const ns of [
      [1, 3],
      [2, 3],
      [3, 4],
    ]) {
      const found = fill(ns.map(two).join('\n\n'), commits, WHERE);
      expect(found.problem).toMatch(/put one slot per commit, numbered from 1/);
    }
    expect(fill([1, 2].map(two).join('\n\n'), commits, WHERE).problem).toBeNull();
  });
});

describe('dropBlock keeps the text after a block on its line', () => {
  it('removes only the newlines that follow the block', () => {
    expect(dropBlock(`A\n\n${slot}text\n\nmore`, 'change:1')).toBe('A\n\ntext\n\nmore');
    expect(dropBlock(`A\n\n${slot}\n\n\ntext\n\nmore`, 'change:1')).toBe('A\n\ntext\n\nmore');
  });
});

describe('placed needs its start before its end', () => {
  it('leaves out a slot whose end comes first', () => {
    expect(placed(`${END}\nx\n${START}`)).toEqual([]);
    expect(placed(`${START}\n${END}`)).toEqual([1]);
  });
});

describe('what the module sets up as it loads', () => {
  const load = () => {
    vi.resetModules();
    return import('./changes.ts');
  };

  it('writes a file’s line with GitHub’s anchor for its path, and counts files', async () => {
    const { renderChange } = await load();
    const text = renderChange({ ...commit('a.ts'), subject: 'a\u200bb\u202ec' }, WHERE);
    expect(text).toContain('**1. abc**');
    expect(text).toContain('<summary>1 file changed +1 −0</summary>');
    const anchor = '#diff-0d18d4eb377a214157ad45e7ee0f189a2d7370788a483e729c7f269d94cafe41';
    expect(text).toContain(anchor);
  });

  it('leaves out a slot that holds another tool’s marker, and names a change it can’t mark', async () => {
    const { blocks, placed } = await load();
    expect(placed(`${START}\n<!-- gif:ab -->\n${END}`)).toEqual([]);
    expect(placed(`${START}\n<!-- Gif:ab -->\n${END}`)).toEqual([1]);
    expect(() => blocks.markers('a b')).toThrow('a change numbered "a b" can\'t mark its block in a PR description');
  });
});

describe('ownBlock', () => {
  it('is none in a fence that is still open where the block ends', () => {
    expect(ownBlock(`\`\`\`\n${slot}`, 'change:1')).toBeNull();
  });
});
