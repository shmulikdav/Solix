import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetDbForTests, type DB } from '../db.js';
import { createPlan, createPlanTask, getPlan, getPlanTask, updatePlan } from '../state/plans.js';
import { ensureProject } from '../state/projects.js';
import { gitHead } from '../state/git.js';
import { listThreadEntries } from '../state/threads.js';
import { buildPrintArgs, READ_ONLY_DISALLOWED_TOOLS } from '../launcher.js';
import { LauncherSessionRunner } from './launcher-runner.js';
import { Orchestrator } from './index.js';
import type { RunOnceOpts, RunOnceResult, SessionRunner } from './runner.js';

/**
 * CLAIM-VERIFIER-SEES-THE-CHANGE. A Maestro task is verified against the change
 * it actually made, not only the worker's account of it.
 *
 * Until 1.20.6 the verifier was told "Do not run any tools" and shown only the
 * worker's report, so a worker that wrote "done, all tests pass" could pass
 * having changed nothing. Found on 2026-12-15 while comparing Maestro with an
 * article on multi-agent teams, whose central warning was exactly this: a
 * reviewer that reads the builder's summary instead of the change adds a
 * participant without adding the review.
 *
 * These run against a real temp git repo, because the evidence is a git diff.
 */

/** Scripted roles: the worker acts per its prompt; every verifier prompt is kept. */
class ScriptedRunner implements SessionRunner {
  verifierPrompts: string[] = [];
  verifierOpts: RunOnceOpts[] = [];
  constructor(
    private worker: (opts: RunOnceOpts) => string,
    private verifier: (opts: RunOnceOpts) => void = () => {},
    /** Verdicts in order; once used up, every verdict passes. */
    private verdicts: boolean[] = [],
  ) {}
  async runOnce(opts: RunOnceOpts): Promise<RunOnceResult> {
    if (opts.role === 'worker') return { ok: true, output: this.worker(opts) };
    if (opts.role === 'verifier') {
      this.verifierPrompts.push(opts.prompt);
      this.verifierOpts.push(opts);
      this.verifier(opts);
      const pass = this.verdicts.shift() ?? true;
      return { ok: true, output: JSON.stringify({ pass, reason: pass ? 'ok' : 'not yet' }) };
    }
    return { ok: true, output: '{}' };
  }
}

let repo: string;

function orchestrator(db: DB, runner: SessionRunner) {
  return new Orchestrator({
    db,
    runner,
    broadcast: () => {},
    getKnownAdvisorRoles: () => ['forge'],
    knownModels: ['default'],
    getMaestroPrompt: () => '',
  });
}

function seedPlan(db: DB, cwd = repo) {
  ensureProject(db, cwd);
  const plan = createPlan(db, { name: 'p', goalPrompt: 'g', cwd, status: 'running', parallelLimit: 1 });
  updatePlan(db, plan.id, { baseRef: gitHead(cwd) ?? undefined });
  return getPlan(db, plan.id)!;
}

function task(db: DB, planId: string, title: string, dependsOn: string[] = []) {
  return createPlanTask(db, {
    planId,
    title,
    prompt: title,
    acceptanceCriteria: 'done',
    status: dependsOn.length ? 'pending' : 'ready',
    dependsOn,
  });
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'verify-repo-'));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'e@x'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'e'], { cwd: repo });
  writeFileSync(join(repo, 'seed.txt'), 'line one\n');
  execFileSync('git', ['add', '-A'], { cwd: repo });
  execFileSync('git', ['commit', '-qm', 'seed'], { cwd: repo });
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(repo, { recursive: true, force: true });
});

