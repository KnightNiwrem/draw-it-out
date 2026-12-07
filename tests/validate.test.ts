import { describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA_VERSION, type SessionState } from '../src/types.ts';
import {
  parseServerMetadata,
  ValidationError,
  validateFeedbackInput,
  validateRoundDraft,
  validateSessionId,
  validateSessionState,
} from '../src/validate.ts';
import { makeRoundOneDraft } from './fixtures.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('SKILL.md frontmatter validity', () => {
  test('root SKILL.md and local skill files have valid YAML frontmatter', async () => {
    for (const relPath of ['SKILL.md', '.agents/skills/code-quality/SKILL.md']) {
      const content = await fs.readFile(path.join(REPO_ROOT, relPath), 'utf8');
      const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
      expect(match?.[1]).toBeDefined();
      const parsed = Bun.YAML.parse(match?.[1] ?? '') as Record<string, unknown>;
      expect(typeof parsed.name).toBe('string');
      expect((parsed.name as string).trim().length).toBeGreaterThan(0);
      expect(typeof parsed.description).toBe('string');
      expect((parsed.description as string).trim().length).toBeGreaterThan(0);
    }
  });
});

describe('validateSessionId', () => {
  test('accepts safe lowercase slugs', () => {
    expect(validateSessionId('20261204-auth-refactor-a1b2')).toBe('20261204-auth-refactor-a1b2');
  });

  test('rejects path traversal and uppercase characters', () => {
    expect(() => validateSessionId('../etc/passwd')).toThrow(ValidationError);
    expect(() => validateSessionId('Session_Upper')).toThrow(ValidationError);
    expect(() => validateSessionId('')).toThrow(ValidationError);
  });
});

describe('validateRoundDraft', () => {
  test('accepts a rich Round 1 draft containing all slide kinds and visual types', () => {
    const validated = validateRoundDraft(makeRoundOneDraft());
    expect(validated.kind).toBe('initial');
    expect(validated.slides).toHaveLength(4);
  });

  test('reports actionable hint when singular visual field is used instead of visuals', () => {
    const broken = {
      kind: 'initial',
      title: 'Broken visual key',
      slides: [
        {
          id: 's1',
          kind: 'context',
          title: 'Findings',
          summary: 'Summary',
          visual: { kind: 'code', code: 'const x = 1;' },
          findings: [{ label: 'One', detail: 'Detail' }],
        },
      ],
    };

    try {
      validateRoundDraft(broken);
      throw new Error('Expected ValidationError');
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).issues.join('\n')).toContain('use round.slides[0].visuals');
    }
  });

  test('rejects flow edges and sequence steps referencing unknown IDs', () => {
    const broken = {
      kind: 'initial',
      title: 'Broken refs',
      slides: [
        {
          id: 's1',
          kind: 'mental-model',
          title: 'Flow',
          summary: 'Summary',
          proposedFlow: ['Step 1'],
          visuals: [
            {
              kind: 'flow',
              nodes: [{ id: 'a', label: 'Node A' }],
              edges: [{ from: 'a', to: 'missing-node' }],
            },
            {
              kind: 'sequence',
              participants: [
                { id: 'p1', label: 'P1' },
                { id: 'p2', label: 'P2' },
              ],
              steps: [{ from: 'p1', to: 'ghost', label: 'call' }],
            },
          ],
        },
      ],
    };

    try {
      validateRoundDraft(broken);
      throw new Error('Expected ValidationError');
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      const joined = (error as ValidationError).issues.join('\n');
      expect(joined).toContain('unknown node "missing-node"');
      expect(joined).toContain('unknown participant "ghost"');
    }
  });

  test('rejects mismatched recommendedOptionId and duplicate slide IDs', () => {
    const draft = makeRoundOneDraft();
    const decisionSlide = draft.slides[2];
    if (decisionSlide?.kind !== 'decision') {
      throw new Error('Fixture shape mismatch');
    }
    const broken = {
      ...draft,
      slides: [
        draft.slides[0],
        { ...draft.slides[1], id: draft.slides[0]?.id },
        {
          ...decisionSlide,
          decision: {
            ...decisionSlide.decision,
            recommendedOptionId: 'nonexistent-option',
          },
        },
      ],
    };

    try {
      validateRoundDraft(broken);
      throw new Error('Expected ValidationError');
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      const joined = (error as ValidationError).issues.join('\n');
      expect(joined).toContain('duplicated within the round');
      expect(joined).toContain('does not match any option id');
    }
  });
});

