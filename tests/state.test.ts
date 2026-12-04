import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  addRound,
  closeSession,
  createSession,
  getSessionPaths,
  listSessions,
  loadSession,
  popUnacknowledgedSubmission,
  recordFeedback,
  summarizeSession,
} from '../src/state.ts';
import { hasHighStakesTension } from '../src/types.ts';
import { ValidationError } from '../src/validate.ts';
import { makeRoundOneDraft, makeRoundTwoDeltaDraft } from './fixtures.ts';

let tempHome = '';

beforeEach(async () => {
  tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'draw-it-out-state-'));
});

afterEach(async () => {
  await fs.rm(tempHome, { recursive: true, force: true });
});

describe('session state lifecycle', () => {
  test('creates session, ingests Round 1, records feedback, promotes challenged assumption in Round 2', async () => {
    const created = await createSession({
      title: 'Auth & Storage Redesign',
      workspacePath: '/tmp/sample-repo',
      homeDir: tempHome,
    });
    expect(created.phase).toBe('discovering');

    const { session: afterR1, round: round1 } = await addRound(
      created.sessionId,
      makeRoundOneDraft(),
      tempHome,
    );
    expect(round1.roundNumber).toBe(1);
    expect(afterR1.phase).toBe('awaiting-feedback');
    const storageBefore = afterR1.decisions['session-storage'];
    expect(storageBefore?.doorType).toBe('one-way');
    expect(storageBefore ? hasHighStakesTension(storageBefore) : false).toBe(true);

    // Submit Round 1 feedback: leaning on one-way door + challenge idle-timeout assumption
    const { session: afterFb1, submission: fb1 } = await recordFeedback(
      created.sessionId,
      {
        roundNumber: 1,
        intent: 'iterate',
        overallNote: 'Good direction, let us discuss idle timeout',
        slideComments: [
          { slideId: 'proposal-flow', comment: 'Nice diagram', requestDeepDive: true },
        ],
        decisionResponses: [
          {
            decisionId: 'session-storage',
            selectedOptionId: 'home-dir',
            conviction: 'leaning',
            note: 'Revisit if CI needs repo-local path',
          },
        ],
        assumptionChallenges: [{ assumptionId: 'idle-timeout', note: 'Should be configurable' }],
      },
      tempHome,
    );

    expect(afterFb1.phase).toBe('revising');
    const storageAfterFb1 = afterFb1.decisions['session-storage'];
    expect(storageAfterFb1?.resolution?.conviction).toBe('leaning');
    expect(storageAfterFb1 ? hasHighStakesTension(storageAfterFb1) : false).toBe(true);
    expect(afterFb1.assumptions['idle-timeout']?.status).toBe('challenged');

    // Pop unacknowledged submission once; second pop returns undefined
    const popped = await popUnacknowledgedSubmission(created.sessionId, tempHome);
    expect(popped?.submissionId).toBe(fb1.submissionId);
    expect(popped?.acknowledgedAt).toBeDefined();
    expect(await popUnacknowledgedSubmission(created.sessionId, tempHome)).toBeUndefined();

    // Publish Round 2 delta promoting idle-timeout assumption to a decision
    const { session: afterR2, round: round2 } = await addRound(
      created.sessionId,
      makeRoundTwoDeltaDraft(),
      tempHome,
    );
    expect(round2.roundNumber).toBe(2);
    expect(round2.kind).toBe('delta');
    expect(afterR2.assumptions['idle-timeout']?.status).toBe('promoted');
    expect(afterR2.assumptions['idle-timeout']?.promotedDecisionId).toBe('idle-policy');
    expect(afterR2.decisions['session-storage']?.resolution?.conviction).toBe('leaning');

    // Lock the one-way door and approve
    const { session: approved } = await recordFeedback(
      created.sessionId,
      {
        roundNumber: 2,
        intent: 'approve',
        slideComments: [],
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

    expect(approved.phase).toBe('approved');
    const summary = summarizeSession(approved);
    expect(summary.lockedCount).toBe(1);
    expect(summary.leaningCount).toBe(1);
    expect(summary.highStakesTensionIds).toEqual([]);

    // Closing an approved session preserves approved phase
    const closed = await closeSession(created.sessionId, 'Done', tempHome);
    expect(closed.phase).toBe('approved');

    // Verify append-only events log captured all lifecycle events
    const paths = getSessionPaths(created.sessionId, tempHome);
    const eventsText = await fs.readFile(paths.eventsPath, 'utf8');
    const eventTypes = eventsText
      .trim()
      .split('\n')
      .map((line) => (JSON.parse(line) as { type: string }).type);
    expect(eventTypes).toEqual([
      'session_created',
      'round_published',
      'feedback_submitted',
      'feedback_acknowledged',
      'round_published',
      'feedback_submitted',
      'session_closed',
    ]);

    const listed = await listSessions(tempHome);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.sessionId).toBe(created.sessionId);
  });

  test('enforces initial vs delta round ordering and blocks edits after close', async () => {
    const created = await createSession({
      title: 'Ordering check',
      workspacePath: '/tmp/repo',
      homeDir: tempHome,
    });

    await expect(addRound(created.sessionId, makeRoundTwoDeltaDraft(), tempHome)).rejects.toThrow(
      ValidationError,
    );

    await addRound(created.sessionId, makeRoundOneDraft(), tempHome);

    await expect(addRound(created.sessionId, makeRoundOneDraft(), tempHome)).rejects.toThrow(
      ValidationError,
    );

    await closeSession(created.sessionId, 'Cancelled', tempHome);
    const loaded = await loadSession(created.sessionId, tempHome);
    expect(loaded.phase).toBe('closed');
    await expect(addRound(created.sessionId, makeRoundTwoDeltaDraft(), tempHome)).rejects.toThrow(
      ValidationError,
    );
  });
});
