import { beforeEach, describe, expect, it } from 'vitest';
import {
  splitProjectSnapshot,
  markFilesRequested,
  resetSnapshotFold,
  formatChangedFilesForPrompt,
  type SnapshotFile,
} from './snapshot-split';

const file = (path: string, chars: number, fill = 'a'): SnapshotFile => ({
  path,
  content: fill.repeat(chars),
  updatedAt: 1,
});

/** A project far bigger than the snapshot budget: 40 files of 15k chars */
const bigProject = () => Array.from({ length: 40 }, (_, i) => file(`/src/f${i}.tsx`, 15000));

const edit = (files: SnapshotFile[], i: number, fill: string) =>
  files.map((f, n) => (n === i ? { ...f, content: fill.repeat(f.content.length) } : f));

describe('splitProjectSnapshot', () => {
  beforeEach(() => resetSnapshotFold());

  it('keeps the base byte-stable while a small edit rides the tail', () => {
    const files = bigProject();
    const first = splitProjectSnapshot(files);
    const second = splitProjectSnapshot(edit(files, 0, 'b'));
    expect(second.baseText).toBe(first.baseText);
    expect(second.changedFiles.map(f => f.path)).toEqual(['/src/f0.tsx']);
  });

  it('bounds the tail by the base as sent, not by the whole project', () => {
    let files = bigProject();
    const first = splitProjectSnapshot(files);
    let tailChars = 0;
    for (let i = 0; i < 12; i++) {
      files = edit(files, i, 'b');
      const { changedFiles } = splitProjectSnapshot(files);
      tailChars = Math.max(tailChars, changedFiles.reduce((n, f) => n + f.content.length, 0));
    }
    // 12 edited files is 180k chars; the tail never carries more than 35% of the base
    expect(tailChars).toBeLessThanOrEqual(0.35 * first.baseText.length);
    expect(tailChars).toBeLessThan(50000);
  });

  it('moves a long requested file into the base whole, then stops re-sending it', () => {
    const long = file('/src/long.tsx', 100000, 'z');
    const files = [...bigProject(), long];
    splitProjectSnapshot(files);
    markFilesRequested([long.path]);

    const next = splitProjectSnapshot(files);
    expect(next.changedFiles).toEqual([]);
    expect(next.baseText).toContain('z'.repeat(100000));

    const after = splitProjectSnapshot(files);
    expect(after.baseText).toBe(next.baseText);
    expect(after.changedFiles).toEqual([]);
  });

  it('sends a short requested file in the tail, untruncated, without a re-fold', () => {
    const files = [...bigProject(), file('/src/mid.tsx', 30000, 'm')];
    const first = splitProjectSnapshot(files);
    markFilesRequested(['/src/mid.tsx']);
    const next = splitProjectSnapshot(files);
    expect(next.baseText).toBe(first.baseText);
    expect(formatChangedFilesForPrompt(next.changedFiles)).toContain('m'.repeat(30000));
  });
});