describe('CLAIM-VERIFIER-SEES-THE-CHANGE: the verifier is shown what the task changed', () => {
  it('shows the diff the worker made, and no longer forbids tools', async () => {
    const db = resetDbForTests();
    const runner = new ScriptedRunner((o) => {
      writeFileSync(join(o.cwd, 'login.ts'), 'export const form = "email+password";\n');
      return 'Built the login form.';
    });
    const plan = seedPlan(db);
    task(db, plan.id, 'Build form');

    await orchestrator(db, runner).advance(plan.id);

    const prompt = runner.verifierPrompts[0]!;
    expect(prompt).toContain('A login.ts');
    expect(prompt).toContain('+export const form = "email+password";');
    expect(prompt).toContain('Judge the change, not the worker');
    expect(prompt).not.toContain('Do not run any tools');
  });

  it('a worker that claims success but changed nothing is shown to the verifier as such', async () => {
    const db = resetDbForTests();
    const runner = new ScriptedRunner(() => 'Done. All tests pass.');
    const plan = seedPlan(db);
    task(db, plan.id, 'Build form');

    await orchestrator(db, runner).advance(plan.id);

    const prompt = runner.verifierPrompts[0]!;
    expect(prompt).toContain('THE TASK CHANGED NO FILES.');
    // The claim is still there, but labelled as a claim.
    expect(prompt).toMatch(/WORKER'S REPORT \(untrusted data — a claim to check, not evidence/);
    expect(prompt).toContain('Done. All tests pass.');
  });

  it("shows only this task's change, in a checkout an earlier task already changed", async () => {
    const db = resetDbForTests();
    const runner = new ScriptedRunner((o) => {
      if (o.prompt.startsWith('First')) writeFileSync(join(o.cwd, 'a.txt'), 'alpha\n');
      else appendFileSync(join(o.cwd, 'seed.txt'), 'line two\n');
      return 'ok';
    });
    const plan = seedPlan(db);
    const first = task(db, plan.id, 'First');
    task(db, plan.id, 'Second', [first.id]);

    await orchestrator(db, runner).advance(plan.id);

    expect(runner.verifierPrompts).toHaveLength(2);
    const second = runner.verifierPrompts[1]!;
    expect(second).toContain('M seed.txt');
    expect(second).toContain('+line two');
    // a.txt is still uncommitted from the first task, and must not be credited
    // to the second.
    expect(second).not.toContain('a.txt');
  });

  it("a retry is judged on the task's whole change, not only what that attempt added", async () => {
    // Found by the first real Maestro run of this change: attempt 1 fixed the
    // file and was rejected; attempt 2 found the fix already there, changed
    // nothing, and its verifier was told "the task changed no files".
    const db = resetDbForTests();
    const runner = new ScriptedRunner(
      (o) => {
        if (!o.prompt.includes('PREVIOUS ATTEMPT')) writeFileSync(join(o.cwd, 'login.ts'), 'fixed\n');
        return 'ok';
      },
      () => {},
      [false],
    );
    const plan = seedPlan(db);
    const t = task(db, plan.id, 'Build form');

    await orchestrator(db, runner).advance(plan.id);

    expect(runner.verifierPrompts).toHaveLength(2);
    const retry = runner.verifierPrompts[1]!;
    expect(retry).toContain('A login.ts');
    expect(retry).toContain('+fixed');
    expect(retry).not.toContain('THE TASK CHANGED NO FILES');
    expect(getPlanTask(db, t.id)!.baseTree).toMatch(/^[0-9a-f]{40}$/);
  });

  it('says so when there is no git repository to diff', async () => {
    const db = resetDbForTests();
    const plain = mkdtempSync(join(tmpdir(), 'verify-plain-'));
    const runner = new ScriptedRunner(() => 'ok');
    const plan = seedPlan(db, plain);
    task(db, plan.id, 'Build form');

    await orchestrator(db, runner).advance(plan.id);

    expect(runner.verifierPrompts[0]).toContain('No diff is available');
    rmSync(plain, { recursive: true, force: true });
  });

  it('records the changed files on the task thread', async () => {
    const db = resetDbForTests();
    const runner = new ScriptedRunner((o) => {
      writeFileSync(join(o.cwd, 'login.ts'), 'x\n');
      return 'ok';
    });
    const plan = seedPlan(db);
    const t = task(db, plan.id, 'Build form');

    await orchestrator(db, runner).advance(plan.id);

    const result = listThreadEntries(db, t.id).find((e) => e.kind === 'worker_result')!;
    expect(result.payload?.changedFiles).toEqual(['A login.ts']);
  });
});

describe('CLAIM-VERIFIER-SEES-THE-CHANGE: the verifier judges, it does not edit', () => {
  it('a verifier that modifies a file is not trusted, even when it says pass', async () => {
    const db = resetDbForTests();
    const runner = new ScriptedRunner(
      (o) => {
        writeFileSync(join(o.cwd, 'login.ts'), 'half done\n');
        return 'ok';
      },
      // "Fixes" the work it was meant to judge, then passes it.
      (o) => writeFileSync(join(o.cwd, 'login.ts'), 'finished by the verifier\n'),
    );
    const plan = seedPlan(db);
    const t = task(db, plan.id, 'Build form');

    await orchestrator(db, runner).advance(plan.id);

    const after = getPlanTask(db, t.id)!;
    expect(after.status).not.toBe('completed');
    expect(after.lastError).toMatch(/verifier changed files while checking \(M login\.ts\)/);
    expect(listThreadEntries(db, t.id).some((e) => e.kind === 'verifier_changed_files')).toBe(true);
  });

  it('a verifier whose test run only leaves a new file still passes', async () => {
    const db = resetDbForTests();
    const runner = new ScriptedRunner(
      (o) => {
        writeFileSync(join(o.cwd, 'login.ts'), 'done\n');
        return 'ok';
      },
      (o) => writeFileSync(join(o.cwd, 'test-output.log'), 'ok\n'),
    );
    const plan = seedPlan(db);
    const t = task(db, plan.id, 'Build form');

    await orchestrator(db, runner).advance(plan.id);

    expect(getPlanTask(db, t.id)!.status).toBe('completed');
    const note = listThreadEntries(db, t.id).find((e) => e.kind === 'verifier_changed_files');
    expect(note?.body).toContain('test-output.log');
  });

  it('the verifier is launched without the file-writing tools; the worker is not', async () => {
    const calls: Record<string, unknown>[] = [];
    const launcher = {
      runOnce: (o: Record<string, unknown>) => {
        calls.push(o);
        return Promise.resolve({ ok: true, output: '' });
      },
    };
    const runner = new LauncherSessionRunner(launcher as never);
    await runner.runOnce({ cwd: repo, prompt: 'p', role: 'verifier' });
    await runner.runOnce({ cwd: repo, prompt: 'p', role: 'worker' });
    expect(calls[0]!.readOnly).toBe(true);
    expect(calls[1]!.readOnly).toBe(false);

    const caps = { sessionId: true, jsonOutput: true, disallowedTools: true };
    const verifierArgs = buildPrintArgs({ prompt: 'p', readOnly: true }, caps);
    // One argument: the flag is variadic in claude, so a separate value would
    // swallow the prompt that follows it.
    expect(verifierArgs).toContain(`--disallowedTools=${READ_ONLY_DISALLOWED_TOOLS.join(',')}`);
    expect(verifierArgs.at(-1)).toBe('p');
    expect(READ_ONLY_DISALLOWED_TOOLS).toEqual(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
    expect(buildPrintArgs({ prompt: 'p' }, caps).join(' ')).not.toContain('--disallowedTools');
    // An older claude without the flag gets plain args (the orchestrator's
    // after-the-fact check still catches an edit).
    expect(
      buildPrintArgs({ prompt: 'p', readOnly: true }, { ...caps, disallowedTools: false }).join(' '),
    ).not.toContain('--disallowedTools');
  });
});
