// An in-memory git for the sync's tests, speaking the commands sync.ts and its fake GitHub run.
// Each real git command is a process, and one publish runs dozens, which is too slow for a unit
// test. Objects are hashed as git hashes them, so ids match. test-git.integration.test.ts holds its answers
// equal to real git's.

import { createHash } from 'node:crypto';
import type { Git } from './git.ts';

/** A file as a commit takes it: text or bytes, or with a mode of its own. */
export type Entry = string | Buffer | { mode: string; content?: string | Buffer };

type Kind = 'blob' | 'tree' | 'commit';
type File = { mode: string; sha: string };
type Files = Map<string, File>;

/** Who commits, and when, unless a command's env says otherwise. */
export const PERSON = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_AUTHOR_DATE: '1700000000 +0000',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
  GIT_COMMITTER_DATE: '1700000000 +0000',
};

const fail = (stderr: string) => Object.assign(new Error(`Command failed: git\n${stderr}`), { stderr });

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export class Repo {
  objects = new Map<string, { kind: Kind; data: Buffer }>();
  refs = new Map<string, string>();
  config = new Map<string, string>();
  index: Files = new Map();

  put(kind: Kind, data: Buffer): string {
    const sha = createHash('sha1').update(`${kind} ${data.length}\0`).update(data).digest('hex');
    this.objects.set(sha, { kind, data });
    return sha;
  }

  data(sha: string): Buffer {
    const object = this.objects.get(sha);
    if (!object) throw fail(`fatal: bad object ${sha}`);
    return object.data;
  }

  /** The commit a name stands for, or its tree for `name^{tree}`. */
  resolve(name: string): string {
    if (name.endsWith('^{tree}')) return this.tree(this.resolve(name.slice(0, -'^{tree}'.length)));
    const sha = this.refs.get(name === 'HEAD' ? 'refs/heads/main' : name) ?? this.refs.get(`refs/heads/${name}`);
    if (sha) return sha;
    if (this.objects.has(name)) return name;
    throw fail(`fatal: ambiguous argument '${name}': unknown revision`);
  }

  /** The tree of a commit, or the tree itself. */
  tree(sha: string): string {
    if (this.objects.get(sha)?.kind === 'tree') return sha;
    return this.data(sha)
      .toString()
      .slice('tree '.length, 'tree '.length + 40);
  }

  parents(commit: string): string[] {
    const head = this.data(commit).toString().split('\n\n')[0];
    return [...head.matchAll(/^parent (\w{40})$/gm)].map((m) => m[1]);
  }

  /** A tree's own entries, in git's order. */
  entries(tree: string): { mode: string; kind: Kind; sha: string; name: string }[] {
    const data = this.data(tree);
    const out = [];
    for (let at = 0; at < data.length;) {
      const space = data.indexOf(' ', at);
      const nul = data.indexOf(0, space);
      const mode = data.subarray(at, space).toString().padStart(6, '0');
      const kind: Kind = mode === '040000' ? 'tree' : 'blob';
      out.push({
        mode,
        kind,
        sha: data.subarray(nul + 1, nul + 21).toString('hex'),
        name: data.subarray(space + 1, nul).toString(),
      });
      at = nul + 21;
    }
    return out;
  }

  /** Every file under a tree, by path. */
  files(tree: string, under = ''): Files {
    const out: Files = new Map();
    for (const { mode, kind, sha, name } of this.entries(tree)) {
      if (kind !== 'tree') out.set(under + name, { mode, sha });
      else for (const [path, file] of this.files(sha, `${under}${name}/`)) out.set(path, file);
    }
    return out;
  }

  writeTree(files: Files): string {
    const own = new Map<string, File>();
    const dirs = new Map<string, Files>();
    for (const [path, file] of files) {
      const slash = path.indexOf('/');
      if (slash < 0) {
        own.set(path, file);
        continue;
      }
      const dir = path.slice(0, slash);
      const inside = dirs.get(dir) ?? new Map<string, File>();
      dirs.set(dir, inside.set(path.slice(slash + 1), file));
    }
    for (const [dir, inside] of dirs) own.set(dir, { mode: '40000', sha: this.writeTree(inside) });
    // git sorts a directory as its name with a slash.
    const key = (name: string) => (dirs.has(name) ? `${name}/` : name);
    const names = [...own.keys()].sort((a, b) => byName(key(a), key(b)));
    const parts = names.map((name) => {
      const { mode, sha } = own.get(name) as File;
      return Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(sha, 'hex')]);
    });
    return this.put('tree', Buffer.concat(parts));
  }

  writeCommit(tree: string, parents: string[], message: string, env: Record<string, string>): string {
    const who = { ...PERSON, ...env };
    const lines = [
      `tree ${tree}`,
      ...parents.map((p) => `parent ${p}`),
      `author ${who.GIT_AUTHOR_NAME} <${who.GIT_AUTHOR_EMAIL}> ${who.GIT_AUTHOR_DATE}`,
      `committer ${who.GIT_COMMITTER_NAME} <${who.GIT_COMMITTER_EMAIL}> ${who.GIT_COMMITTER_DATE}`,
    ];
    return this.put('commit', Buffer.from(`${lines.join('\n')}\n\n${message}`));
  }

  /** Commits these files over a branch's, and returns the new head. */
  commit(more: Record<string, Entry>, message = 'app', branch = 'main'): string {
    const ref = `refs/heads/${branch}`;
    const head = this.refs.get(ref);
    const files: Files = head ? this.files(this.tree(head)) : (new Map() as Files);
    for (const [path, entry] of Object.entries(more)) {
      const given = typeof entry === 'string' || Buffer.isBuffer(entry) ? { mode: '100644', content: entry } : entry;
      const sha =
        given.content === undefined
          ? (files.get(path) as File).sha
          : this.put('blob', Buffer.from(given.content as string));
      files.set(path, { mode: given.mode, sha });
    }
    const next = this.writeCommit(this.writeTree(files), head ? [head] : [], `${message}\n`, {});
    this.refs.set(ref, next);
    return next;
  }

  /** The commit and every commit behind it. */
  history(commit: string): string[] {
    const seen = new Set([commit]);
    for (const sha of seen) for (const parent of this.parents(sha)) seen.add(parent);
    return [...seen];
  }

  /** `rev:path`, as its blob's bytes. */
  blobAt(spec: string): Buffer {
    const colon = spec.indexOf(':');
    const file = this.files(this.tree(this.resolve(spec.slice(0, colon)))).get(spec.slice(colon + 1));
    if (!file) throw fail(`fatal: path '${spec.slice(colon + 1)}' does not exist`);
    return this.data(file.sha);
  }

  /** The paths that differ between two commits, with both sides. */
  changes(from: string, to: string): [string, File | undefined, File | undefined][] {
    const a = this.files(this.tree(from));
    const b = this.files(this.tree(to));
    return [...new Set([...a.keys(), ...b.keys()])]
      .sort(byName)
      .map((path): [string, File | undefined, File | undefined] => [path, a.get(path), b.get(path)])
      .filter(([, x, y]) => x?.sha !== y?.sha || x?.mode !== y?.mode);
  }

  take(from: Repo) {
    for (const [sha, object] of from.objects) this.objects.set(sha, object);
  }
}

