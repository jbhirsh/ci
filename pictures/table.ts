import type { Picture } from './inputs.ts';

// The two blocks pictures/cli.ts writes. In the host PR's description, one `![path](./path)` line a
// picture, which gh's `--attach` rewrites (ci#33's trial T1, BoardGames#309). In the target's, a
// table of `<img>` tags, `columns` wide, since Markdown images take no width.
//
// Captions are plain text, whatever the dispatcher wrote.

/**
 * A caption as an HTML attribute's text: on one line, with nothing that ends the attribute, tag or
 * table cell.
 */
export function escapeCaption(caption: string) {
  return caption
    .replace(/[\r\n]+/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('|', '&#124;');
}

/**
 * A caption as cell text, shown as written: attribute-escaped, inline Markdown backslashed (cells
 * hold no blocks).
 */
export function cellText(caption: string) {
  return escapeCaption(caption.replace(/[\\`*_[\]()!~]/g, '\\$&'));
}

/**
 * The host PR's block: purpose line, then local picture paths for gh to upload.
 */
export function hostBlock(files: readonly Picture[], { target, runId }: { target: string; runId: string }) {
  return [`Pictures for #${target}, from run ${runId}.`, '', ...files.map((f) => `![${f.path}](./${f.path})`)].join(
    '\n',
  );
}

/**
 * One picture's cell.
 */
export function imageCell(url: string, caption: string, width: number) {
  return `<img src="${url}" width="${width}" alt="${escapeCaption(caption)}">`;
}

/**
 * The target's table: `columns` pictures a row, captions above (the first row as header, the rest
 * bold). The last row's empty cells stay blank.
 */
export function pictureTable(
  pictures: readonly { url: string; caption: string }[],
  { columns, width }: { columns: number; width: number },
) {
  const n = Math.min(columns, pictures.length);
  const row = (cells: string[]) =>
    `| ${[...cells, ...Array.from({ length: n - cells.length }, () => '')].join(' | ')} |`;
  const lines: string[] = [];
  for (let i = 0; i < pictures.length; i += n) {
    const chunk = pictures.slice(i, i + n);
    const captions = chunk.map((p) => cellText(p.caption));
    if (i === 0) lines.push(row(captions), row(Array.from({ length: n }, () => '---')));
    else lines.push(row(captions.map((c) => `**${c}**`)));
    lines.push(row(chunk.map((p) => imageCell(p.url, p.caption, width))));
  }
  return lines.join('\n');
}
