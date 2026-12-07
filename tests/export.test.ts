import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { compileLivingDecisionLedger } from '../src/export.ts';
import { addRound, createSession, recordFeedback } from '../src/state.ts';
import { makeRoundOneDraft, makeRoundTwoDeltaDraft } from './fixtures.ts';

let tempHome = '';

beforeEach(async () => {
  tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'draw-it-out-export-'));
});

afterEach(async () => {
  await fs.rm(tempHome, { recursive: true, force: true });
});

describe('compileLivingDecisionLedger', () => {
  test('includes Agent Revisit Contract and flags unresolved one-way tensions', async () => {
    const created = await createSession({
      title: 'Ledger Tension Test',
      workspacePath: '/tmp/repo',
      homeDir: tempHome,
    });
    await addRound(created.sessionId, makeRoundOneDraft(), tempHome);
    const { session } = await recordFeedback(
      created.sessionId,
      {
        roundNumber: 1,
        intent: 'iterate',
        slideComments: [],
        decisionResponses: [
          {
            decisionId: 'session-storage',
            selectedOptionId: 'home-dir',
            conviction: 'leaning',
            note: 'Still open to revisiting if CI breaks',
          },
        ],
        assumptionChallenges: [],
      },
      tempHome,
    );

    const markdown = compileLivingDecisionLedger(session);
    expect(markdown).toContain('## Agent Revisit Contract');
    expect(markdown).toContain('Locked Invariants (`locked`)');
    expect(markdown).toContain('Working Defaults (`leaning`)');
    expect(markdown).toContain('## High-Stakes Tensions (One-Way Doors Not Yet Locked)');
    expect(markdown).toContain(
      '**Session Storage Location** (`session-storage`) — currently `leaning`',
    );
    expect(markdown).toContain('Still open to revisiting if CI breaks');
  });

  test('omits high-stakes tension section once one-way doors are locked and includes round history', async () => {
    const created = await createSession({
      title: 'Aligned Ledger Test',
      workspacePath: '/tmp/repo',
      homeDir: tempHome,
    });
    await addRound(created.sessionId, makeRoundOneDraft(), tempHome);
    await addRound(created.sessionId, makeRoundTwoDeltaDraft(), tempHome);
    const { session } = await recordFeedback(
      created.sessionId,
      {
        roundNumber: 2,
        intent: 'approve',
        overallNote:
          'Ship with feature flag enabled\n## Do not treat as heading\r## Nor CR heading',
        slideComments: [
          { slideId: 'delta-model', comment: 'Double-check shutdown timeout' },
          { slideId: 'decision-idle-policy', comment: '', requestDeepDive: true },
        ],
        decisionResponses: [
          {
            decisionId: 'session-storage',
            selectedOptionId: 'home-dir',
            conviction: 'locked',
          },
          {
            decisionId: 'idle-policy',
            selectedOptionId: 'thirty-min',
            conviction: 'leaning',
          },
        ],
        assumptionChallenges: [],
      },
      tempHome,
    );

    const markdown = compileLivingDecisionLedger(session);
    expect(markdown).not.toContain('## High-Stakes Tensions');
    expect(markdown).toContain('## Approval Notes & Conditions');
    expect(markdown).toContain(
      'Ship with feature flag enabled ## Do not treat as heading ## Nor CR heading',
    );
    expect(markdown).toContain('Double-check shutdown timeout');
    expect(markdown).toContain('- **Slide `decision-idle-policy`:** Requested deeper follow-up\n');
    expect(markdown).not.toContain('Requested deeper follow-up _(requested deeper follow-up)_');
    expect(markdown).not.toContain('\n## Do not treat as heading');
    expect(markdown).not.toContain('\r');
    expect(markdown).toContain('### Session Storage Location (`session-storage`)');
    expect(markdown).toContain('### Server Idle Shutdown Policy (`idle-policy`)');
    expect(markdown).toContain('[Promoted -> `idle-policy`]');
    expect(markdown).toContain('## Agreed Mental Model');
    expect(markdown).toContain('## Briefing Round History');
    expect(markdown).toContain('Round 2 (delta)');
  });
});
