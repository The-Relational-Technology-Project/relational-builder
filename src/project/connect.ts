/**
 * Being reachable by other builders.
 *
 * A `connect:` block in .reltech.yml is the one thing that lists a person
 * as someone to write to. The watcher carries it to the network's project
 * directory, and the Relational Tech MCP server's `find-builders` hands it
 * to a builder who asks who else is making something like this. Nothing is
 * relayed: people write directly, to an address the builder chose to make
 * public.
 *
 * So it is never set by default, never filled in from the account, and a
 * remix never inherits it (remix_project drops it). It lives on the
 * project's lineage like the place does, and reaches the repo through
 * generateManifest. The rules here mirror the watcher's parse_connect, so
 * a block the dialog accepts is a block the watcher lists.
 */

export interface ProjectConnect {
  /** An email address or an http(s) link. Public once the repo is. */
  reach: string;
  /** A first name or a group's name */
  name?: string;
  /** What they are glad to hear about, in a sentence */
  about?: string;
  /** Kinds of contact they welcome (CONNECT_OPEN_TO, or their own words) */
  openTo?: string[];
}

export const CONNECT_OPEN_TO = ['questions', 'remixes', 'visits', 'building together'] as const;

export const CONNECT_LIMITS = { reach: 200, name: 80, about: 400, openTo: 8, tag: 40 } as const;

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const URL = /^https?:\/\/[^\s<>"']+$/i;

const oneLine = (s: string | undefined, limit: number) => (s ?? '').split(/\s+/).filter(Boolean).join(' ').slice(0, limit);

export function reachKind(reach: string): 'email' | 'url' | null {
  const r = reach.trim().replace(/^mailto:/i, '');
  if (EMAIL.test(r)) return 'email';
  if (URL.test(r)) return 'url';
  return null;
}

/** Tidy what a person typed into a block the watcher will accept, or null if the reach is unusable */
export function normalizeConnect(input: ProjectConnect): ProjectConnect | null {
  const reach = oneLine(input.reach, CONNECT_LIMITS.reach).replace(/^mailto:/i, '');
  if (!reachKind(reach)) return null;
  const name = oneLine(input.name, CONNECT_LIMITS.name);
  const about = oneLine(input.about, CONNECT_LIMITS.about);
  const openTo = [...new Set((input.openTo ?? []).map(t => oneLine(t, CONNECT_LIMITS.tag)).filter(Boolean))]
    .slice(0, CONNECT_LIMITS.openTo);
  return {
    reach,
    ...(name ? { name } : {}),
    ...(about ? { about } : {}),
    ...(openTo.length > 0 ? { openTo } : {}),
  };
}

const yamlEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** The `connect:` block for .reltech.yml. Empty when the builder has not opted in. */
export function connectManifestLines(connect: ProjectConnect | undefined): string[] {
  const c = connect ? normalizeConnect(connect) : null;
  if (!c) return [];
  const lines = ['connect:', `  reach: "${yamlEscape(c.reach)}"`];
  if (c.name) lines.push(`  name: "${yamlEscape(c.name)}"`);
  if (c.about) lines.push(`  about: "${yamlEscape(c.about)}"`);
  if (c.openTo) lines.push(`  open_to: [${c.openTo.map(t => `"${yamlEscape(t)}"`).join(', ')}]`);
  lines.push('');
  return lines;
}

/**
 * A repo that came with its own .reltech.yml keeps that file (the Builder
 * never regenerates over it), so the block has to be written into it:
 * replace the top-level `connect:` block, add one, or take it out.
 */
export function applyConnectToManifest(yaml: string, connect: ProjectConnect | undefined): string {
  const lines = yaml.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex(l => /^connect:\s*(#.*)?$/.test(l));
  let kept = lines;
  if (start !== -1) {
    let end = start + 1;
    // The block runs while lines are indented or blank; a blank line
    // followed by a top-level key ends it
    while (end < lines.length && (/^\s+\S/.test(lines[end]) || (lines[end].trim() === '' && /^\s+\S/.test(lines[end + 1] ?? '')))) end++;
    while (end < lines.length && lines[end].trim() === '') end++;
    kept = [...lines.slice(0, start), ...lines.slice(end)];
  }
  const block = connectManifestLines(connect);
  if (block.length === 0) return kept.join('\n').replace(/\n{3,}$/, '\n\n').replace(/\n*$/, '\n');
  const body = kept.join('\n').replace(/\n*$/, '\n');
  return `${body}\n${block.join('\n')}`;
}

/** One line for the project menu: "Ana · ana@example.org" */
export function connectSummary(connect: ProjectConnect): string {
  return connect.name ? `${connect.name} · ${connect.reach}` : connect.reach;
}
