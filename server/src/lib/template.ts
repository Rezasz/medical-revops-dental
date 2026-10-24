/**
 * Fills {placeholder} tokens. Unknown or missing values become an empty string so a
 * customer never sees a raw "{token}"; doubled spaces left behind are collapsed.
 */
export function fillTemplate(template: string, values: Record<string, string | null | undefined>): string {
  const filled = template.replace(/\{([a-z_]+)\}/g, (_m, key: string) => values[key] ?? '');
  return filled
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.!?])/g, '$1').trimEnd())
    .join('\n')
    .trim();
}

/** Placeholder names present in a template, for the playbook editor's hints. */
export function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]!))];
}
