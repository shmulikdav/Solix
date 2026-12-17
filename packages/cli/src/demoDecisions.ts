/**
 * The held commands `solix demo` puts in the Decisions queue.
 *
 * Two things were wrong with them (reported 2026-12-17):
 *
 * - **There was no ceiling.** The ticker raised a new hold every 75 seconds
 *   and nothing answered them, so a demo left open ran into the thousands.
 *   Nobody evaluating Solix believes a queue of a thousand; it reads as
 *   broken. Now the queue stops growing at `DEMO_MAX_DECISIONS`.
 * - **They made no sense.** Every one was `git push origin main` (the seed)
 *   or `rm -rf node_modules` (every tick), whatever the project. Now each
 *   project has its own: the infrastructure agent wants `terraform apply`,
 *   the data-pipeline one wants to drop a staging table. Each is a command
 *   the gate really would hold with the default rules installed, which a
 *   test checks against the real rules engine.
 */

export interface HeldCall {
  tool: 'Bash';
  command: string;
  /** What the agent is trying to do, in a few words: the toast's text. */
  message: string;
}

/** The Decisions badge never goes past this in the demo. */
export const DEMO_MAX_DECISIONS = 35;

/**
 * Per project, what an agent working there would plausibly stop and ask for.
 * The keys are the demo's projects (PROJECTS in demo.ts).
 */
export const HELD_CALLS: Readonly<Record<string, readonly HeldCall[]>> = {
  'web-app': [
    { tool: 'Bash', command: 'npm install stripe@17.4.0', message: 'Adding the Stripe SDK for checkout' },
    { tool: 'Bash', command: 'npx prisma migrate deploy', message: 'Applying the orders-table migration' },
    { tool: 'Bash', command: 'git push origin main', message: 'Pushing the checkout fix to main' },
  ],
  infrastructure: [
    { tool: 'Bash', command: 'terraform apply -auto-approve', message: 'Applying the new load balancer config' },
    { tool: 'Bash', command: 'kubectl rollout restart deployment/api -n production', message: 'Restarting the production API' },
    { tool: 'Bash', command: 'aws s3 rm s3://acme-web-assets/legacy --recursive', message: 'Deleting the legacy asset bucket folder' },
  ],
  'data-pipeline': [
    { tool: 'Bash', command: 'dbt run --target prod --select orders', message: 'Rebuilding the orders model in production' },
    { tool: 'Bash', command: 'psql -h warehouse.internal -c "DROP TABLE staging.events_2025"', message: 'Dropping last year\'s staging table' },
    { tool: 'Bash', command: 'rm -rf data/raw/2026-11', message: 'Clearing November\'s raw exports' },
  ],
  'mobile-client': [
    { tool: 'Bash', command: 'npx eas build --platform ios --profile production', message: 'Starting a production iOS build' },
    { tool: 'Bash', command: 'npm install react-native-reanimated@3.16.1', message: 'Upgrading the animation library' },
    { tool: 'Bash', command: 'fastlane ios release', message: 'Submitting the release to the App Store' },
  ],
  'design-system': [
    { tool: 'Bash', command: 'npm publish --access public', message: 'Publishing the component library' },
    { tool: 'Bash', command: 'git push --force origin release/v4', message: 'Force-pushing the release branch' },
    { tool: 'Bash', command: 'npx changeset publish', message: 'Releasing the changed packages' },
  ],
  observability: [
    { tool: 'Bash', command: 'helm upgrade prometheus ./charts/prometheus -n monitoring', message: 'Upgrading Prometheus in the cluster' },
    { tool: 'Bash', command: 'kubectl delete configmap grafana-dashboard-api-latency -n monitoring', message: 'Deleting the old latency dashboard' },
    { tool: 'Bash', command: 'kubectl apply -f alerts/paging-rules.yaml', message: 'Changing who gets paged' },
  ],
  'ml-research': [
    { tool: 'Bash', command: 'pip install torch==2.5.1', message: 'Pinning a new PyTorch version' },
    { tool: 'Bash', command: 'python train.py --epochs 50 --gpus 8', message: 'Starting an 8-GPU training run' },
    { tool: 'Bash', command: 'rm -rf checkpoints/run-41', message: 'Deleting an old training run\'s checkpoints' },
  ],
  'docs-site': [
    { tool: 'Bash', command: 'npx vercel deploy --prod', message: 'Deploying the docs to production' },
    { tool: 'Bash', command: 'rm -rf docs/v1', message: 'Removing the v1 docs' },
    { tool: 'Bash', command: 'git push origin main', message: 'Pushing the docs update to main' },
  ],
};

/** A project the catalog doesn't know still gets something sensible. */
const FALLBACK: readonly HeldCall[] = HELD_CALLS['web-app']!;

export function heldCallsFor(project: string): readonly HeldCall[] {
  return HELD_CALLS[project] ?? FALLBACK;
}

/**
 * Whether the demo may raise one more held command. Pure.
 *
 * The Decisions badge counts held commands plus sessions paused at a budget
 * cap, so the caps the seed set count toward the ceiling too.
 */
export function mayRaiseDecision(
  pendingHeld: number,
  budgetCaps: number,
  max: number = DEMO_MAX_DECISIONS,
): boolean {
  return pendingHeld + budgetCaps < max;
}

/**
 * The next held command for a session: one from its project's list that is
 * not already waiting on that same session, or null when all of them are.
 * `pick` chooses among the candidates (random in the demo, fixed in tests).
 */
export function nextHeldCall(
  project: string,
  alreadyWaiting: readonly string[],
  pick: <T>(xs: readonly T[]) => T,
): HeldCall | null {
  const waiting = new Set(alreadyWaiting);
  const candidates = heldCallsFor(project).filter((c) => !waiting.has(c.command));
  return candidates.length ? pick(candidates) : null;
}
