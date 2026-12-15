/**
 * `.mcp.json` — the Relational Tech MCP server, carried in the code.
 *
 * A project that leaves the Builder (a downloaded zip, a connected repo)
 * usually gets opened next in someone's own AI tool. This file is what
 * keeps that tool on the same ground: Claude Code, Cursor, and other
 * MCP-aware editors read a project's `.mcp.json` and offer the servers in
 * it, so the commons, the Builder's principles and practices, civic data,
 * and the walls are one approval away instead of a setup step nobody
 * knows to take.
 *
 * It is an ordinary file once written: edit it, add servers, or delete it
 * and it stays deleted. A project that already has one keeps its own.
 */

import type { FileEntry } from './virtual-fs';

export const MCP_CONFIG_PATH = '/.mcp.json';
export const RT_MCP_SERVER_NAME = 'relational-tech';
export const RT_MCP_URL = 'https://mcp.relationaltechproject.org/mcp';

const bare = (path: string) => path.replace(/^\//, '');

export function mcpConfigContent(): string {
  return JSON.stringify(
    { mcpServers: { [RT_MCP_SERVER_NAME]: { type: 'http', url: RT_MCP_URL } } },
    null,
    2,
  ) + '\n';
}

export function hasMcpConfig(files: Pick<FileEntry, 'path'>[]): boolean {
  return files.some(f => bare(f.path) === bare(MCP_CONFIG_PATH));
}

/** Append `.mcp.json` to a file list unless the project brought its own */
export function withMcpConfig(files: FileEntry[]): FileEntry[] {
  if (hasMcpConfig(files)) return files;
  const now = Date.now();
  return [...files, { path: MCP_CONFIG_PATH, content: mcpConfigContent(), language: 'json', createdAt: now, updatedAt: now }];
}

/** The README paragraph that says what the file is for */
export const MCP_README_LINES = [
  '## Building on this with your own AI tool',
  '',
  '`.mcp.json` points Claude Code, Cursor, and other MCP-aware tools at the',
  '[Relational Tech MCP server](https://mcp.relationaltechproject.org): the',
  'commons of neighborhood practice, the principles this was built by, live',
  'civic data, and a wall to share what you make. No key, no signup. Your',
  'tool will ask before it connects; delete the file if you would rather not.',
];

/**
 * A room's own address on the server: the same server, already standing
 * inside one build day (its event code) or studio (its slug). A host hands
 * this out beside the join link, so builders with their own tools arrive in
 * the same room as everyone else (docs/MCP-SERVER.md, "Rooms").
 */
export function roomMcpUrl(key: string): string {
  return RT_MCP_URL.replace(/\/mcp$/, `/s/${encodeURIComponent(key)}/mcp`);
}
