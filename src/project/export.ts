import JSZip from 'jszip';
import type { FileEntry } from './virtual-fs';
import type { ProjectLineage } from '@/store/project-store';
import { buildEnvJs, type PublicEnvVar } from './env-module';
import { isBinaryFilePath } from './app-icon';
import { effectiveRuntime, runtimeManifestLines, type ProjectRuntime } from '@/human-scale/runtime';
import { placeFileContent, placeManifestLines } from './place';
import { connectManifestLines } from './connect';
import { MCP_CONFIG_PATH, MCP_README_LINES, hasMcpConfig, mcpConfigContent } from './mcp-config';

const yamlEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/**
 * Generate a .reltech.yml manifest (spec version 2).
 * Lineage keeps the chain of credit unbroken when a project starts from a
 * Studio build plan or a commons remix — the network watcher surfaces it.
 */
export function generateManifest(
  projectName: string,
  lineage?: ProjectLineage | null,
  buildPrompt?: { title: string; body: string } | null,
  runtime?: ProjectRuntime | null,
): string {
  const lines = [
    '# .reltech.yml — see github.com/The-Relational-Technology-Project/watcher',
    'version: 2',
    '',
    'project:',
    `  name: "${yamlEscape(projectName)}"`,
    '  description: "Built with Relational Builder"',
    '',
  ];

  if (lineage?.source || lineage?.studioSlug || lineage?.remixOf) {
    lines.push('lineage:');
    if (lineage.remixOf) {
      lines.push(`  remixed_from_project: "${yamlEscape(lineage.remixOf.name)}"`);
    }
    if (lineage.planTitle) {
      lines.push(`  remixed_from: "${yamlEscape(lineage.planTitle)}"`);
    }
    if (lineage.promptTitle) {
      lines.push(`  grown_from_prompt: "${yamlEscape(lineage.promptTitle)}"`);
      if (lineage.promptSlug) {
        lines.push(`  grown_from_prompt_id: "${yamlEscape(lineage.promptSlug)}"`);
      }
    }
    if (lineage.sourceUrl) {
      lines.push(`  remixed_from_url: "${yamlEscape(lineage.sourceUrl)}"`);
    }
    if (lineage.studioSlug) {
      lines.push(`  studio: "${yamlEscape(lineage.studioSlug)}"`);
      if (lineage.studioLabel) {
        lines.push(`  studio_name: "${yamlEscape(lineage.studioLabel)}"`);
      }
    }
    if (lineage.source) {
      const noteBits =
        lineage.source === 'rtp-studio-plan'
          ? 'Started from an RTP Studio build plan'
          : lineage.source === 'prompt'
            ? 'Grown from a shared build prompt'
            : lineage.source === 'repo-import'
              ? 'Imported from its own existing repo'
              : lineage.source === 'dream'
                ? 'Began as a spoken conversation, distilled by Dream Recorder'
                : 'Remixed from a relational tech commons project';
      const dateBit = lineage.importedAt ? ` on ${lineage.importedAt.slice(0, 10)}` : '';
      lines.push(`  note: "${yamlEscape(`${noteBits}${dateBit}, built with Relational Builder.`)}"`);
    } else if (lineage.studioLabel) {
      lines.push(`  note: "${yamlEscape(`Built within ${lineage.studioLabel}, with Relational Builder.`)}"`);
    }
    lines.push('');
  }

  // Where the app's AI runs travels with the code too, so whoever holds the
  // repo can see it and change it (human-scale branch; absent when unset)
  if (runtime) {
    lines.push(...runtimeManifestLines(runtime));
  }

  // The prompt travels with the code: anyone holding this repo can grow a
  // fresh version of the app — new models, their place, their aesthetics
  if (buildPrompt?.body) {
    lines.push(
      'prompt:',
      `  title: "${yamlEscape(buildPrompt.title)}"`,
      '  body: |',
      ...buildPrompt.body.split('\n').map(l => `    ${l}`),
      '',
    );
  }

  // Where the software lives and the area it serves — only when the builder
  // opted into the public map (project/place)
  lines.push(...placeManifestLines(lineage?.place));

  // Other builders may write to this one — only when they said so
  // (project/connect)
  lines.push(...connectManifestLines(lineage?.connect));

  lines.push(
    'tags:',
    '  - community-tool',
    '',
    'watch:',
    '  branches: ["main"]',
    '  signals: ["releases", "prs", "commits"]',
    '  threshold: "minor"',
    '',
    'preferences:',
    '  summarize_commits: true',
    '  public_link: true',
    '',
  );

  return lines.join('\n');
}

/**
 * Package project files into a downloadable zip.
 *
 * `source` marks a zip someone will open and keep building on (the Download
 * target, "download my codebase"), as opposed to a built site on its way to
 * a host. Only source zips carry `.mcp.json` (see mcp-config).
 */
export async function exportProjectZip(
  files: FileEntry[],
  projectName: string,
  lineage?: ProjectLineage | null,
  publicEnvVars?: PublicEnvVar[],
  buildPrompt?: { title: string; body: string } | null,
  options: { source?: boolean } = {},
): Promise<Blob> {
  const zip = new JSZip();

  // Add all project files
  for (const file of files) {
    // Remove leading slash for zip paths
    const zipPath = file.path.startsWith('/') ? file.path.slice(1) : file.path;
    // Binary files (e.g. generated home-screen icons) live in the text-only
    // VFS as base64 — decode them into real bytes in the zip
    if (isBinaryFilePath(zipPath)) {
      zip.file(zipPath, file.content, { base64: true });
    } else {
      zip.file(zipPath, file.content);
    }
  }

  // Public env vars ship as env.js so apps work outside the builder
  // (public = safe for the browser by definition; secrets never go here)
  if (publicEnvVars && publicEnvVars.length > 0 && !files.some(f => f.path.replace(/^\//, '') === 'env.js')) {
    zip.file('env.js', buildEnvJs(publicEnvVars));
  }

  // Add .reltech.yml manifest
  zip.file('.reltech.yml', generateManifest(projectName, lineage, buildPrompt, effectiveRuntime(publicEnvVars ?? [])));

  // The place file, when the builder listed this project on the public map
  if (lineage?.place?.public && !files.some(f => f.path.replace(/^\//, '') === 'place.json')) {
    zip.file('place.json', placeFileContent(lineage.place, projectName));
  }

  // The next tool this code opens in starts from the same ground
  const carriesMcp = Boolean(options.source);
  if (carriesMcp && !hasMcpConfig(files)) {
    zip.file(MCP_CONFIG_PATH.slice(1), mcpConfigContent());
  }

  // Add a basic README, unless the project wrote its own
  if (!files.some(f => f.path.replace(/^\//, '').toLowerCase() === 'readme.md')) zip.file(
    'README.md',
    [
      `# ${projectName}`,
      '',
      'Built with [Relational Builder](https://github.com/The-Relational-Technology-Project/relational-builder).',
      '',
      '## Join the Network',
      '',
      'This project includes a `.reltech.yml` manifest. To share it with the relational tech community:',
      '',
      '1. Push this code to a GitHub repository',
      '2. Add the `relational-tech` topic to your repo',
      '3. Your project will appear on [updates.relationaltechproject.org](https://updates.relationaltechproject.org)',
      '',
      ...(carriesMcp ? [...MCP_README_LINES, ''] : []),
    ].join('\n'),
  );

  return zip.generateAsync({ type: 'blob' });
}

/** Trigger a browser download of a blob */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
