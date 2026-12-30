// The checks a scheduled fix's patch must pass, for the recheck and publish
// jobs. The patch is hostile: headers are checked, then the files git
// staged.
//
// It may touch only the caller's `allowed` globs, less `refused` and
// ALWAYS_REFUSED. Added lines can't hold `refused_lines`, or a check could be
// silenced.

// No caller may allow workflows or files deciding what `npm ci` installs and runs, as the recheck installs
// the patched tree. In globs, `*` stays within a folder; `**` crosses.

/** Paths no scheduled fix may touch, whatever a caller allows. */
import { must } from '../../lib/must.ts';

const ALWAYS_REFUSED = [
  '.github/**',
  '**/package.json',
  '**/package-lock.json',
  '**/npm-shrinkwrap.json',
  '**/.npmrc',
  '**/node_modules/**',
];

/** The files a `git diff` patch touches, both sides of a rename. */
export function patchPaths(patch: string): string[] {
  const paths = new Set<string>();
  for (const m of patch.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) {
    paths.add(must(m[1]));
    paths.add(must(m[2]));
  }
  return [...paths];
}

/** One path segment against one glob segment: `*` any run, `?` one character. */
function segmentMatches(glob: string, name: string): boolean {
  let g = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (g < glob.length && (glob[g] === '?' || glob[g] === name[n])) {
      g++;
      n++;
    } else if (g < glob.length && glob[g] === '*') {
      star = g++;
      mark = n;
    } else if (star >= 0) {
      g = star + 1;
      n = ++mark;
    } else return false;
  }
  while (glob[g] === '*') g++;
  return g === glob.length;
}

/**
 * Whether a whole path matches a glob: `**` any number of folders, `*` and
 * `?` within one. Matched segment by segment, with no RegExp built from it.
 */
export function matchesGlob(glob: string, file: string): boolean {
  const go = (gs: string[], fs: string[]): boolean => {
    if (gs.length === 0) return fs.length === 0;
    if (gs[0] === '**') return go(gs.slice(1), fs) || (fs.length > 0 && go(gs, fs.slice(1)));
    return fs.length > 0 && segmentMatches(must(gs[0]), must(fs[0])) && go(gs.slice(1), fs.slice(1));
  };
  return go(glob.split('/'), file.split('/'));
}

/** Newline-separated globs or patterns, blanks dropped. */
export function lines(text: string | undefined): string[] {
  return (text ?? '')
    .split('\n')
    .map((g) => g.trim())
    .filter(Boolean);
}

/**
 * The paths a fix may not touch: `..`, ALWAYS_REFUSED, any `refused` glob,
 * or any path no `allowed` glob matches.
 */
export function refusedPaths(paths: string[], allowed: string[], refused: string[] = []): string[] {
  const allow = allowed.map((g) => g.trim()).filter(Boolean);
  const deny = [...ALWAYS_REFUSED, ...refused.map((g) => g.trim()).filter(Boolean)];
  return paths.filter(
    (p) => p.split('/').includes('..') || deny.some((g) => matchesGlob(g, p)) || !allow.some((g) => matchesGlob(g, p)),
  );
}

/** The lines a patch adds (its `+` lines, not the `+++` headers). */
export function addedLines(patch: string): string[] {
  return patch
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1));
}

/** The refused patterns an added line holds, case ignored, each once. */
export function refusedLinesIn(patch: string, patterns: string[]): string[] {
  const added = addedLines(patch).map((l) => l.toLowerCase());
  return patterns.filter((p) => added.some((l) => l.includes(p.toLowerCase())));
}

/**
 * The files a staged change touches, from `git diff --cached --raw -z --no-renames`. Symlinks (120000) and
 * submodules (160000) are refused.
 */
export function stagedFiles(raw: string): { paths: string[]; special: string[] } {
  const parts = raw.split('\0');
  const paths: string[] = [];
  const special: string[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [srcMode, dstMode] = must(parts[i]).replace(/^:/, '').split(' ');
    const file = parts[i + 1];
    if (!file) continue;
    paths.push(file);
    if ([srcMode, dstMode].some((m) => m === '120000' || m === '160000')) special.push(file);
  }
  return { paths, special };
}

export type Rules = { allowed: string[]; refused: string[]; refusedLines: string[] };

/** What's wrong with a patch by its own text: paths, then added lines. */
export function patchProblems(patch: string, rules: Rules): string[] {
  const paths = patchPaths(patch);
  if (paths.length === 0) return ['(no files)'];
  return [
    ...refusedPaths(paths, rules.allowed, rules.refused).map((p) => `\`${p}\``),
    ...refusedLinesIn(patch, rules.refusedLines).map((p) => `a line holding \`${p}\``),
  ];
}

/** Applies a patch and checks the staged files. Refusal resets the tree; success returns the paths. */
export function applyChecked(
  git: (...args: string[]) => string,
  patchFile: string,
  patch: string,
  rules: Rules,
): { ok: true; paths: string[] } | { ok: false; problems: string[] } {
  const before = patchProblems(patch, rules);
  if (before.length > 0) return { ok: false, problems: before };
  git('apply', '--index', '--', patchFile);
  const staged = stagedFiles(git('diff', '--cached', '--raw', '-z', '--no-renames', 'HEAD'));
  const problems = [...new Set([...staged.special, ...refusedPaths(staged.paths, rules.allowed, rules.refused)])].map(
    (p) => `\`${p}\``,
  );
  if (staged.paths.length === 0 || problems.length > 0) {
    git('reset', '--hard', 'HEAD');
    return { ok: false, problems: problems.length ? problems : ['(no files)'] };
  }
  return { ok: true, paths: staged.paths };
}
