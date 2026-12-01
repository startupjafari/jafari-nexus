/**
 * Snippet variables: `{{name}}` or `{{name:default}}`. Names are letters,
 * digits, `_` and `-`. The same name used twice gets one value.
 */
export interface SnippetVar {
  name: string;
  default: string;
}

const RE = /\{\{\s*([\p{L}\p{N}_-]{1,40})\s*(?::([^}]*))?\}\}/gu;

export function parseVars(command: string): SnippetVar[] {
  const out: SnippetVar[] = [];
  for (const m of command.matchAll(RE)) {
    const name = m[1] ?? '';
    if (!out.some((v) => v.name === name)) out.push({ name, default: m[2] ?? '' });
  }
  return out;
}

export function fillVars(command: string, values: Record<string, string>): string {
  return command.replace(RE, (_, name: string, def?: string) => values[name] ?? def ?? '');
}

/** Case-insensitive search over name, description, command, category and tags. */
export function matchesSnippet(
  s: { name: string; description: string; command: string; category: string; tags: string[] },
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return q
    .split(/\s+/)
    .every((w) =>
      [s.name, s.description, s.command, s.category, ...s.tags.map((t) => `#${t}`)].some((f) =>
        f.toLowerCase().includes(w),
      ),
    );
}