describe('validateFeedbackInput', () => {
  const sampleSession: SessionState = {
    schemaVersion: SCHEMA_VERSION,
    sessionId: '20261204-test-abcd',
    title: 'Test',
    workspacePath: '/tmp/repo',
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
    phase: 'awaiting-feedback',
    rounds: [
      {
        roundNumber: 1,
        kind: 'initial',
        title: 'Round 1',
        publishedAt: '2026-12-04T00:00:00.000Z',
        slides: [
          {
            id: 'decision-storage',
            kind: 'decision',
            title: 'Storage',
            summary: 'Pick storage',
            decisionId: 'session-storage',
          },
        ],
      },
    ],
    decisions: {
      'session-storage': {
        id: 'session-storage',
        title: 'Storage',
        question: 'Where?',
        whyAsking: 'Hard to move',
        doorType: 'one-way',
        recommendedOptionId: 'home-dir',
        recommendationRationale: 'Clean',
        introducedInRound: 1,
        lastUpdatedRound: 1,
        options: [
          { id: 'home-dir', label: 'Home', summary: 'Outside', tradeoffs: [] },
          { id: 'repo-local', label: 'Repo', summary: 'Inside', tradeoffs: [] },
        ],
      },
    },
    assumptions: {
      'idle-timeout': {
        id: 'idle-timeout',
        statement: '30m timeout',
        rationale: 'Clean',
        status: 'accepted',
        introducedInRound: 1,
      },
    },
    submissions: [],
  };

  test('requires selectedOptionId or customDirection when conviction is locked or leaning', () => {
    expect(() =>
      validateFeedbackInput(
        {
          roundNumber: 1,
          intent: 'iterate',
          slideComments: [],
          decisionResponses: [{ decisionId: 'session-storage', conviction: 'locked' }],
          assumptionChallenges: [],
        },
        sampleSession,
      ),
    ).toThrow(ValidationError);
  });

  test('allows conviction open without selected option and accepts requestDeepDive without comment text', () => {
    const result = validateFeedbackInput(
      {
        roundNumber: 1,
        intent: 'iterate',
        slideComments: [{ slideId: 'decision-storage', requestDeepDive: true }],
        decisionResponses: [
          { decisionId: 'session-storage', conviction: 'open', note: 'Need spike' },
        ],
        assumptionChallenges: [{ assumptionId: 'idle-timeout', note: 'Make configurable' }],
      },
      sampleSession,
    );
    expect(result.slideComments[0]?.requestDeepDive).toBe(true);
    expect(result.decisionResponses[0]?.conviction).toBe('open');
  });

  test('rejects inherited Object.prototype keys as decision or assumption IDs', () => {
    expect(() =>
      validateFeedbackInput(
        {
          roundNumber: 1,
          intent: 'iterate',
          slideComments: [],
          decisionResponses: [{ decisionId: 'constructor', conviction: 'open' }],
          assumptionChallenges: [],
        },
        sampleSession,
      ),
    ).toThrow(ValidationError);

    expect(() =>
      validateFeedbackInput(
        {
          roundNumber: 1,
          intent: 'iterate',
          slideComments: [],
          decisionResponses: [],
          assumptionChallenges: [{ assumptionId: 'toString', note: 'invalid' }],
        },
        sampleSession,
      ),
    ).toThrow(ValidationError);
  });

  test('rejects feedback targeting an older round after a delta round exists', () => {
    const twoRoundSession: SessionState = {
      ...sampleSession,
      rounds: [
        ...sampleSession.rounds,
        {
          roundNumber: 2,
          kind: 'delta',
          title: 'Round 2',
          publishedAt: '2026-12-04T01:00:00.000Z',
          slides: [
            {
              id: 'delta-summary',
              kind: 'mental-model',
              title: 'Updated',
              summary: 'Updated',
              proposedFlow: ['Step 1'],
            },
          ],
        },
      ],
    };

    expect(() =>
      validateFeedbackInput(
        {
          roundNumber: 1,
          intent: 'approve',
          slideComments: [],
          decisionResponses: [],
          assumptionChallenges: [],
        },
        twoRoundSession,
      ),
    ).toThrow(ValidationError);
  });

  test('validates persisted session phase and server metadata boundaries', () => {
    expect(() => validateSessionState({ ...sampleSession, phase: 'bogus' })).toThrow(
      ValidationError,
    );
    const validMeta = {
      sessionId: '20261204-test-abcd',
      pid: 1234,
      port: 4321,
      token: 'abc',
      url: 'http://127.0.0.1:4321/?token=abc',
      startedAt: '2026-12-04T00:00:00.000Z',
    };
    expect(parseServerMetadata(validMeta)?.port).toBe(4321);
    expect(
      parseServerMetadata({ ...validMeta, port: 80, url: 'http://127.0.0.1:80/?token=abc' })?.port,
    ).toBe(80);
    expect(parseServerMetadata({ sessionId: 'bad id', pid: 123 })).toBeUndefined();
    expect(parseServerMetadata({ ...validMeta, pid: 0 })).toBeUndefined();
    expect(parseServerMetadata({ ...validMeta, port: 0 })).toBeUndefined();
    expect(parseServerMetadata({ ...validMeta, port: 65536 })).toBeUndefined();
    expect(parseServerMetadata({ ...validMeta, url: 'https://evil.example/' })).toBeUndefined();
    expect(
      parseServerMetadata({ ...validMeta, url: 'http://127.0.0.1:9999/?token=abc' }),
    ).toBeUndefined();
  });
});
