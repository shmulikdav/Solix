import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PlanReview, PlanReviewFile } from '@solix/shared';

/**
 * Read-only git helpers for the build-studio review surface. All calls are
 * bounded and never mutate the repo (no add/commit), so a review is safe to run
 * at any time on a plan's working directory.
 */

const MAX_DIFF_BYTES = 200_000;

/**
 * How many untracked files to synthesize a diff for.
 *
 * Each one costs a `spawnSync` on the server's main thread, behind a GET —
 * so a tree with hundreds of them stalled the whole local server while
 * someone clicked "Review changes". `--exclude-standard` keeps ignored
 * paths out, which bounds this in practice, but a fresh scaffold or a
 * missing .gitignore does not.
 */
const MAX_UNTRACKED_SCANNED = 100;

function git(cwd: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  return { ok: r.status === 0, out: r.stdout ?? '' };
}

/** Current HEAD sha of `cwd`, or null if it isn't a repo / has no commits. */
export function gitHead(cwd: string): string | null {
  if (!existsSync(cwd)) return null;
  const r = git(cwd, ['rev-parse', 'HEAD']);
  return r.ok ? r.out.trim() || null : null;
}

function isRepo(cwd: string): boolean {
  if (!existsSync(cwd)) return false;
  return git(cwd, ['rev-parse', '--is-inside-work-tree']).out.trim() === 'true';
}

/**
 * Diff a plan's working tree against `baseRef` (the HEAD captured when the plan
 * started). Captures tracked changes AND new untracked files (each rendered as
 * a proper new-file diff via `git diff --no-index`), so a fresh build shows up
 * even though its files are untracked. Falls back to diffing against HEAD when
 * no baseRef is known.
 */
export function buildPlanReview(cwd: string, baseRef?: string): PlanReview {
  if (!isRepo(cwd)) {
    return { ok: true, notARepo: true, files: [], diff: '' };
  }
  const baseUsable = Boolean(baseRef) && gitRefExists(cwd, baseRef!);
  const base = baseUsable ? baseRef! : 'HEAD';

  // Tracked changes since base (numstat → per-file add/delete counts).
  const files: PlanReviewFile[] = [];
  const numstat = git(cwd, ['diff', '--numstat', base]);
  for (const line of numstat.out.split('\n')) {
    const m = line.trim().match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
    if (!m) continue;
    const additions = m[1] === '-' ? 0 : Number(m[1]);
    const deletions = m[2] === '-' ? 0 : Number(m[2]);
    files.push({ path: m[3]!, status: 'modified', additions, deletions });
  }

  let diff = git(cwd, ['diff', base]).out;

  // New untracked files — each as a synthesized new-file diff.
  const untracked = git(cwd, ['ls-files', '--others', '--exclude-standard']);
  const untrackedPaths = untracked.out
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const untrackedOmitted = Math.max(
    0,
    untrackedPaths.length - MAX_UNTRACKED_SCANNED,
  );
  for (const path of untrackedPaths.slice(0, MAX_UNTRACKED_SCANNED)) {
    // --no-index exits non-zero when files differ; we want its stdout anyway.
    const nd = spawnSync('git', ['diff', '--no-index', '--', '/dev/null', path], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
    const text = nd.stdout ?? '';
    if (text) diff += (diff ? '\n' : '') + text;
    // `+++ b/path` is a header, not an added line. Counting it made every
    // untracked file's addition count exactly one too high.
    const additions = text
      .split('\n')
      .filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
    files.push({ path, status: 'added', additions, deletions: 0 });
  }

  // Deleted files show in numstat as modified; refine status from name-status.
  const nameStatus = git(cwd, ['diff', '--name-status', base]);
  const statusByPath = new Map<string, PlanReviewFile['status']>();
  for (const line of nameStatus.out.split('\n')) {
    const m = line.trim().match(/^([AMD])\t(.+)$/);
    if (!m) continue;
    statusByPath.set(
      m[2]!,
      m[1] === 'A' ? 'added' : m[1] === 'D' ? 'deleted' : 'modified',
    );
  }
  for (const f of files) {
    const s = statusByPath.get(f.path);
    if (s) f.status = s;
  }

  let truncated = false;
  if (diff.length > MAX_DIFF_BYTES) {
    diff = diff.slice(0, MAX_DIFF_BYTES);
    truncated = true;
  }

  return {
    ok: true,
    baseRef: base === 'HEAD' ? undefined : base,
    // Only when a base was asked for and could not be used — so the client
    // can tell "never had one" from "its base is gone".
    requestedBaseRef: !baseUsable && baseRef ? baseRef : undefined,
    untrackedOmitted: untrackedOmitted > 0 ? untrackedOmitted : undefined,
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    diff,
    truncated,
  };
}

/**
 * A snapshot of everything in a working tree — tracked changes and new
 * untracked files alike, minus what `.gitignore` excludes — as a git tree id.
 *
 * Written through a throwaway index (`GIT_INDEX_FILE`), so the repository's
 * real index, its refs and every file on disk are left exactly as they were.
 * The only side effect is loose blob/tree objects in `.git/objects`, which git
 * garbage-collects. Null when `cwd` is not a repository, or git fails.
 *
 * Two snapshots around one task give exactly that task's changes, even in a
 * checkout that earlier tasks have already left uncommitted work in — which a
 * diff against HEAD or the plan's base cannot separate.
 */
export function snapshotWorkTree(cwd: string): string | null {
  if (!isRepo(cwd)) return null;
  const dir = mkdtempSync(join(tmpdir(), 'solix-snap-'));
  const tempIndex = join(dir, 'index');
  const env = { ...process.env, GIT_INDEX_FILE: tempIndex };
  try {
    // Start from a copy of the real index, so git reuses its cached file
    // stats and hashes only what changed. An empty index re-hashes every
    // file in the repository on every snapshot.
    const real = git(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    const realIndex = real.out.trim();
    if (real.ok && realIndex && existsSync(realIndex)) copyFileSync(realIndex, tempIndex);
    const add = spawnSync('git', ['add', '-A', '--', '.'], { cwd, env, encoding: 'utf8' });
    if (add.status !== 0) return null;
    const tree = spawnSync('git', ['write-tree'], { cwd, env, encoding: 'utf8' });
    if (tree.status !== 0) return null;
    return (tree.stdout ?? '').trim() || null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export interface SnapshotDiff {
  /** Paths that changed, with git's status letter (A, M, D, R…). */
  files: { status: string; path: string }[];
  /** Unified diff, cut at `maxBytes`. */
  diff: string;
  truncated: boolean;
}

/** The difference between two snapshots from `snapshotWorkTree`. */
export function diffSnapshots(
  cwd: string,
  before: string,
  after: string,
  maxBytes = MAX_DIFF_BYTES,
): SnapshotDiff {
  const files: SnapshotDiff['files'] = [];
  for (const line of git(cwd, ['diff', '--name-status', before, after]).out.split('\n')) {
    const m = /^([A-Z])\d*\t(.+)$/.exec(line.trim());
    if (m) files.push({ status: m[1]!, path: m[2]!.replace(/\t/, ' → ') });
  }
  let diff = git(cwd, ['diff', before, after]).out;
  const truncated = diff.length > maxBytes;
  if (truncated) diff = diff.slice(0, maxBytes);
  return { files, diff, truncated };
}

function gitRefExists(cwd: string, ref: string): boolean {
  return git(cwd, ['cat-file', '-e', `${ref}^{commit}`]).ok;
}
