import { describe, it, expect } from 'vitest';
import JSZip from 'jszip';
import { generateManifest, exportProjectZip } from './export';

describe('generateManifest runtime block', () => {
  it('writes no runtime block when the project has none (today\'s manifest, byte for byte)', () => {
    const before = generateManifest('Block Library', null, null);
    const withNull = generateManifest('Block Library', null, null, null);
    expect(withNull).toBe(before);
    expect(before).not.toContain('runtime:');
  });

  it('writes the runtime between lineage and prompt', () => {
    const yml = generateManifest(
      'Block Library',
      { source: 'prompt', promptTitle: 'A lending library' },
      { title: 'A lending library', body: 'Neighbors lend tools.' },
      { kind: 'local', endpoint: 'http://localhost:11434/v1', model: 'qwen2.5:7b', fallback: 'community' },
    );
    const lineage = yml.indexOf('lineage:');
    const runtime = yml.indexOf('runtime:');
    const prompt = yml.indexOf('\nprompt:');
    expect(lineage).toBeGreaterThan(-1);
    expect(runtime).toBeGreaterThan(lineage);
    expect(prompt).toBeGreaterThan(runtime);
    expect(yml).toContain('runtime:\n  kind: local\n  endpoint: "http://localhost:11434/v1"\n  model: "qwen2.5:7b"\n  fallback: community\n');
  });
});

describe('.mcp.json travels with source, not with a built site', () => {
  const file = (path: string, content = 'x') => ({ path, content, language: 'text', createdAt: 0, updatedAt: 0 });
  const names = async (blob: Blob) => Object.keys((await JSZip.loadAsync(await blob.arrayBuffer())).files).sort();

  it('adds the Relational Tech server to a source zip', async () => {
    const blob = await exportProjectZip([file('/index.html')], 'Block Library', null, [], null, { source: true });
    expect(await names(blob)).toContain('.mcp.json');
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const cfg = JSON.parse(await zip.file('.mcp.json')!.async('string'));
    expect(cfg.mcpServers['relational-tech']).toEqual({ type: 'http', url: 'https://mcp.relationaltechproject.org/mcp' });
    expect(await zip.file('README.md')!.async('string')).toContain('.mcp.json');
  });

  it('leaves a built-site zip alone', async () => {
    const blob = await exportProjectZip([file('/index.html')], 'Block Library', null, [], null);
    expect(await names(blob)).not.toContain('.mcp.json');
  });

  it("keeps the project's own .mcp.json and README", async () => {
    const own = '{"mcpServers":{"mine":{"type":"http","url":"https://example.org/mcp"}}}';
    const blob = await exportProjectZip(
      [file('/index.html'), file('/.mcp.json', own), file('/README.md', '# Mine')], 'Block Library', null, [], null, { source: true },
    );
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    expect(await zip.file('.mcp.json')!.async('string')).toBe(own);
    expect(await zip.file('README.md')!.async('string')).toBe('# Mine');
  });
});
