import { describe, it, expect } from 'vitest';
import { REPO_NORMS_MANIFEST_EXAMPLE, REPO_NORMS_MD } from './repo-norms';
import { generateManifest } from '@/project/export';
import { mcpConfigContent } from '@/project/mcp-config';

/** The keys a manifest uses, with their nesting: "lineage.studio", "watch.branches" */
function keys(yml: string): Set<string> {
  const out = new Set<string>();
  let parent = '';
  for (const line of yml.split('\n')) {
    const m = /^(\s*)([a-z_]+):/.exec(line);
    if (!m) continue;
    if (m[1] === '') { parent = m[2]; out.add(m[2]); } else out.add(`${parent}.${m[2]}`);
  }
  return out;
}

describe('repo norms stay in step with what the Builder writes', () => {
  it('the manifest example uses only keys generateManifest writes', () => {
    const real = keys(generateManifest('X', {
      source: 'remix', planTitle: 'P', sourceUrl: 'https://example.org', importedAt: '2026-01-01',
      studioSlug: 's', studioLabel: 'S', promptSlug: 'p', promptTitle: 'P',
    }));
    for (const k of keys(REPO_NORMS_MANIFEST_EXAMPLE)) expect(real, k).toContain(k);
  });

  it('names the same MCP server the Builder puts in .mcp.json', () => {
    const server = JSON.parse(mcpConfigContent()).mcpServers['relational-tech'];
    expect(REPO_NORMS_MD).toContain(server.url);
  });
});