const NONE = '0'.repeat(40);
const lines = (list: string[]) => list.map((line) => `${line}\n`).join('');

/**
 * Repositories by name: a remote's URL, or the folder a command runs in.
 */
export function fakeGitWorld() {
  const repos = new Map<string, Repo>();
  const repo = (name: string) => {
    const found = repos.get(name) ?? new Repo();
    repos.set(name, found);
    return found;
  };

  const updateIndex = (here: Repo, flags: string[], words: string[]) => {
    if (flags.includes('--force-remove')) {
      here.index.delete(words[0]);
      return '';
    }
    const [mode, sha, path] = words[0].split(',');
    if (!/^[0-9a-f]{40}$/.test(sha)) throw fail(`error: option 'cacheinfo' expects <mode>,<sha1>,<path>\n`);
    here.index.set(path, { mode, sha });
    return '';
  };

  /** ls-tree of a commit, whole or one path down it. */
  const lsTree = (here: Repo, rest: string[]) => {
    const tree = here.tree(here.resolve(rest[0]));
    if (rest.length === 1) return lines(here.entries(tree).map((e) => `${e.mode} ${e.kind} ${e.sha}\t${e.name}`));
    let found: { mode: string; kind: Kind; sha: string } | undefined;
    for (const name of rest[2].split('/')) {
      const inside = found === undefined ? tree : found.kind === 'tree' ? found.sha : undefined;
      found = inside === undefined ? undefined : here.entries(inside).find((e) => e.name === name);
      if (!found) return '';
    }
    return `${found?.mode} ${found?.kind} ${found?.sha}\t${rest[2]}\n`;
  };

  const diff = (here: Repo, flags: string[], words: string[]) => {
    const [from, to] = words.map((name) => here.resolve(name));
    return lines(
      here.changes(from, to).map(([path, a, b]) => {
        const linked = (file?: File) => file?.mode === '120000';
        const letter = !a ? 'A' : !b ? 'D' : linked(a) !== linked(b) ? 'T' : 'M';
        if (flags.includes('--name-status')) return `${letter}\t${path}`;
        return `:${a?.mode ?? '000000'} ${b?.mode ?? '000000'} ${a?.sha ?? NONE} ${b?.sha ?? NONE} ${letter}\t${path}`;
      }),
    );
  };

  const push = (here: Repo, flags: string[], words: string[]) => {
    const [url, spec] = words;
    const there = repo(url);
    const [sha, ref] = spec.split(':');
    // A lease covers the ref it names. Any other ref only moves forward.
    const flag = flags.find((f) => f.startsWith('--force-with-lease='));
    const [leased, lease] = flag?.slice('--force-with-lease='.length).split(':') ?? [];
    const old = there.refs.get(ref);
    const covered = leased === ref;
    const forward = !old || !sha || here.history(sha).includes(old);
    if (covered ? (old ?? '') !== lease : !forward) {
      const why = covered ? 'stale info' : 'non-fast-forward';
      throw fail(` ! [rejected]        ${sha} -> ${ref} (${why})\n`);
    }
    there.take(here);
    if (sha) there.refs.set(ref, sha);
    else there.refs.delete(ref);
    return '';
  };

  /** git in a folder. It throws on a command it doesn't know. */
  const gitIn =
    (cwd: string): Git =>
    (args, { input, env = {} } = {}) => {
      // `-c name=value` sets nothing here.
      let at = 0;
      while (args[at] === '-c') at += 2;
      const [command, ...rest] = args.slice(at);
      const here = repo(cwd);
      const flags = rest.filter((arg) => arg.startsWith('-'));
      const words = rest.filter((arg) => !arg.startsWith('-'));
      switch (command) {
        case 'init':
          return '';
        case 'config':
          here.config.set(words[0], words[1]);
          return '';
        case 'rev-parse':
          return `${here.resolve(words[0])}\n`;
        case 'ls-remote': {
          const sha = repo(words[0]).refs.get(words[1]);
          return sha ? `${sha}\t${words[1]}\n` : '';
        }
        case 'fetch':
          here.take(repo(here.config.get('remote.origin.url') as string));
          return '';
        case 'cat-file':
          return here.blobAt(words[1]).toString();
        case 'show': {
          if (!flags.includes('--name-only')) return here.blobAt(words[0]).toString();
          const commit = here.resolve(words[0]);
          return lines(here.changes(here.parents(commit)[0], commit).map(([path]) => path));
        }
        case 'read-tree':
          here.index = here.files(here.tree(here.resolve(words[0])));
          return '';
        case 'hash-object':
          return `${here.put('blob', Buffer.from(input ?? ''))}\n`;
        case 'update-index':
          return updateIndex(here, flags, words);
        case 'write-tree':
          return `${here.writeTree(here.index)}\n`;
        case 'commit-tree': {
          const [tree, , parent, , ...message] = rest;
          const text = message.filter((part) => part !== '-m').join('\n\n');
          return `${here.writeCommit(tree, [parent], `${text}\n`, env)}\n`;
        }
        case 'ls-tree':
          return lsTree(here, rest);
        case 'update-ref':
          if (flags.includes('-d')) here.refs.delete(words[0]);
          else here.refs.set(words[0], words[1]);
          return '';
        case 'merge-base': {
          const theirs = new Set(here.history(here.resolve(words[0])));
          return `${here.history(here.resolve(words[1])).find((sha) => theirs.has(sha))}\n`;
        }
        case 'rev-list': {
          const [from, to] = words[0].split('..').map((name) => here.resolve(name));
          const had = new Set(here.history(from));
          return `${here.history(to).filter((sha) => !had.has(sha)).length}\n`;
        }
        case 'diff':
          return diff(here, flags, words);
        case 'log': {
          const [from, to] = words[0].split('..').map((name) => here.resolve(name));
          const had = new Set(here.history(from));
          const commits = here.history(to).filter((sha) => !had.has(sha));
          return lines(
            commits.reverse().map((sha) => {
              const message = here.data(sha).toString().split('\n\n')[1];
              return `${here.parents(sha).join(' ')}|${message.split('\n')[0]}`;
            }),
          );
        }
        case 'push':
          return push(here, flags, words);
        default:
          throw new Error(`the fake git has no ${args.join(' ')}`);
      }
    };

  /** A second name for a repository. */
  const alias = (name: string, to: Repo) => void repos.set(name, to);

  return { repo, alias, gitIn };
}
