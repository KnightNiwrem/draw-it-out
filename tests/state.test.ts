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
  writeTextAtomic,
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
    expect(loaded.closedAt).toBeDefined();
    await expect(addRound(created.sessionId, makeRoundTwoDeltaDraft(), tempHome)).rejects.toThrow(
      ValidationError,
    );
  });

  test('serializes concurrent feedback submissions and acknowledgement pops without data loss', async () => {
    const created = await createSession({
      title: 'Concurrency check',
      workspacePath: '/tmp/repo',
      homeDir: tempHome,
    });
    await addRound(created.sessionId, makeRoundOneDraft(), tempHome);

    await Promise.all([
      recordFeedback(
        created.sessionId,
        {
          roundNumber: 1,
          intent: 'iterate',
          overallNote: 'First',
          slideComments: [],
          decisionResponses: [],
          assumptionChallenges: [],
        },
        tempHome,
      ),
      recordFeedback(
        created.sessionId,
        {
          roundNumber: 1,
          intent: 'iterate',
          overallNote: 'Second',
          slideComments: [],
          decisionResponses: [],
          assumptionChallenges: [],
        },
        tempHome,
      ),
    ]);

    const afterWrites = await loadSession(created.sessionId, tempHome);
    expect(afterWrites.submissions).toHaveLength(2);

    const [popA, popB, popC] = await Promise.all([
      popUnacknowledgedSubmission(created.sessionId, tempHome),
      popUnacknowledgedSubmission(created.sessionId, tempHome),
      popUnacknowledgedSubmission(created.sessionId, tempHome),
    ]);
    const poppedIds = [popA, popB, popC]
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .map((item) => item.submissionId);
    expect(poppedIds).toHaveLength(2);
    expect(new Set(poppedIds).size).toBe(2);
  });

  test('blocks edits after approval/close and reconciles decision resolutions when delta changes options', async () => {
    const created = await createSession({
      title: 'Delta reconciliation check',
      workspacePath: '/tmp/repo',
      homeDir: tempHome,
    });
    await addRound(created.sessionId, makeRoundOneDraft(), tempHome);

    await recordFeedback(
      created.sessionId,
      {
        roundNumber: 1,
        intent: 'iterate',
        slideComments: [],
        decisionResponses: [
          {
            decisionId: 'session-storage',
            selectedOptionId: 'home-dir',
            conviction: 'locked',
          },
        ],
        assumptionChallenges: [],
      },
      tempHome,
    );

    // Delta changes terms of locked option 'home-dir' -> resolution is cleared pending reconfirmation
    const { session: afterTermsChange } = await addRound(
      created.sessionId,
      {
        kind: 'delta',
        title: 'Terms updated',
        slides: [
          {
            id: 'updated-storage',
            kind: 'decision',
            title: 'Updated Storage',
            summary: 'Terms changed',
            decision: {
              id: 'session-storage',
              title: 'Session Storage Location',
              question: 'Where?',
              whyAsking: 'Changed constraints',
              doorType: 'one-way',
              recommendedOptionId: 'home-dir',
              recommendationRationale: 'Still best',
              options: [
                {
                  id: 'home-dir',
                  label: 'External ~/.draw-it-out/sessions',
                  summary: 'Now encrypted at rest',
                  tradeoffs: ['Requires passphrase'],
                },
                {
                  id: 'repo-local',
                  label: 'Repo-local',
                  summary: 'Inside repo',
                  tradeoffs: ['Git noise'],
                },
              ],
            },
          },
        ],
      },
      tempHome,
    );
    expect(afterTermsChange.decisions['session-storage']?.resolution).toBeUndefined();

    // Re-lock with customDirection + selectedOptionId, then remove option -> keeps customDirection as leaning
    await recordFeedback(
      created.sessionId,
      {
        roundNumber: 2,
        intent: 'iterate',
        slideComments: [],
        decisionResponses: [
          {
            decisionId: 'session-storage',
            selectedOptionId: 'home-dir',
            customDirection: 'Use XDG state dir',
            conviction: 'locked',
          },
        ],
        assumptionChallenges: [],
      },
      tempHome,
    );

    const { session: afterRemoval } = await addRound(
      created.sessionId,
      {
        kind: 'delta',
        title: 'Option removed',
        slides: [
          {
            id: 'removed-option',
            kind: 'decision',
            title: 'Replaced Storage Options',
            summary: 'Replaced options',
            decision: {
              id: 'session-storage',
              title: 'Session Storage Location',
              question: 'Where?',
              whyAsking: 'Replaced options',
              doorType: 'one-way',
              recommendedOptionId: 'xdg-state',
              recommendationRationale: 'Follows XDG',
              options: [
                { id: 'xdg-state', label: 'XDG State', summary: 'XDG dir', tradeoffs: [] },
                { id: 'repo-local', label: 'Repo-local', summary: 'Inside repo', tradeoffs: [] },
              ],
            },
          },
        ],
      },
      tempHome,
    );
    expect(afterRemoval.decisions['session-storage']?.resolution?.selectedOptionId).toBeUndefined();
    expect(afterRemoval.decisions['session-storage']?.resolution?.customDirection).toBe(
      'Use XDG state dir',
    );
    expect(afterRemoval.decisions['session-storage']?.resolution?.conviction).toBe('leaning');

    // Approve -> further feedback and rounds must be rejected even before close
    await recordFeedback(
      created.sessionId,
      {
        roundNumber: 3,
        intent: 'approve',
        slideComments: [],
        decisionResponses: [
          { decisionId: 'session-storage', selectedOptionId: 'xdg-state', conviction: 'locked' },
        ],
        assumptionChallenges: [],
      },
      tempHome,
    );
    await expect(
      recordFeedback(
        created.sessionId,
        {
          roundNumber: 3,
          intent: 'iterate',
          slideComments: [],
          decisionResponses: [],
          assumptionChallenges: [],
        },
        tempHome,
      ),
    ).rejects.toThrow(ValidationError);

    // After close, edits remain blocked
    await closeSession(created.sessionId, 'Done', tempHome);
    await expect(addRound(created.sessionId, makeRoundTwoDeltaDraft(), tempHome)).rejects.toThrow(
      ValidationError,
    );
  });

  test('serializes concurrent stale-lock reclamation without losing submissions', async () => {
    const created = await createSession({
      title: 'Stale lock recovery',
      workspacePath: '/tmp/repo',
      homeDir: tempHome,
    });
    await addRound(created.sessionId, makeRoundOneDraft(), tempHome);

    // Plant an expired lock owned by a dead PID
    const paths = getSessionPaths(created.sessionId, tempHome);
    const lockPath = path.join(paths.sessionDir, '.lock');
    await fs.writeFile(lockPath, '999999:deadlocktoken', { encoding: 'utf8', mode: 0o600 });
    const past = new Date(Date.now() - 60_000);
    await fs.utimes(lockPath, past, past);

    const count = 20;
    await Promise.all(
      Array.from({ length: count }, (_, idx) =>
        recordFeedback(
          created.sessionId,
          {
            roundNumber: 1,
            intent: 'iterate',
            overallNote: `Submission ${idx}`,
            slideComments: [],
            decisionResponses: [],
            assumptionChallenges: [],
          },
          tempHome,
        ),
      ),
    );

    const finalState = await loadSession(created.sessionId, tempHome);
    expect(finalState.submissions).toHaveLength(count);
  });

  test('writeTextAtomic preserves existing file permissions and applies umask for new files', async () => {
    const privateFile = path.join(tempHome, 'private-ledger.md');
    await fs.writeFile(privateFile, 'initial', { encoding: 'utf8', mode: 0o600 });
    await fs.chmod(privateFile, 0o600);

    // Replacing an existing 0600 file with default 0644 request must keep 0600
    await writeTextAtomic(privateFile, 'updated', 0o644);
    const privateStat = await fs.stat(privateFile);
    expect(privateStat.mode & 0o777).toBe(0o600);

    // Creating a brand-new file applies the requested mode masked by the process umask
    const refFile = path.join(tempHome, 'ref-ledger.md');
    await fs.writeFile(refFile, 'ref', { encoding: 'utf8', mode: 0o644 });
    const refStat = await fs.stat(refFile);

    const newFile = path.join(tempHome, 'new-ledger.md');
    await writeTextAtomic(newFile, 'fresh', 0o644);
    const newStat = await fs.stat(newFile);
    expect(newStat.mode & 0o777).toBe(refStat.mode & 0o777);
  });
});
