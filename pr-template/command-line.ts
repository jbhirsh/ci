// A Claude Code Bash command line, read as the shell reads it. It gives the words, the
// heredocs and the PR a `gh api` command creates, edits or marks ready. Nothing runs.

import path from 'node:path';
import { must } from '../lib/must.ts';

/** A file's text, or null when it can't be read. */
export type Read = (file: string) => string | null;

/** A word as it is being read, and the quote it is inside. */
type Reading = { word: string; live: boolean; dynamic: boolean; quote: '"' | "'" | null };

/** `c`, which the shell would expand when it is `$` or a backtick. */
function add(at: Reading, c: string) {
  if (c === '$' || c === '`') at.dynamic = true;
  at.word += c;
}

/** Reads the character at `i` inside a quote: the last index it took. */
function quoted(at: Reading, text: string, i: number): number {
  const c = must(text[i]);
  if (c === at.quote) at.quote = null;
  else if (at.quote === "'") at.word += c;
  else if (c === '\\' && /["\\$`]/.test(text[i + 1] ?? '')) at.word += text[i + 1];
  else {
    add(at, c);
    return i;
  }
  return c === '\\' && at.quote === '"' ? i + 1 : i;
}

/** Reads the character at `i` outside quotes: the last index it took. */
function bare(at: Reading, text: string, i: number): number {
  const c = must(text[i]);
  if (c === "'" || c === '"') {
    at.quote = c;
    at.live = true;
    return i;
  }
  // A line continuation is no character at all.
  if (c === '\\' && text[i + 1] === '\n') return i + 1;
  if (c === '\\' && i + 1 < text.length) {
    at.word += text[i + 1];
    at.live = true;
    return i + 1;
  }
  add(at, c);
  at.live = true;
  return i;
}

/**
 * The words of a command line, with its quotes taken off. A word that the
 * shell would expand (`$`, a backtick) is marked, since its value is unknown.
 *
 * @param text
 */
export function words(text: string): { text: string; dynamic: boolean }[] {
  const out: { text: string; dynamic: boolean }[] = [];
  const at: Reading = { word: '', live: false, dynamic: false, quote: null };
  const end = () => {
    if (at.live) out.push({ text: at.word, dynamic: at.dynamic });
    Object.assign(at, { word: '', live: false, dynamic: false });
  };
  for (let i = 0; i < text.length; i++) {
    if (at.quote !== null) i = quoted(at, text, i);
    else if (/\s/.test(must(text[i]))) end();
    else i = bare(at, text, i);
  }
  end();
  return out;
}

/** What a command line holds. */
export type Line = {
  /** its simple commands, without their heredocs */
  commands: string[];
  /** the text of its first heredoc */
  heredoc: string | null;
  /** the text of each file it writes from heredocs (`cat > body.md <<'EOF'`, then any `>>`), by its path */
  files: Map<string, string>;
  /** other commands that may write files, with heredocs; for `READS` ones, only redirect targets */
  others: string;
};

/** Marks a `cat` whose file's text is known. No command holds this character. */
const KNOWN = '\0';

/** Commands that change no file they name, but one they redirect to. */
const READS = /^(?:gh|git add|cat|wc|grep|head|tail|ls|diff|test|echo) /;

/** The files a command redirects its output to. A `>` inside quotes is no redirect. */
const redirects = (command: string) =>
  [...command.matchAll(/(>[ \t]*)?(?:"((?:\\.|[^"\\])*)"|'([^']*)')|>[ \t]*([^\s"'<>&|]+)/g)]
    .map(([, to, double, single, bare]) => bare ?? (to === undefined ? '' : (double ?? single)))
    .join('\n');

/**
 * `command` with each heredoc swapped for what `swap` returns. It gets the rest of the opening
 * line, the text and where it starts.
 */
function withoutHeredocs(command: string, swap: (after: string, text: string, at: number) => string): string {
  const open = /<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)/g;
  let out = '';
  let from = 0;
  for (let mark = open.exec(command); mark; mark = open.exec(command)) {
    // The delimiter is a word, so it goes into the pattern as it is.
    const close = new RegExp(`\\n[ \\t]*${must(mark[2])}[ \\t]*(?=\\n|$)`, 'g');
    // The body starts on the next line.
    const body = open.lastIndex + 1;
    close.lastIndex = body;
    const ends = command.charAt(open.lastIndex) === '\n' ? close.exec(command) : null;
    if (!ends) {
      open.lastIndex = mark.index + 1;
      continue;
    }
    out += command.slice(from, mark.index) + swap(must(mark[3]), command.slice(body, ends.index), mark.index);
    from = close.lastIndex;
    open.lastIndex = from;
  }
  return out + command.slice(from);
}

/**
 * One heredoc of `command`: a file it writes is kept in `files`, any other text in `others`.
 * Returns what stands in its place on the opening line.
 */
function takeHeredoc(
  { command, files, others }: { command: string; files: Map<string, string>; others: string[] },
  { after, text, at }: { after: string; text: string; at: number },
): string {
  const before =
    command
      .slice(0, at)
      .split(/[\n;&|]/)
      .at(-1) ?? '';
  const [same] = /^[^;&|]*/.exec(after) as RegExpExecArray;
  const whole = `${before} ${same}`;
  const to = /(?<![\d>])(>>?)[ \t]*(['"]?)([^\s'"<>]+)\2/.exec(whole);
  if (to && whole.replace(to[0], '').trim() === 'cat') {
    const file = path.normalize(must(to[3]));
    // What `>>` adds is known only when the command wrote the start of the file too.
    const start = to[1] === '>>' ? files.get(file) : '';
    if (start !== undefined) {
      files.set(file, `${start}${text}\n`);
      return KNOWN + after;
    }
  }
  others.push(text);
  return after;
}

/** The simple commands: outside quotes, `&&`, `||`, `;`, `|` and a newline end one. */
function simpleCommands(rest: string): string[] {
  const commands: string[] = [];
  let quote: string | null = null;
  let current = '';
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i];
    // A backslash keeps the next character, except inside single quotes.
    if (c === '\\' && quote !== "'") current += c + (rest[++i] ?? '');
    else if (quote === null && endsCommand(rest, i)) {
      // The second `&` of `&&`; the second `|` of `||` ends an empty command, which is dropped below.
      if (c === '&') i++;
      commands.push(current);
      current = '';
    } else {
      quote = quoteAfter(quote, c);
      current += c;
    }
  }
  commands.push(current);
  return commands.map((c) => c.trim()).filter((c) => c !== '');
}

const endsCommand = (rest: string, i: number) =>
  rest[i] === ';' || rest[i] === '\n' || rest[i] === '|' || (rest[i] === '&' && rest[i + 1] === '&');

/** The quote open after `c`, with `quote` open before it. */
function quoteAfter(quote: string | null, c: string | undefined): string | null {
  if (quote !== null) return c === quote ? null : quote;
  return c === "'" || c === '"' ? c : null;
}

/** Splits a command line into what it holds. */
export function split(command: string): Line {
  let heredoc: string | null = null;
  const files = new Map<string, string>();
  const others: string[] = [];
  const rest = withoutHeredocs(command, (after, text, at) => {
    heredoc ??= text;
    return takeHeredoc({ command, files, others }, { after, text, at });
  });
  const all = simpleCommands(rest);
  others.push(...all.filter((c) => !c.includes(KNOWN)).map((c) => (READS.test(c) ? redirects(c) : c)));
  return {
    commands: all.map((c) => c.replace(KNOWN, '')),
    heredoc,
    files,
    others: others.join('\n'),
  };
}

/** Reads a file as it is when the command sends it. Null when another part of the command names it, as it may change it. */
export const readAfter =
  ({ files, others }: Line, read: Read): Read =>
  (file) =>
    others.includes(path.basename(file)) ? null : (files.get(path.normalize(file)) ?? read(file));

/** What a `gh api` call does to a PR. */
export type Call = {
  kind: 'create' | 'edit';
  repo: string;
  /** the PR's number, for an edit */
  number: number | null;
  /** the `head` of a create */
  head: string | null;
  /** the description, or null when it can't be read */
  body: string | null;
};

/** A parsed `gh api` command. */
export type GhApi = {
  verb: string;
  route: string;
  fields: Map<string, { value: string; dynamic: boolean; raw: boolean }>;
  input: { text: string; dynamic: boolean } | null;
};

type Arg = { text: string; dynamic: boolean };

/** What a `gh api` command's words have said so far. */
type Said = { method: string | null; route: string | null; input: Arg | null; fields: GhApi['fields'] };

/** Reads a method option: the words after it that it took, or null when `t` is none. */
function methodOption(said: Said, t: string, value: Arg | undefined): number | null {
  if (/^(-X|--method)$/.test(t) && value) {
    said.method = value.text.toUpperCase();
    return 1;
  }
  const joined = /^-X./.test(t) ? t.slice(2) : /^--method=./.test(t) ? t.slice(9) : null;
  if (joined === null) return null;
  said.method = joined.toUpperCase();
  return 0;
}

function field(said: Said, t: string, value: Arg) {
  const eq = value.text.indexOf('=');
  if (eq <= 0) return;
  said.fields.set(value.text.slice(0, eq), {
    value: value.text.slice(eq + 1),
    dynamic: value.dynamic,
    raw: t === '-f' || t === '--raw-field',
  });
}

/** Reads the word `t`, followed by `value`: how many words after it it took. */
function ghOption(said: Said, t: string, value: Arg | undefined): number {
  const method = methodOption(said, t, value);
  if (method !== null) return method;
  if (/^(-f|--raw-field|-F|--field)$/.test(t) && value) {
    field(said, t, value);
    return 1;
  }
  if (t === '--input' && value) {
    said.input = value;
    return 1;
  }
  if (/^(-H|--header|--jq|-q|--template|-t|--cache|--hostname)$/.test(t)) return 1;
  if (!t.startsWith('-') && said.route === null) said.route = t;
  return 0;
}

/**
 * A `gh api` command's method, route (no leading slash or query) and fields.
 *
 * @param command one simple command
 */
export function parseGh(command: string): GhApi | null {
  const w = words(command);
  if (w[0]?.text !== 'gh' || w[1]?.text !== 'api') return null;
  const said: Said = { method: null, route: null, input: null, fields: new Map() };
  for (let i = 2; i < w.length; i++) i += ghOption(said, must(w[i]).text, w[i + 1]);
  const { method, input, fields } = said;
  if (said.route === null) return null;
  const route = said.route.replace(/^\/+/, '').replace(/\?.*/, '');
  const verb = method ?? (fields.size > 0 || input !== null ? 'POST' : 'GET');
  return { verb, route, fields, input };
}

/** The body a `body` field gives, when its value is known. */
function fromField(value: NonNullable<ReturnType<GhApi['fields']['get']>>, heredoc: string | null, read: Read) {
  const cat = /^\$\(cat\s+([^\s$`;&|()<>]+)\)$/.exec(value.value);
  // `body="$(cat file)"`, the usual way to send a file through -f.
  if (cat) return read(must(cat[1]));
  if (value.dynamic) return undefined;
  const file = !value.raw && value.value.startsWith('@') ? value.value.slice(1) : null;
  if (file === null) return value.value;
  return file === '-' ? heredoc : read(file);
}

/** The body an `--input` file gives, or null when it has none. */
function fromInput(input: Arg, heredoc: string | null, read: Read): string | null {
  const text = input.text === '-' ? heredoc : read(input.text);
  try {
    // `null` parses to null, which has no `body` to read: the throw is the same as for bad JSON.
    const parsed = JSON.parse(text as string) as { body?: unknown };
    return typeof parsed.body === 'string' ? parsed.body : null;
  } catch {
    // not JSON, or no text: no body to read
    return null;
  }
}

/**
 * A `gh api` command's body (literal, `@file`, `$(cat file)`, `--input`, heredoc). Null if variable
 * or unreadable.
 *
 * @param call
 * @param heredoc the text a heredoc gave the command
 * @param read
 */
export function bodyOf(call: GhApi, heredoc: string | null, read: Read): string | null {
  const { fields, input } = call;
  const field = fields.get('body');
  const given = field ? fromField(field, heredoc, read) : undefined;
  if (given !== undefined) return given;
  return input !== null && !input.dynamic ? fromInput(input, heredoc, read) : null;
}

/**
 * The PR a `gh api` command creates or edits, if it does.
 *
 * @param command one simple command
 * @param heredoc the text a heredoc gave it
 * @param read
 */
export function apiCall(command: string, heredoc: string | null, read: Read): Call | null {
  const parsed = parseGh(command);
  if (parsed === null) return null;
  const { verb, route, fields } = parsed;
  const m = /^repos\/([^/]+\/[^/]+)\/(pulls|issues)(?:\/(\d+))?$/.exec(route);
  if (!m) return null;
  const [, repo, collection, n] = m;
  const kind =
    verb === 'POST' && collection === 'pulls' && n === undefined
      ? 'create'
      : verb === 'PATCH' && n !== undefined
        ? 'edit'
        : null;
  if (kind === null) return null;
  const number = n === undefined ? null : Number(n);
  const head = fields.get('head');
  const body = bodyOf(parsed, heredoc, read);
  return { kind, repo: must(repo), number, head: head && !head.dynamic ? head.value : null, body };
}

/** The PR a `gh api …/ccr/ready_for_review` command marks ready, if it does. */
export function readyCall(command: string): { repo: string; number: number } | null {
  const w = words(command);
  if (w[0]?.text !== 'gh' || w[1]?.text !== 'api') return null;
  for (const word of w) {
    const m = /^\/?repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/ccr\/ready_for_review\/?(?:\?.*)?$/.exec(word.text);
    if (m) return { repo: must(m[1]), number: Number(m[2]) };
  }
  return null;
}
