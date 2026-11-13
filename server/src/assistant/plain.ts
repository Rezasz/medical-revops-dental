/**
 * The model's reply in plain text (FD-137, consultant consult 10): no channel this app sends on renders Markdown, so a
 * list's `*` mark is shown as written, and a `**` pair can split a phrase so the outbound checks miss it. Two rules and
 * nothing else; no word, order or line break changes, and a text with neither mark comes back as it was.
 */
export function plainReply(text: string): string {
  return text
    .split('\n')
    .map((line) => dropBold(line.replace(/^[ \t]*\*[ \t]+/, '- ')))
    .join('\n');
}

/** Each `**`-text-`**` pair on one line, with no space just inside either mark, becomes the text; paired from the left, shortest first. */
function dropBold(line: string): string {
  if (!line.includes('**')) return line;
  let out = '';
  let from = 0;
  for (;;) {
    const open = line.indexOf('**', from);
    if (open === -1) break;
    const next = line[open + 2];
    const close = next === undefined || /\s/.test(next) ? -1 : closingMark(line, open + 3);
    if (close === -1) {
      // Not an opening mark, or nothing closes it: it stays as written, and the search goes on after it.
      out += line.slice(from, open + 2);
      from = open + 2;
      continue;
    }
    out += line.slice(from, open) + line.slice(open + 2, close);
    from = close + 2;
  }
  return out + line.slice(from);
}

/** The first `**` at or after `start` that has a non-space just before it, or -1. */
function closingMark(line: string, start: number): number {
  for (let j = line.indexOf('**', start); j !== -1; j = line.indexOf('**', j + 1)) {
    if (!/\s/.test(line[j - 1] as string)) return j;
  }
  return -1;
}
