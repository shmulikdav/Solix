import { useEffect, useMemo, useState } from 'react';
import type {
  Plan,
  PlanReview,
  PlanTask,
  PlanTaskStatus,
  TaskThreadEntry,
} from '@solix/shared';
import { taskEditRefusal } from '@solix/shared';
import {
  selectPlansArray,
  selectPlanTasks,
  selectTaskThread,
  useSolixStore,
} from '../store/index.js';
import { ProjectPicker } from './ProjectPicker.js';
import { Button } from '../ui/Button.js';
import { Surface } from '../shell/Surface.js';

interface PlanPanelProps {
  open: boolean;
  onClose: () => void;
}

/**
 * v2 Maestro — the conductor's panel. Type a goal → the orchestrator runs a
 * planner session and returns a task DAG parked at `awaiting_approval`; you
 * review it and approve, and the fleet runs it. Right-docked, same archetype as
 * WorkspacePanel / SharePanel.
 */
const TEMPLATE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'empty', label: 'Empty' },
  { value: 'node', label: 'Node' },
  { value: 'web', label: 'Web (HTML/CSS)' },
  { value: 'python', label: 'Python' },
];

export function PlanPanel({ open, onClose }: PlanPanelProps): JSX.Element | null {
  const plans = useSolixStore(selectPlansArray);
  const projects = useSolixStore((s) => s.projects);
  const createPlanFromGoal = useSolixStore((s) => s.createPlanFromGoal);
  const createProject = useSolixStore((s) => s.createProject);

  const { managed, observed, defaultCwd } = useMemo(() => {
    const all = Object.values(projects).sort(
      (a, b) => b.lastActiveAt - a.lastActiveAt,
    );
    const managed = all.filter((p) => p.managed);
    const observed = all.filter((p) => !p.managed);
    return { managed, observed, defaultCwd: (managed[0] ?? all[0])?.cwd ?? '' };
  }, [projects]);

  const [goal, setGoal] = useState('');
  const [cwd, setCwd] = useState('');
  const [budget, setBudget] = useState(''); // optional plan-wide USD cap
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);

  // Full-auto (no approval gate) — only offered when containment is in place.
  const [autoMode, setAutoMode] = useState(false);
  const [containment, setContainment] = useState<{
    ok: boolean;
    reasons: string[];
  } | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void fetch('/api/system/containment')
      .then((r) => r.json())
      .then((s: { ok: boolean; reasons: string[] }) => {
        if (live) setContainment(s);
      })
      .catch(() => {
        if (live) setContainment({ ok: false, reasons: ['status unavailable'] });
      });
    return () => {
      live = false;
    };
  }, [open]);

  // Inline "New project" creator.
  const [showNew, setShowNew] = useState(false);
  const [newName, setNewName] = useState('');
  const [newTemplate, setNewTemplate] = useState('empty');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  if (!open) return null;

  const effectiveCwd = cwd || defaultCwd;

  const onCreateProject = async (): Promise<void> => {
    const name = newName.trim();
    if (!name || creating) return;
    setCreating(true);
    setCreateError(null);
    const res = await createProject(name, { template: newTemplate });
    setCreating(false);
    if (res.ok && res.project) {
      setCwd(res.project.cwd); // build into the project we just made
      setShowNew(false);
      setNewName('');
    } else {
      setCreateError(res.error ?? 'Could not create the project.');
    }
  };

  const onPlan = async (): Promise<void> => {
    const g = goal.trim();
    if (!g || !effectiveCwd.trim() || busy) return;
    setBusy(true);
    setErrors([]);
    setWarnings([]);
    const canAuto = autoMode && (containment?.ok ?? false);
    const budgetUsd = Number.parseFloat(budget);
    const res = await createPlanFromGoal(g, effectiveCwd.trim(), {
      autoMode: canAuto,
      ...(Number.isFinite(budgetUsd) && budgetUsd > 0 ? { budgetUsd } : {}),
    });
    setBusy(false);
    if (res.ok) {
      setGoal('');
      setWarnings(res.warnings ?? []);
    } else setErrors(res.errors ?? ['Planning failed.']);
  };

  return (
    <Surface>
      <div className="px-5 py-4 border-b border-solix-border flex items-start justify-between shrink-0">
        <div>
          <div className="flex items-center gap-2">
            <div className="text-xs uppercase tracking-widest text-amber-300">
              maestro
            </div>
          </div>
          <div className="text-lg font-semibold mt-0.5">Plan a build</div>
          <div className="text-xs text-slate-400 mt-1 leading-snug">
            Create or pick a project, describe a goal, and Maestro breaks it into
            a task plan you approve — then it dispatches the fleet, verifies each
            step, and drives the build to done.
          </div>
        </div>
        <button
          onClick={onClose}
          className="text-slate-400 hover:text-slate-100"
          aria-label="Close"
        >
          ✕
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {/* Project chooser + inline creator */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-[10px] uppercase tracking-wide text-slate-400">
              Project
            </div>
            <button
              onClick={() => setShowNew((v) => !v)}
              className="text-[11px] text-solix-accent hover:text-solix-accent/80"
            >
              {showNew ? 'Cancel' : '＋ New project'}
            </button>
          </div>

          {showNew && (
            <div className="rounded border border-solix-border bg-black/20 p-2 space-y-2">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Project name"
                className="w-full text-sm bg-black/40 border border-solix-border rounded p-2 text-slate-100 placeholder-slate-600 focus:outline-none focus:border-solix-accent"
              />
              <div className="flex gap-2">
                <select
                  value={newTemplate}
                  onChange={(e) => setNewTemplate(e.target.value)}
                  className="flex-1 text-xs bg-black/40 border border-solix-border rounded p-2 text-slate-200 focus:outline-none focus:border-solix-accent"
                >
                  {TEMPLATE_OPTIONS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => void onCreateProject()}
                  disabled={creating || !newName.trim()}
                  className="px-3 rounded bg-solix-accent/20 border border-solix-accent/60 text-solix-accent text-xs hover:bg-solix-accent/30 disabled:opacity-40"
                >
                  {creating ? 'Creating…' : 'Create'}
                </button>
              </div>
              {createError && (
                <div className="text-[11px] text-solix-danger">{createError}</div>
              )}
            </div>
          )}

          <ProjectPicker
            value={effectiveCwd}
            onChange={setCwd}
            groups={[
              { label: 'Your projects', projects: managed },
              { label: 'Observed', projects: observed },
            ]}
          />
        </div>

        {/* Goal composer */}
        <div className="space-y-2">
          <div className="text-[10px] uppercase tracking-wide text-slate-400">
            Goal
          </div>
          <textarea
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="e.g. Add a login page with email + password and tests"
            rows={3}
            className="w-full text-sm bg-black/40 border border-solix-border rounded p-2 text-slate-100 placeholder-slate-600 focus:outline-none focus:border-solix-accent resize-none"
          />
          <div className="flex items-center gap-2">
            <span className="text-[10px] uppercase tracking-wide text-slate-400 shrink-0">
              Budget cap
            </span>
            <div className="relative flex-1">
              <span className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-500 text-xs">
                $
              </span>
              <input
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                inputMode="decimal"
                placeholder="optional — pauses the plan when spend hits this"
                className="w-full text-xs bg-black/40 border border-solix-border rounded p-2 pl-5 text-slate-200 placeholder-slate-600 focus:outline-none focus:border-solix-accent"
              />
            </div>
          </div>
          {errors.length > 0 && (
            <div className="text-[11px] text-solix-danger border border-solix-danger/40 bg-solix-danger/10 rounded px-2 py-1 space-y-0.5">
              {errors.map((e) => (
                <div key={e}>· {e}</div>
              ))}
            </div>
          )}
          {warnings.length > 0 && (
            <div className="text-[11px] text-amber-300 border border-amber-400/40 bg-amber-500/10 rounded px-2 py-1 space-y-0.5">
              {warnings.map((w) => (
                <div key={w}>· {w}</div>
              ))}
            </div>
          )}

          {/* Full-auto toggle — gated on worker containment, which the server
              re-checks anyway; gating here avoids a wasted planner run. This
              skips the PLAN approval only: every risky command the plan's
              workers run is still held by the gate. */}
          {(() => {
            const canFullAuto = containment?.ok ?? false;
            return (
              <label
                className={`flex items-start gap-2 text-[11px] rounded px-2 py-1.5 border ${
                  canFullAuto
                    ? 'border-solix-border bg-black/20 cursor-pointer'
                    : 'border-solix-border/50 bg-black/10 opacity-70'
                }`}
                title={
                  canFullAuto
                    ? 'Skip the plan approval and dispatch immediately. Individual commands are still held.'
                    : 'Full-auto needs worker containment enabled first.'
                }
              >
                <input
                  type="checkbox"
                  checked={autoMode && canFullAuto}
                  disabled={!canFullAuto}
                  onChange={(e) => setAutoMode(e.target.checked)}
                  className="mt-0.5 accent-amber-400"
                />
                <span>
                  <span className="text-slate-200">⚡ Full-auto</span>
                  <span className="text-slate-500">
                    {' '}
                    — dispatch without approving the plan. Risky commands are
                    still held.
                  </span>
                  {containment && !containment.ok && (
                    <span className="block text-slate-500 mt-0.5">
                      Unavailable: {containment.reasons.join('; ')}.
                    </span>
                  )}
                </span>
              </label>
            );
          })()}

          <div className="text-[10px] text-slate-500 leading-snug">
            Workers are governed by a command denylist and confined to the
            project. That's a guardrail, not a jail — for hard isolation, run
            Solix with an OS sandbox (<span className="font-mono">SOLIX_SANDBOX_CMD</span>).
            Use full-auto for trusted goals.
          </div>

          <button
            onClick={() => void onPlan()}
            disabled={busy || !goal.trim() || !effectiveCwd.trim()}
            className="w-full py-2 rounded bg-solix-warn/20 border border-solix-warn/60 text-solix-warn text-sm hover:bg-solix-warn/30 disabled:opacity-40"
          >
            {busy
              ? 'Planning…'
              : autoMode && containment?.ok
                ? '⚡ Plan & run (full-auto)'
                : '✷ Plan it'}
          </button>
        </div>

        {/* Existing plans */}
        {plans.length === 0 ? (
          <div className="text-xs text-slate-500 italic">
            No plans yet. Describe a goal above to create one.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="text-[10px] uppercase tracking-widest text-slate-500">
              Plans · {plans.length}
            </div>
            {plans.map((p) => (
              <PlanCard key={p.id} plan={p} />
            ))}
          </div>
        )}
      </div>
    </Surface>
  );
}

