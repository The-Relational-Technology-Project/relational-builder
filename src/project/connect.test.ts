import { describe, expect, it } from 'vitest';
import { applyConnectToManifest, connectManifestLines, normalizeConnect, reachKind } from './connect';
import { generateManifest } from './export';

describe('connect', () => {
  it('takes an email or a link as the reach, and nothing else', () => {
    expect(reachKind('ana@example.org')).toBe('email');
    expect(reachKind('mailto:ana@example.org')).toBe('email');
    expect(reachKind('https://example.org/hello')).toBe('url');
    expect(reachKind('call me')).toBeNull();
    expect(normalizeConnect({ reach: 'call me', name: 'Ana' })).toBeNull();
  });

  it('writes nothing without an opt-in', () => {
    expect(connectManifestLines(undefined)).toEqual([]);
    expect(generateManifest('App', { source: null })).not.toContain('connect:');
  });

  it('puts the block in the generated manifest', () => {
    const yml = generateManifest('App', {
      source: null,
      connect: { reach: ' mailto:ana@example.org ', name: 'Ana "A"', about: 'tool  libraries', openTo: ['questions', 'questions', 'visits'] },
    });
    expect(yml).toContain('connect:\n  reach: "ana@example.org"\n  name: "Ana \\"A\\""\n  about: "tool libraries"\n  open_to: ["questions", "visits"]\n');
  });

  it('adds, replaces, and removes the block in a manifest the repo already had', () => {
    const own = 'version: 2\n\nproject:\n  name: "Mine"\n\ntags:\n  - community-tool\n';
    const added = applyConnectToManifest(own, { reach: 'a@b.org' });
    expect(added).toContain('tags:\n  - community-tool\n\nconnect:\n  reach: "a@b.org"\n');

    const middle = 'version: 3\n\nconnect:\n  reach: "old@b.org"\n  name: "Old"\n\ntags:\n  - x\n';
    const replaced = applyConnectToManifest(middle, { reach: 'https://new.example/hi' });
    expect(replaced).not.toContain('old@b.org');
    expect(replaced).toContain('tags:\n  - x\n\nconnect:\n  reach: "https://new.example/hi"\n');
    expect(replaced.match(/^connect:/gm)).toHaveLength(1);

    const removed = applyConnectToManifest(middle, undefined);
    expect(removed).toBe('version: 3\n\ntags:\n  - x\n');
  });
});
