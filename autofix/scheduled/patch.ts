// The checks a scheduled fix's patch must pass before anything uses it,
// shared by the recheck job (recheck/action.yml, which applies it to a fresh
// checkout and runs the check again) and the publish job (publish.ts, which
// pushes it). The patch is hostile: Claude wrote it after reading the
// check's report, and a third party's pages where the check reads them. So
// its headers are checked first, then, once applied, the files git really
// staged (a header can name one file and its hunks another), and a symlink
// or submodule is refused outright.
//
// What a patch may touch is the caller's `allowed` globs (`*` within a
// folder, `**` across folders), less its `refused` ones and ALWAYS_REFUSED,
// which no caller can allow: the workflows, and the files that decide what
// `npm ci` installs and runs, since the recheck installs the patched tree.
// A line the patch adds may not hold any of the caller's `refused_lines`
// (`nosemgrep`, say): a check a fix could silence that way proves nothing.

/** Paths no scheduled fix may touch, whatever a caller allows. */
export const ALWAYS_REFUSED = [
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
    paths.add(m[1]);
    paths.add(m[2]);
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
    return fs.length > 0 && segmentMatches(gs[0], fs[0]) && go(gs.slice(1), fs.slice(1));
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
    (p) =>
      p.split('/').includes('..') ||
      deny.some((g) => matchesGlob(g, p)) ||
      !allow.some((g) => matchesGlob(g, p)),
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
 * The files a staged change really touches, from `git diff --cached --raw
 * -z --no-renames`: each path, and those git writes as a symlink (mode
 * 120000) or a submodule (160000), refused whatever the globs say.
 */
export function stagedFiles(raw: string): { paths: string[]; special: string[] } {
  const parts = raw.split('\0');
  const paths: string[] = [];
  const special: string[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [srcMode, dstMode] = parts[i].replace(/^:/, '').split(' ');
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

/**
 * Applies a patch to the index and working tree with `git`, and checks the
 * files it really staged. On a refusal the tree is reset and the reasons
 * returned; on success, the paths it changed.
 */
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
  const problems = [
    ...new Set([...staged.special, ...refusedPaths(staged.paths, rules.allowed, rules.refused)]),
  ].map((p) => `\`${p}\``);
  if (staged.paths.length === 0 || problems.length > 0) {
    git('reset', '--hard', 'HEAD');
    return { ok: false, problems: problems.length ? problems : ['(no files)'] };
  }
  return { ok: true, paths: staged.paths };
}