const PLAN_STATUS_COLOR: Record<Plan['status'], string> = {
  draft: 'text-slate-400 border-slate-600',
  awaiting_approval: 'text-amber-300 border-amber-400/50',
  running: 'text-solix-accent border-solix-accent/50',
  paused: 'text-slate-300 border-slate-500',
  completed: 'text-solix-ok border-solix-ok/50',
  failed: 'text-solix-danger border-solix-danger/50',
};

function PlanCard({ plan }: { plan: Plan }): JSX.Element {
  const tasks = useSolixStore((s) => selectPlanTasks(s, plan.id));
  const budgetAlert = useSolixStore((s) => s.planBudgetAlerts[plan.id]);
  const approvePlan = useSolixStore((s) => s.approvePlan);
  const abortPlan = useSolixStore((s) => s.abortPlan);
  const resumePlan = useSolixStore((s) => s.resumePlan);
  const deletePlan = useSolixStore((s) => s.deletePlan);
  const createPlanFromGoal = useSolixStore((s) => s.createPlanFromGoal);
  const [busy, setBusy] = useState(false);
  const [refine, setRefine] = useState('');
  const [refining, setRefining] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  const finished =
    plan.status === 'completed' ||
    plan.status === 'failed' ||
    plan.status === 'paused';

  const onApprove = async (): Promise<void> => {
    setBusy(true);
    setRunError(null);
    const res = await approvePlan(plan.id);
    setBusy(false);
    if (!res.ok) setRunError(res.error ?? 'Could not run the plan.');
  };

  const onResume = async (): Promise<void> => {
    setBusy(true);
    setRunError(null);
    const res = await resumePlan(plan.id);
    setBusy(false);
    if (!res.ok) setRunError(res.error ?? 'Could not resume the plan.');
  };

  const onAbort = async (): Promise<void> => {
    setBusy(true);
    setRunError(null);
    // The two handlers above already did this. The kill switch — the one
    // control whose failure costs money — was the one that did not.
    const res = await abortPlan(plan.id);
    if (!res.ok) setRunError(res.error ?? 'Could not stop the agents.');
    setBusy(false);
  };

  const onDelete = async (): Promise<void> => {
    setBusy(true);
    setRunError(null);
    const res = await deletePlan(plan.id);
    if (!res.ok) setRunError(res.error ?? 'Could not delete the plan.');
    setBusy(false);
  };

  const onRefine = async (): Promise<void> => {
    const g = refine.trim();
    if (!g || refining) return;
    setRefining(true);
    // Iterate: a follow-up goal against the SAME project → a fresh plan.
    const res = await createPlanFromGoal(g, plan.cwd);
    setRefining(false);
    if (res.ok) setRefine('');
  };

  return (
    <div className="rounded border border-solix-border bg-black/20 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-100 truncate">
            {plan.name}
          </div>
          <div className="text-[10px] text-slate-500 truncate">{plan.cwd}</div>
        </div>
        <span
          className={`shrink-0 text-[9px] uppercase tracking-wider border rounded px-1.5 py-0.5 ${
            PLAN_STATUS_COLOR[plan.status] ?? 'text-slate-400 border-slate-600'
          }`}
        >
          {plan.status.replace('_', ' ')}
        </span>
      </div>

      {budgetAlert && plan.status !== 'paused' && (
        <div className="mt-2 text-[10px] text-solix-warn border border-solix-warn/40 bg-solix-warn/10 rounded px-2 py-1">
          ⚠ Budget {Math.round(budgetAlert.pct * 100)}% used — $
          {budgetAlert.spentUsd.toFixed(2)} of ${budgetAlert.budgetUsd.toFixed(2)}.
          The plan pauses at the cap.
        </div>
      )}

      {tasks.length > 0 && (
        <ol className="mt-2 space-y-1">
          {tasks.map((t) => (
            <TaskRow key={t.id} task={t} />
          ))}
        </ol>
      )}

      {/* Adding a task is offered while the plan can still take one — the
          same rule the route enforces, asked of the plan rather than of any
          one task, since a new task has no status yet. */}
      {plan.status !== 'completed' && plan.status !== 'failed' && (
        <AddTask planId={plan.id} nextIndex={tasks.length} />
      )}

      {plan.status === 'awaiting_approval' && (
        <>
          <Button
            variant="warn"
            block
            className="mt-3"
            onClick={() => void onApprove()}
            busy={busy}
            busyLabel="Approving…"
          >
            Approve & run
          </Button>
          <div className="mt-1 text-[10px] text-solix-warn/80 leading-snug">
            Starts {tasks.length === 1 ? 'an agent' : `${tasks.length} agents`},
            one per task. Each run costs money
            {plan.budgetUsd
              ? `, capped at $${plan.budgetUsd.toFixed(2)}.`
              : ' and there is no budget cap on this plan.'}
          </div>
        </>
      )}

      {plan.status === 'paused' && (
        <Button
          variant="warn"
          block
          className="mt-3"
          onClick={() => void onResume()}
          busy={busy}
          busyLabel="Resuming…"
        >
          Resume run
        </Button>
      )}

      {runError && (
        <div className="mt-2 rounded border p-2 border-solix-danger/40 bg-solix-danger/10">
          <div className="text-[11px] text-solix-danger">{runError}</div>
        </div>
      )}

      {plan.status === 'running' && (
        <Button
          variant="danger"
          block
          className="mt-3"
          onClick={() => void onAbort()}
          busy={busy}
          busyLabel="Stopping…"
        >
          Abort run (stop agents)
        </Button>
      )}

      {plan.status !== 'draft' && plan.status !== 'awaiting_approval' && (
        <PlanReviewSection planId={plan.id} />
      )}

      {finished && (
        <div className="mt-2 space-y-2">
          <PreviewButton planId={plan.id} />
          <DeletePlanButton onDelete={() => void onDelete()} busy={busy} />

          {/* Iterate: describe a follow-up and Maestro plans the next build. */}
          <div className="flex gap-2">
            <input
              value={refine}
              onChange={(e) => setRefine(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void onRefine();
              }}
              placeholder="Follow-up goal for this project…"
              className="flex-1 text-xs bg-black/40 border border-solix-border rounded p-2 text-slate-100 placeholder-slate-600 focus:outline-none focus:border-solix-accent"
            />
            <button
              onClick={() => void onRefine()}
              disabled={refining || !refine.trim()}
              className="px-3 rounded bg-solix-warn/20 border border-solix-warn/60 text-solix-warn text-xs hover:bg-solix-warn/30 disabled:opacity-40"
            >
              {refining ? '…' : 'New plan'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * On-demand "what did the fleet change?" — the git diff of the plan's working
 * tree against the baseline captured when it started running.
 *
 * Except when there is no such baseline. `buildPlanReview` falls back to
 * `HEAD` whenever a plan has no usable base — which is every plan that failed
 * before approval, since the base is captured at approve time — and that diff
 * is the working tree, including everything the user has been editing
 * themselves. It was then rendered under a heading asking what the fleet
 * changed.
 *
 * The server has always said so, in `baseRef`: undefined means it fell back.
 * Nothing read it. That is the whole bug, and the banner below is the fix.
 */
function PlanReviewSection({ planId }: { planId: string }): JSX.Element {
  const [review, setReview] = useState<PlanReview | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);

  const load = async (): Promise<void> => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/plans/${encodeURIComponent(planId)}/review`,
      );
      setReview((await res.json()) as PlanReview);
      setOpen(true);
    } catch {
      setReview({ ok: false, error: 'Could not load the diff.', files: [], diff: '' });
      setOpen(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mt-3">
      <button
        onClick={() => (open ? setOpen(false) : void load())}
        disabled={loading}
        className="w-full py-1.5 rounded bg-black/30 border border-solix-border text-slate-300 text-xs hover:bg-black/50 disabled:opacity-40"
      >
        {loading ? 'Loading diff…' : open ? 'Hide changes' : 'Review changes'}
      </button>

      {open && review && (
        <div className="mt-2 space-y-2">
          {review.notARepo ? (
            <div className="text-[11px] text-slate-500 italic">
              This project isn’t a git repo, so there’s nothing to diff.
            </div>
          ) : review.error ? (
            <div className="text-[11px] text-solix-danger">{review.error}</div>
          ) : review.files.length === 0 ? (
            <div className="text-[11px] text-slate-500 italic">
              {review.baseRef
                ? 'No file changes since the plan started.'
                : 'No uncommitted changes in this project.'}
            </div>
          ) : (
            <>
              <BaseRefNote review={review} />
              <ul className="space-y-0.5">
                {review.files.map((f) => (
                  <FileReviewRow
                    key={f.path}
                    planId={planId}
                    file={f}
                    hunk={sliceFileDiff(review.diff, f.path)}
                  />
                ))}
              </ul>
              <PlanDiffView diff={review.diff} truncated={review.truncated} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Remove a plan and its tasks.
 *
 * `DELETE /api/plans/:id` has always shipped and nothing called it, so a
 * planner failure left a permanent zero-task `failed` card — and three
 * attempts at one goal left three dead cards that could never be cleared.
 *
 * Two-step rather than a `window.confirm`, matching Routines' "Run now":
 * NewTaskModal already rejected browser dialogs for looking like the browser
 * talking rather than the app.
 */
export function DeletePlanButton({
  onDelete,
  busy,
}: {
  onDelete: () => void;
  busy: boolean;
}): JSX.Element {
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <button
        onClick={() => setConfirming(true)}
        disabled={busy}
        className="w-full py-1.5 rounded border border-solix-border text-slate-500 text-xs hover:text-slate-300 hover:border-slate-600 disabled:opacity-40"
      >
        Delete this plan
      </button>
    );
  }

  return (
    <div className="flex gap-1.5">
      <button
        onClick={onDelete}
        disabled={busy}
        className="flex-1 py-1.5 rounded bg-solix-danger/20 border border-solix-danger text-solix-danger text-xs hover:bg-solix-danger/30 disabled:opacity-40"
      >
        Delete — this cannot be undone
      </button>
      <button
        onClick={() => setConfirming(false)}
        className="px-2.5 py-1.5 rounded border border-solix-border text-slate-400 text-xs hover:text-white"
      >
        Cancel
      </button>
    </div>
  );
}

/**
 * `Open preview ↗`, but only when there is something to open.
 *
 * It used to render for every finished plan — including the Node and Python
 * templates offered in the same panel, which can never have an `index.html`
 * — so the button was guaranteed to land on a dead end for them. And it
 * passed a non-empty third argument to `window.open`, which makes a
 * chromeless popup with no address bar and no back button; `'noopener'`
 * belongs in `rel`, not in `windowFeatures`.
 */
function PreviewButton({ planId }: { planId: string }): JSX.Element | null {
  const [previewable, setPreviewable] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/plans/${encodeURIComponent(planId)}/previewable`,
        );
        const data = (await res.json()) as { previewable?: boolean };
        if (!cancelled) setPreviewable(data.previewable === true);
      } catch {
        // Can't tell — don't offer it. A button that might not work is worse
        // than no button.
        if (!cancelled) setPreviewable(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [planId]);

  if (previewable !== true) return null;

  return (
    <a
      href={`/api/plans/${encodeURIComponent(planId)}/preview/`}
      target="_blank"
      rel="noopener noreferrer"
      className="block w-full py-1.5 rounded bg-solix-accent/15 border border-solix-accent/50 text-solix-accent text-xs text-center hover:bg-solix-accent/25"
    >
      Open preview ↗
    </a>
  );
}

/**
 * Says what is actually being compared, when it is not what the button
 * implies.
 *
 * Three states worth distinguishing, because they are three different kinds
 * of wrong:
 *   - a usable base  → name it, so the honest case is legible too
 *   - a base that is gone (branch deleted, history rewritten)
 *   - no base at all (the plan failed before approval ever captured one)
 */
export function BaseRefNote({ review }: { review: PlanReview }): JSX.Element | null {
  if (review.baseRef) {
    return (
      <div className="text-[10px] text-slate-500">
        Compared against{' '}
        <code className="text-slate-400">{review.baseRef.slice(0, 12)}</code>,
        the commit this plan started from.
      </div>
    );
  }

  return (
    <div
      role="status"
      className="rounded border border-solix-warn/40 bg-solix-warn/10 px-2 py-1.5 text-[11px] text-solix-warn"
    >
      <span className="font-semibold">These may not be the fleet's changes. </span>
      {review.requestedBaseRef ? (
        <>
          This plan started from{' '}
          <code>{review.requestedBaseRef.slice(0, 12)}</code>, which is no
          longer in this repo, so
        </>
      ) : (
        <>This plan never recorded a starting commit, so</>
      )}{' '}
      the diff below is your whole working tree against <code>HEAD</code> —
      including anything you edited yourself. Check <code>git status</code>{' '}
      before trusting it.
    </div>
  );
}

/** Best-effort slice of a single file's section out of a combined unified diff,
 *  so a comment on that file carries just the relevant hunk as context. */
function sliceFileDiff(diff: string, path: string): string | undefined {
  if (!diff) return undefined;
  const parts = diff.split(/\n(?=diff --git )/);
  const hit = parts.find((p) => p.includes(` a/${path}`) || p.includes(` b/${path}`) || p.includes(path));
  return hit?.trim() || undefined;
}

/** One changed-file row with an inline "comment → follow-up task" affordance
 *  (comment-on-passage, P1 #4). Posting turns the note into a worker task that
 *  re-runs the plan to address it. */
function FileReviewRow({
  planId,
  file,
  hunk,
}: {
  planId: string;
  file: PlanReview['files'][number];
  hunk?: string;
}): JSX.Element {
  const addFollowUp = useSolixStore((s) => s.addFollowUp);
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const onSubmit = async (): Promise<void> => {
    const text = body.trim();
    if (!text || busy) return;
    setBusy(true);
    setNote(null);
    const res = await addFollowUp(planId, { body: text, file: file.path, hunk });
    setBusy(false);
    if (res.ok) {
      setBody('');
      setOpen(false);
      setNote({ ok: true, text: 'Follow-up task queued — the plan will address it.' });
    } else {
      setNote({ ok: false, text: res.error ?? 'Could not add the follow-up.' });
    }
  };

  return (
    <li className="text-[11px] font-mono">
      <div className="flex items-center gap-2">
        <span
          className={
            file.status === 'added'
              ? 'text-solix-ok'
              : file.status === 'deleted'
                ? 'text-solix-danger'
                : 'text-amber-300'
          }
          title={file.status}
        >
          {file.status === 'added' ? 'A' : file.status === 'deleted' ? 'D' : 'M'}
        </span>
        <span className="text-slate-300 truncate flex-1">{file.path}</span>
        {file.additions > 0 && (
          <span className="text-solix-ok">+{file.additions}</span>
        )}
        {file.deletions > 0 && (
          <span className="text-solix-danger">−{file.deletions}</span>
        )}
        <button
          onClick={() => setOpen((v) => !v)}
          className="shrink-0 text-slate-500 hover:text-slate-200"
          title="Comment on this file → follow-up task"
          aria-label="Comment on this file"
        >
          🗨
        </button>
      </div>
      {open && (
        <div className="mt-1 flex gap-1.5 font-sans">
          <input
            value={body}
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void onSubmit();
            }}
            placeholder={`What should change in ${file.path.split('/').pop()}?`}
            className="flex-1 text-[11px] bg-black/40 border border-solix-border rounded p-1.5 text-slate-100 placeholder-slate-600 focus:outline-none focus:border-amber-400"
          />
          <button
            onClick={() => void onSubmit()}
            disabled={busy || !body.trim()}
            className="px-2.5 rounded bg-solix-warn/20 border border-solix-warn/60 text-solix-warn text-[11px] hover:bg-solix-warn/30 disabled:opacity-40"
          >
            {busy ? '…' : 'Fix it'}
          </button>
        </div>
      )}
      {note && (
        <div
          className={`mt-1 text-[10px] font-sans ${note.ok ? 'text-solix-ok' : 'text-amber-300'}`}
        >
          {note.text}
        </div>
      )}
    </li>
  );
}

/** Minimal unified-diff renderer: red/green lines in a scrollable monospace box. */
function PlanDiffView({
  diff,
  truncated,
}: {
  diff: string;
  truncated?: boolean;
}): JSX.Element | null {
  if (!diff.trim()) return null;
  const lines = diff.split('\n');
  return (
    <div className="max-h-64 overflow-auto rounded border border-solix-border bg-black/40 p-2">
      <pre className="text-[10px] leading-tight font-mono whitespace-pre">
        {lines.map((l, i) => {
          const color = l.startsWith('+') && !l.startsWith('+++')
            ? 'text-solix-ok'
            : l.startsWith('-') && !l.startsWith('---')
              ? 'text-solix-danger'
              : l.startsWith('@@')
                ? 'text-solix-accent'
                : l.startsWith('diff ') || l.startsWith('index ')
                  ? 'text-slate-500'
                  : 'text-slate-400';
          return (
            <div key={i} className={color}>
              {l || ' '}
            </div>
          );
        })}
      </pre>
      {truncated && (
        <div className="text-[10px] text-slate-500 mt-1">
          Diff truncated — open the project to see the rest.
        </div>
      )}
    </div>
  );
}

const TASK_STATUS_COLOR: Record<PlanTaskStatus, string> = {
  pending: 'bg-slate-600',
  ready: 'bg-solix-accent',
  dispatched: 'bg-solix-accent solix-pulse',
  verifying: 'bg-amber-400 solix-pulse',
  completed: 'bg-solix-ok',
  failed: 'bg-solix-warn',
  escalated: 'bg-solix-danger',
  blocked: 'bg-slate-700',
  skipped: 'bg-slate-700',
};

/**
 * Models a task can be retargeted to. Same list the New Task modal offers, so
 * a plan's tasks and a one-off task can reach the same models.
 */
const TASK_MODELS: { value: string; label: string }[] = [
  { value: 'default', label: 'default' },
  { value: 'opus', label: 'opus' },
  { value: 'sonnet', label: 'sonnet' },
  { value: 'haiku', label: 'haiku' },
  { value: 'claude-opus-5', label: 'Opus 5' },
  { value: 'claude-sonnet-5', label: 'Sonnet 5' },
  { value: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' },
  { value: 'claude-fable-5-1', label: 'Fable 5.1' },
];

/**
 * Editing a drafted task: retitle, re-prompt, change the acceptance criteria,
 * retarget the model, move it, drop it.
 *
 * The brief has disclosed the absence of this for weeks — "the server
 * endpoints for all of that ship; the frontend calls two of them" — and that
 * was exactly true.
 *
 * Whether a task may be edited comes from `canEditTask` in `@solix/shared`,
 * the same predicate the route refuses with. That is deliberate: the control
 * is disabled with the server's own sentence as its tooltip, rather than
 * looking available and then failing. A button that fails teaches people not
 * to trust buttons.
 */
export function TaskEditor({
  task,
  plan,
  onDone,
}: {
  task: PlanTask;
  plan: Plan | undefined;
  onDone: () => void;
}): JSX.Element {
  const updatePlanTask = useSolixStore((s) => s.updatePlanTask);
  const [title, setTitle] = useState(task.title);
  const [prompt, setPrompt] = useState(task.prompt);
  const [criteria, setCriteria] = useState(task.acceptanceCriteria);
  const [model, setModel] = useState(task.model ?? 'default');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty =
    title !== task.title ||
    prompt !== task.prompt ||
    criteria !== task.acceptanceCriteria ||
    (task.model ?? 'default') !== model;

  const onSave = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    // Only what changed, so an edit to the title cannot quietly re-send a
    // prompt someone else just changed from another tab.
    const patch: Parameters<typeof updatePlanTask>[2] = {};
    if (title !== task.title) patch.title = title.trim();
    if (prompt !== task.prompt) patch.prompt = prompt;
    if (criteria !== task.acceptanceCriteria) patch.acceptanceCriteria = criteria;
    if ((task.model ?? 'default') !== model) patch.model = model;

    const res = await updatePlanTask(task.planId, task.id, patch);
    setSaving(false);
    if (!res.ok) {
      setError(res.error ?? 'Could not save that edit.');
      return;
    }
    onDone();
  };

  const refusal = taskEditRefusal(plan, task);
  if (refusal) {
    return (
      <div className="mt-1 ml-5 text-[10px] text-slate-500">
        Cannot edit: {refusal}.
      </div>
    );
  }

  return (
    <div className="mt-1 ml-5 space-y-1.5 border-l border-solix-border pl-2">
      <label className="block">
        <span className="text-[9px] uppercase tracking-wide text-slate-500">
          Title
        </span>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="mt-0.5 w-full rounded border border-solix-border bg-black/30 px-1.5 py-0.5 text-[11px] text-slate-200 focus:border-solix-accent focus:outline-none"
        />
      </label>
      <label className="block">
        <span className="text-[9px] uppercase tracking-wide text-slate-500">
          Prompt — what the worker is told
        </span>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={3}
          className="mt-0.5 w-full rounded border border-solix-border bg-black/30 px-1.5 py-0.5 text-[11px] text-slate-200 focus:border-solix-accent focus:outline-none"
        />
      </label>
      <label className="block">
        <span className="text-[9px] uppercase tracking-wide text-slate-500">
          Acceptance criteria — what the verifier checks
        </span>
        <textarea
          value={criteria}
          onChange={(e) => setCriteria(e.target.value)}
          rows={2}
          className="mt-0.5 w-full rounded border border-solix-border bg-black/30 px-1.5 py-0.5 text-[11px] text-slate-200 focus:border-solix-accent focus:outline-none"
        />
      </label>
      <label className="flex items-center gap-1.5">
        <span className="text-[9px] uppercase tracking-wide text-slate-500">
          Model
        </span>
        <select
          value={model}
          onChange={(e) => setModel(e.target.value)}
          className="rounded border border-solix-border bg-black/30 px-1 py-0.5 text-[10px] text-slate-200 focus:border-solix-accent focus:outline-none"
        >
          {TASK_MODELS.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <div className="text-[10px] text-solix-danger/90" role="alert">
          {error}
        </div>
      )}
      <div className="flex items-center gap-2 pt-0.5">
        <button
          onClick={() => void onSave()}
          disabled={saving || !dirty}
          className="rounded border border-solix-border px-2 py-0.5 text-[10px] text-slate-300 hover:border-solix-accent hover:text-solix-accent disabled:opacity-40"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button
          onClick={onDone}
          className="text-[10px] text-slate-500 hover:text-slate-300"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * Add a task to an existing plan.
 *
 * Collapsed to one line until asked for, because most plans are read rather
 * than edited and an always-open form would push the task list down.
 *
 * A prompt is required as well as a title: a worker is handed the prompt, and
 * a task with only a title would dispatch an agent with nothing to do. The
 * acceptance criteria are optional here and default to the title — the
 * verifier needs something to check, and a blank string would pass anything.
 */
export function AddTask({
  planId,
  nextIndex,
}: {
  planId: string;
  nextIndex: number;
}): JSX.Element {
  const addPlanTask = useSolixStore((s) => s.addPlanTask);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [criteria, setCriteria] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = title.trim().length > 0 && prompt.trim().length > 0;

  const onAdd = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    const res = await addPlanTask(planId, {
      title: title.trim(),
      prompt: prompt.trim(),
      acceptanceCriteria: criteria.trim() || title.trim(),
      orderIndex: nextIndex,
    });
    setSaving(false);
    if (!res.ok) {
      setError(res.error ?? 'Could not add that task.');
      return;
    }
    setTitle('');
    setPrompt('');
    setCriteria('');
    setOpen(false);
  };

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="mt-1.5 text-[10px] text-slate-500 hover:text-solix-accent"
      >
        ＋ Add a task
      </button>
    );
  }

  return (
    <div className="mt-1.5 space-y-1.5 border-l border-solix-border pl-2">
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Title"
        aria-label="New task title"
        className="w-full rounded border border-solix-border bg-black/30 px-1.5 py-0.5 text-[11px] text-slate-200 focus:border-solix-accent focus:outline-none"
      />
      <textarea
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        rows={2}
        placeholder="Prompt — what the worker is told to do"
        aria-label="New task prompt"
        className="w-full rounded border border-solix-border bg-black/30 px-1.5 py-0.5 text-[11px] text-slate-200 focus:border-solix-accent focus:outline-none"
      />
      <textarea
        value={criteria}
        onChange={(e) => setCriteria(e.target.value)}
        rows={2}
        placeholder="Acceptance criteria — what the verifier checks (defaults to the title)"
        aria-label="New task acceptance criteria"
        className="w-full rounded border border-solix-border bg-black/30 px-1.5 py-0.5 text-[11px] text-slate-200 focus:border-solix-accent focus:outline-none"
      />
      {error && (
        <div className="text-[10px] text-solix-danger/90" role="alert">
          {error}
        </div>
      )}
      <div className="flex items-center gap-2">
        <button
          onClick={() => void onAdd()}
          disabled={saving || !ready}
          title={ready ? 'Add to the plan' : 'A title and a prompt are required'}
          className="rounded border border-solix-border px-2 py-0.5 text-[10px] text-slate-300 hover:border-solix-accent hover:text-solix-accent disabled:opacity-40"
        >
          {saving ? 'Adding…' : 'Add'}
        </button>
        <button
          onClick={() => setOpen(false)}
          className="text-[10px] text-slate-500 hover:text-slate-300"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

export function TaskRow({ task }: { task: PlanTask }): JSX.Element {
  // Surface the rejection reason once a task needs a human (escalated) or is
  // mid-retry (failed) so the operator sees *why* without opening a session.
  const showError =
    task.lastError && (task.status === 'escalated' || task.status === 'failed');
  const thread = useSolixStore((s) => selectTaskThread(s, task.id));
  const retryPlanTask = useSolixStore((s) => s.retryPlanTask);
  const plan = useSolixStore((s) => s.plans[task.planId]);
  const deletePlanTask = useSolixStore((s) => s.deletePlanTask);
  const movePlanTask = useSolixStore((s) => s.movePlanTask);
  const siblings = useSolixStore((s) =>
    Object.values(s.planTasks)
      .filter((t) => t.planId === task.planId)
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .map((t) => t.id),
  );
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  // One predicate, shared with the route that refuses. A disabled control
  // carrying the reason beats one that looks available and then fails.
  const editRefusal = taskEditRefusal(plan, task);
  const editable = editRefusal === null;
  const at = siblings.indexOf(task.id);
  const isFirst = at <= 0;
  const isLast = at < 0 || at === siblings.length - 1;

  const onMove = async (direction: 'up' | 'down'): Promise<void> => {
    setRowError(null);
    const res = await movePlanTask(task.planId, task.id, direction);
    if (!res.ok) setRowError(res.error ?? 'Could not move that task.');
  };

  const onRemove = async (): Promise<void> => {
    setRowError(null);
    const res = await deletePlanTask(task.planId, task.id);
    if (!res.ok) setRowError(res.error ?? 'Could not remove that task.');
  };

  // A stopped task was a dead end: `resumePlan` refuses a failed plan, so the
  // only route back was a follow-up *goal* — a new plan and new planner
  // spend — or commenting on a diff, which only exists if the plan got far
  // enough to produce one.
  const retryable = task.status === 'escalated' || task.status === 'failed';

  const onRetry = async (): Promise<void> => {
    setRetrying(true);
    setRetryError(null);
    const res = await retryPlanTask(task.planId, task.id);
    if (!res.ok) setRetryError(res.error ?? 'Could not retry that task.');
    setRetrying(false);
  };

  return (
    <li className="text-xs">
      <div className="flex items-center gap-2">
        <button
          onClick={() => setOpen((v) => !v)}
          className="text-slate-500 hover:text-slate-200 shrink-0 w-3 text-center"
          title={open ? 'Hide thread' : 'Show thread'}
          aria-label={open ? 'Hide thread' : 'Show thread'}
        >
          {open ? '▾' : '▸'}
        </button>
        <span
          className={`inline-block w-2 h-2 rounded-full shrink-0 ${
            TASK_STATUS_COLOR[task.status] ?? 'bg-slate-600'
          }`}
          title={task.status}
        />
        <button
          onClick={() => setOpen((v) => !v)}
          className="text-slate-200 truncate flex-1 text-left hover:text-white"
        >
          {task.title}
        </button>
        {thread.length > 0 && (
          <span
            className="text-[9px] text-slate-500 shrink-0"
            title={`${thread.length} thread ${thread.length === 1 ? 'entry' : 'entries'}`}
          >
            💬{thread.length}
          </span>
        )}
        {task.attempts > 1 && (
          <span
            className="text-[9px] text-slate-500 shrink-0"
            title={`${task.attempts} of ${task.maxAttempts} attempts`}
          >
            ×{task.attempts}
          </span>
        )}
        {task.assignedAdvisorRole && (
          <span className="text-[9px] uppercase tracking-wide text-slate-500 shrink-0">
            {task.assignedAdvisorRole}
          </span>
        )}
        {task.dependsOn.length > 0 && (
          <span
            className="text-[9px] text-slate-600 shrink-0"
            title={`depends on ${task.dependsOn.join(', ')}`}
          >
            ↳{task.dependsOn.length}
          </span>
        )}
        {/* Edit, move, remove. Always rendered rather than hidden when the
            plan's state forbids them: a control that vanishes leaves people
            hunting for a feature, where a disabled one with the reason in its
            tooltip answers the question. */}
        <span className="flex items-center gap-0.5 shrink-0">
          <button
            onClick={() => void onMove('up')}
            disabled={!editable || isFirst}
            title={
              editRefusal
                ? `Cannot move: ${editRefusal}`
                : isFirst
                  ? 'Already first'
                  : 'Move earlier'
            }
            aria-label="Move task earlier"
            className="px-0.5 text-slate-600 hover:text-slate-200 disabled:opacity-25 disabled:hover:text-slate-600"
          >
            ↑
          </button>
          <button
            onClick={() => void onMove('down')}
            disabled={!editable || isLast}
            title={
              editRefusal
                ? `Cannot move: ${editRefusal}`
                : isLast
                  ? 'Already last'
                  : 'Move later'
            }
            aria-label="Move task later"
            className="px-0.5 text-slate-600 hover:text-slate-200 disabled:opacity-25 disabled:hover:text-slate-600"
          >
            ↓
          </button>
          <button
            onClick={() => setEditing((v) => !v)}
            disabled={!editable}
            title={editRefusal ? `Cannot edit: ${editRefusal}` : 'Edit this task'}
            aria-label="Edit task"
            className="px-0.5 text-slate-600 hover:text-slate-200 disabled:opacity-25 disabled:hover:text-slate-600"
          >
            ✎
          </button>
          <button
            onClick={() => void onRemove()}
            disabled={!editable}
            title={
              editRefusal
                ? `Cannot remove: ${editRefusal}`
                : 'Remove this task from the plan'
            }
            aria-label="Remove task"
            className="px-0.5 text-slate-600 hover:text-solix-danger disabled:opacity-25 disabled:hover:text-slate-600"
          >
            ×
          </button>
        </span>
      </div>
      {rowError && (
        <div className="mt-0.5 ml-5 text-[10px] text-solix-danger/90" role="alert">
          {rowError}
        </div>
      )}
      {editing && (
        <TaskEditor
          task={task}
          plan={plan}
          onDone={() => setEditing(false)}
        />
      )}
      {showError && !open && (
        <div className="mt-0.5 ml-5 text-[10px] text-solix-danger/80 line-clamp-2">
          {task.lastError}
        </div>
      )}
      {retryable && (
        <div className="mt-1 ml-5 flex items-center gap-2">
          <button
            onClick={() => void onRetry()}
            disabled={retrying}
            className="rounded border border-solix-border px-2 py-0.5 text-[10px] text-slate-400 hover:border-solix-accent hover:text-solix-accent disabled:opacity-40"
            title="Reset this task to pending and run the plan again. Its attempt count is cleared, or the scheduler would escalate it straight away."
          >
            {retrying ? 'Retrying…' : 'Retry this task'}
          </button>
          {retryError && (
            <span className="text-[10px] text-solix-danger">{retryError}</span>
          )}
        </div>
      )}
      {open && <TaskThread task={task} />}
    </li>
  );
}

const THREAD_KIND_META: Record<
  string,
  { icon: string; color: string; label: string }
> = {
  dispatched: { icon: '→', color: 'text-solix-accent', label: 'Dispatched' },
  worker_result: { icon: '⚙', color: 'text-slate-300', label: 'Worker' },
  completed: { icon: '✓', color: 'text-solix-ok', label: 'Verified' },
  retry: { icon: '↻', color: 'text-solix-warn', label: 'Retry' },
  escalated: { icon: '⚠', color: 'text-solix-danger', label: 'Escalated' },
  verifier_changed_files: { icon: '⚠', color: 'text-solix-warn', label: 'Verifier changed files' },
  aborted: { icon: '■', color: 'text-slate-400', label: 'Aborted' },
  comment: { icon: '🗨', color: 'text-amber-200', label: 'You' },
  follow_up: { icon: '＋', color: 'text-amber-300', label: 'Follow-up' },
  delegated: { icon: '⑂', color: 'text-cyan-300', label: 'Delegated' },
};

/** The task's run history + conversation — lifecycle entries interleaved with
 *  human comments. Loaded on expand; live-appended over the WS. */
function TaskThread({ task }: { task: PlanTask }): JSX.Element {
  const thread = useSolixStore((s) => selectTaskThread(s, task.id));
  const fetchTaskThread = useSolixStore((s) => s.fetchTaskThread);
  const postTaskComment = useSolixStore((s) => s.postTaskComment);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetchTaskThread(task.planId, task.id);
  }, [task.planId, task.id, fetchTaskThread]);

  const onSend = async (): Promise<void> => {
    const text = comment.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    const res = await postTaskComment(task.planId, task.id, text);
    setSending(false);
    if (res.ok) setComment('');
    else setError(res.error ?? 'Could not post the comment.');
  };

  return (
    <div className="mt-1 ml-5 rounded border border-solix-border/60 bg-black/20 p-2 space-y-2">
      {thread.length === 0 ? (
        <div className="text-[10px] text-slate-500 italic">
          No activity yet. Dispatch events and your comments will show here.
        </div>
      ) : (
        <ol className="space-y-1.5">
          {thread.map((e) => (
            <ThreadEntryRow key={e.id} entry={e} />
          ))}
        </ol>
      )}
      <div className="flex gap-1.5">
        <input
          value={comment}
          onChange={(ev) => setComment(ev.target.value)}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter') void onSend();
          }}
          placeholder="Add a comment…"
          className="flex-1 text-[11px] bg-black/40 border border-solix-border rounded p-1.5 text-slate-100 placeholder-slate-600 focus:outline-none focus:border-solix-accent"
        />
        <button
          onClick={() => void onSend()}
          disabled={sending || !comment.trim()}
          className="px-2.5 rounded bg-solix-warn/20 border border-solix-warn/60 text-solix-warn text-[11px] hover:bg-solix-warn/30 disabled:opacity-40"
        >
          {sending ? '…' : 'Post'}
        </button>
      </div>
      {error && <div className="text-[10px] text-solix-danger">{error}</div>}
    </div>
  );
}

function ThreadEntryRow({ entry }: { entry: TaskThreadEntry }): JSX.Element {
  const meta = THREAD_KIND_META[entry.kind] ?? {
    icon: '·',
    color: 'text-slate-400',
    label: entry.kind,
  };
  const when = new Date(entry.createdAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  const cost =
    typeof entry.payload?.costUsd === 'number'
      ? `$${(entry.payload.costUsd as number).toFixed(3)}`
      : null;
  return (
    <li className="flex gap-2">
      <span className={`shrink-0 ${meta.color}`} title={meta.label}>
        {meta.icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[9px] text-slate-500">
          <span className={meta.color}>{meta.label}</span>
          {entry.attempt != null && <span>· attempt {entry.attempt}</span>}
          {cost && <span>· {cost}</span>}
          <span>· {when}</span>
        </div>
        <div className="text-[11px] text-slate-300 whitespace-pre-wrap break-words line-clamp-6">
          {entry.body}
        </div>
      </div>
    </li>
  );
}
