import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resetDbForTests } from '@solix/server/db';
import { explainRules, installDefaultRules, listRules } from '@solix/server/rules';
import {
  DEMO_MAX_DECISIONS,
  HELD_CALLS,
  heldCallsFor,
  mayRaiseDecision,
  nextHeldCall,
} from './demoDecisions.js';
import { planSessions, raiseHeldCall } from './demo.js';

/**
 * CLAIM-DEMO-DECISIONS-CAPPED. `solix demo` never shows more than 35
 * decisions, and each held command is one an agent on that project would
 * plausibly ask for, and that the gate really would hold.
 *
 * Reported 2026-12-17: a demo left open showed thousands of decisions, every
 * one `git push origin main` or `rm -rf node_modules`, whatever the project.
 */
const first = <T>(xs: readonly T[]): T => xs[0]!;
const projects = [...new Set(planSessions('/tmp/demo-projects').map((s) => s.projectName))];

describe('CLAIM-DEMO-DECISIONS-CAPPED: the ceiling', () => {
  it('is 35, and budget holds count toward it', () => {
    expect(DEMO_MAX_DECISIONS).toBe(35);
    expect(mayRaiseDecision(0, 2)).toBe(true);
    expect(mayRaiseDecision(32, 2)).toBe(true); // 34 → one more makes 35
    expect(mayRaiseDecision(33, 2)).toBe(false); // already 35
    expect(mayRaiseDecision(35, 0)).toBe(false);
    expect(mayRaiseDecision(1000, 0)).toBe(false);
  });
});

describe('CLAIM-DEMO-DECISIONS-CAPPED: the held commands make sense', () => {
  it('every demo project has its own list, with no repeats in it', () => {
    expect(projects.length).toBe(8);
    for (const p of projects) {
      const calls = HELD_CALLS[p];
      expect(calls, p).toBeDefined();
      expect(calls!.length, p).toBeGreaterThanOrEqual(3);
      expect(new Set(calls!.map((c) => c.command)).size, p).toBe(calls!.length);
      for (const c of calls!) expect(c.message.length, `${p}: ${c.command}`).toBeGreaterThan(10);
    }
  });

  it('each one would really be held: not refused by the denylist, not allowed by the default rules', () => {
    const db = resetDbForTests();
    installDefaultRules(db);
    const rules = listRules(db);
    expect(rules.length).toBeGreaterThan(10);
    for (const p of projects) {
      for (const c of heldCallsFor(p)) {
        const why = explainRules(rules, {
          tool: c.tool,
          args: { command: c.command },
          root: `/tmp/demo-projects/${p}`,
        });
        expect(why.denylisted, `${p}: ${c.command} is refused outright, not held`).toBeNull();
        expect(why.verdict, `${p}: ${c.command} is decided by a rule, not held`).toBeNull();
      }
    }
  });

  it('never repeats a command already waiting on the same agent', () => {
    const all = heldCallsFor('infrastructure').map((c) => c.command);
    expect(nextHeldCall('infrastructure', [all[0]!], first)!.command).toBe(all[1]);
    expect(nextHeldCall('infrastructure', all, first)).toBeNull();
  });
});

describe('CLAIM-DEMO-DECISIONS-CAPPED: the ticker asks the server before raising one', () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });

  /** A sandbox that reports `pending` and records what it is sent. */
  async function sandbox(pending: { sessionId: string; args: { command: string } }[]) {
    const events: Record<string, unknown>[] = [];
    const s = createServer((req, res) => {
      if (req.url === '/api/decisions/pending') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(pending));
      }
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        if (req.url === '/events') events.push(JSON.parse(raw) as Record<string, unknown>);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    return { base: `http://127.0.0.1:${(s.address() as AddressInfo).port}`, events };
  }

  const session = { id: 'demo-04', pid: 90_004, cwd: '/tmp/demo-projects/infrastructure', projectName: 'infrastructure' };
  const waiting = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ sessionId: `other-${i}`, args: { command: 'git push origin main' } }));

  it('raises one from the session’s own project while there is room', async () => {
    const { base, events } = await sandbox(waiting(5));
    const r = await raiseHeldCall(base, session, 2, first);
    expect(r).toEqual({ raised: 'terraform apply -auto-approve' });
    expect(events).toHaveLength(1);
    const payload = events[0]!.payload as { tool_input: { command: string }; message: string };
    expect(payload.tool_input.command).toBe('terraform apply -auto-approve');
    expect(payload.message).toBe('Applying the new load balancer config');
  });

  it('raises nothing at the ceiling', async () => {
    const { base, events } = await sandbox(waiting(33));
    expect(await raiseHeldCall(base, session, 2, first)).toEqual({ skipped: 'at-cap' });
    expect(events).toHaveLength(0);
  });

  it('raises nothing when it cannot read the count', async () => {
    expect(await raiseHeldCall('http://127.0.0.1:9', session, 2, first)).toEqual({ skipped: 'unknown-count' });
  });

  it('raises nothing when everything that agent could ask for is already waiting', async () => {
    const mine = heldCallsFor('infrastructure').map((c) => ({ sessionId: 'demo-04', args: { command: c.command } }));
    const { base, events } = await sandbox(mine);
    expect(await raiseHeldCall(base, session, 2, first)).toEqual({ skipped: 'all-waiting' });
    expect(events).toHaveLength(0);
  });
});
