import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type AssumptionRecord,
  type DecisionRecord,
  type FeedbackSubmission,
  getHighStakesTensions,
  type Round,
  SCHEMA_VERSION,
  type ServerMetadata,
  type SessionEvent,
  type SessionState,
  type Slide,
} from './types.ts';
import {
  ValidationError,
  validateFeedbackInput,
  validateRoundDraft,
  validateSessionId,
  validateSessionState,
} from './validate.ts';

export interface SessionPaths {
  readonly rootDir: string;
  readonly sessionDir: string;
  readonly statePath: string;
  readonly eventsPath: string;
  readonly serverPath: string;
}

export interface SessionSummary {
  readonly sessionId: string;
  readonly title: string;
  readonly workspacePath: string;
  readonly phase: SessionState['phase'];
  readonly roundCount: number;
  readonly decisionCount: number;
  readonly lockedCount: number;
  readonly leaningCount: number;
  readonly openCount: number;
  readonly highStakesTensionIds: readonly string[];
  readonly unacknowledgedFeedbackCount: number;
  readonly updatedAt: string;
}

function resolveHomeDir(homeDir?: string): string {
  if (homeDir && homeDir.trim().length > 0) {
    return path.resolve(homeDir);
  }
  const envHome = process.env.DRAW_IT_OUT_HOME;
  if (envHome && envHome.trim().length > 0) {
    return path.resolve(envHome);
  }
  return path.join(os.homedir(), '.draw-it-out');
}

export function getSessionPaths(sessionId: string, homeDir?: string): SessionPaths {
  const safeId = validateSessionId(sessionId);
  const rootDir = path.join(resolveHomeDir(homeDir), 'sessions');
  const sessionDir = path.join(rootDir, safeId);
  return {
    rootDir,
    sessionDir,
    statePath: path.join(sessionDir, 'state.json'),
    eventsPath: path.join(sessionDir, 'events.jsonl'),
    serverPath: path.join(sessionDir, 'server.json'),
  };
}

function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return slug.length > 0 ? slug : 'session';
}

function createSessionId(title: string, now: Date): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const suffix = crypto.randomBytes(2).toString('hex');
  return `${yyyy}${mm}${dd}-${slugifyTitle(title)}-${suffix}`;
}

async function writeJsonAtomic(targetPath: string, data: unknown): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  await fs.writeFile(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmpPath, targetPath);
}

async function appendEvent(eventsPath: string, event: SessionEvent): Promise<void> {
  await fs.mkdir(path.dirname(eventsPath), { recursive: true });
  await fs.appendFile(eventsPath, `${JSON.stringify(event)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export async function createSession(options: {
  readonly title: string;
  readonly workspacePath: string;
  readonly homeDir?: string;
}): Promise<SessionState> {
  const title = options.title.trim();
  if (title.length === 0) {
    throw new ValidationError(['title must be a non-empty string']);
  }
  const workspacePath = path.resolve(options.workspacePath);
  const now = new Date();
  const nowIso = now.toISOString();
  const sessionId = createSessionId(title, now);
  const paths = getSessionPaths(sessionId, options.homeDir);

  const state: SessionState = {
    schemaVersion: SCHEMA_VERSION,
    sessionId,
    title,
    workspacePath,
    createdAt: nowIso,
    updatedAt: nowIso,
    phase: 'discovering',
    rounds: [],
    decisions: {},
    assumptions: {},
    submissions: [],
  };

  await fs.mkdir(paths.sessionDir, { recursive: true, mode: 0o700 });
  await writeJsonAtomic(paths.statePath, state);
  await appendEvent(paths.eventsPath, { type: 'session_created', at: nowIso, title });
  return state;
}

export async function loadSession(sessionId: string, homeDir?: string): Promise<SessionState> {
  const paths = getSessionPaths(sessionId, homeDir);
  let raw: string;
  try {
    raw = await fs.readFile(paths.statePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Session "${sessionId}" not found in ${paths.rootDir}`);
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Session "${sessionId}" has corrupted state.json`);
  }
  return validateSessionState(parsed);
}

export async function listSessions(homeDir?: string): Promise<readonly SessionSummary[]> {
  const rootDir = path.join(resolveHomeDir(homeDir), 'sessions');
  let entries: string[];
  try {
    entries = await fs.readdir(rootDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }

  const summaries: SessionSummary[] = [];
  for (const entry of entries) {
    try {
      const state = await loadSession(entry, homeDir);
      summaries.push(summarizeSession(state));
    } catch {
      // Ignore stray or incomplete directories.
    }
  }

  summaries.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return summaries;
}

export function summarizeSession(session: SessionState): SessionSummary {
  const decisions = Object.values(session.decisions);
  let lockedCount = 0;
  let leaningCount = 0;
  let openCount = 0;
  for (const decision of decisions) {
    const conviction = decision.resolution?.conviction ?? 'open';
    if (conviction === 'locked') {
      lockedCount++;
    } else if (conviction === 'leaning') {
      leaningCount++;
    } else {
      openCount++;
    }
  }
  const highStakesTensionIds = getHighStakesTensions(session).map((decision) => decision.id);
  const unacknowledgedFeedbackCount = session.submissions.filter(
    (submission) => !submission.acknowledgedAt,
  ).length;

  return {
    sessionId: session.sessionId,
    title: session.title,
    workspacePath: session.workspacePath,
    phase: session.phase,
    roundCount: session.rounds.length,
    decisionCount: decisions.length,
    lockedCount,
    leaningCount,
    openCount,
    highStakesTensionIds,
    unacknowledgedFeedbackCount,
    updatedAt: session.updatedAt,
  };
}

export async function addRound(
  sessionId: string,
  rawDraft: unknown,
  homeDir?: string,
): Promise<{ readonly session: SessionState; readonly round: Round }> {
  const draft = validateRoundDraft(rawDraft);
  const current = await loadSession(sessionId, homeDir);

  if (current.phase === 'closed') {
    throw new ValidationError(['Cannot add a round to a closed session']);
  }
  if (current.rounds.length === 0 && draft.kind !== 'initial') {
    throw new ValidationError(['First round must have kind "initial"']);
  }
  if (current.rounds.length > 0 && draft.kind !== 'delta') {
    throw new ValidationError(['Subsequent rounds must have kind "delta"']);
  }

  const roundNumber = current.rounds.length + 1;
  const nowIso = new Date().toISOString();

  const decisions: Record<string, DecisionRecord> = { ...current.decisions };
  const assumptions: Record<string, AssumptionRecord> = { ...current.assumptions };
  const slides: Slide[] = [];

  for (const slideDraft of draft.slides) {
    if (slideDraft.kind === 'decision') {
      const existing = decisions[slideDraft.decision.id];
      const nextDecision: DecisionRecord = {
        ...slideDraft.decision,
        introducedInRound: existing?.introducedInRound ?? roundNumber,
        lastUpdatedRound: roundNumber,
        resolution: existing?.resolution,
      };
      decisions[nextDecision.id] = nextDecision;

      if (nextDecision.promotedFromAssumptionId) {
        const promotedSource = assumptions[nextDecision.promotedFromAssumptionId];
        if (promotedSource) {
          assumptions[promotedSource.id] = {
            ...promotedSource,
            status: 'promoted',
            promotedDecisionId: nextDecision.id,
          };
        }
      }

      const { decision: _ignored, ...baseFields } = slideDraft;
      slides.push({
        ...baseFields,
        kind: 'decision',
        decisionId: nextDecision.id,
      });
    } else if (slideDraft.kind === 'assumptions') {
      const ids: string[] = [];
      for (const assumptionDraft of slideDraft.assumptions) {
        const existing = assumptions[assumptionDraft.id];
        assumptions[assumptionDraft.id] = {
          id: assumptionDraft.id,
          statement: assumptionDraft.statement,
          rationale: assumptionDraft.rationale,
          status: existing?.status ?? 'accepted',
          introducedInRound: existing?.introducedInRound ?? roundNumber,
          challengeNote: existing?.challengeNote,
          promotedDecisionId: existing?.promotedDecisionId,
        };
        ids.push(assumptionDraft.id);
      }

      const { assumptions: _ignored, ...baseFields } = slideDraft;
      slides.push({
        ...baseFields,
        kind: 'assumptions',
        assumptionIds: ids,
      });
    } else {
      slides.push(slideDraft);
    }
  }

  const round: Round = {
    roundNumber,
    kind: draft.kind,
    title: draft.title,
    deltaSummary: draft.deltaSummary,
    slides,
    publishedAt: nowIso,
  };

  const nextState: SessionState = {
    ...current,
    updatedAt: nowIso,
    phase: 'awaiting-feedback',
    rounds: [...current.rounds, round],
    decisions,
    assumptions,
  };

  const paths = getSessionPaths(sessionId, homeDir);
  await writeJsonAtomic(paths.statePath, nextState);
  await appendEvent(paths.eventsPath, { type: 'round_published', at: nowIso, roundNumber });
  return { session: nextState, round };
}

export async function recordFeedback(
  sessionId: string,
  rawFeedback: unknown,
  homeDir?: string,
): Promise<{ readonly session: SessionState; readonly submission: FeedbackSubmission }> {
  const current = await loadSession(sessionId, homeDir);
  if (current.phase === 'closed') {
    throw new ValidationError(['Cannot submit feedback to a closed session']);
  }

  const input = validateFeedbackInput(rawFeedback, current);
  const nowIso = new Date().toISOString();
  const submissionId = `sub-${crypto.randomBytes(4).toString('hex')}`;

  const decisions: Record<string, DecisionRecord> = { ...current.decisions };
  for (const response of input.decisionResponses) {
    const existing = decisions[response.decisionId];
    if (!existing) {
      continue;
    }
    decisions[response.decisionId] = {
      ...existing,
      resolution: {
        selectedOptionId: response.selectedOptionId,
        customDirection: response.customDirection,
        conviction: response.conviction,
        note: response.note,
        decidedInRound: input.roundNumber,
        decidedAt: nowIso,
      },
    };
  }

  const assumptions: Record<string, AssumptionRecord> = { ...current.assumptions };
  for (const challenge of input.assumptionChallenges) {
    const existing = assumptions[challenge.assumptionId];
    if (!existing) {
      continue;
    }
    assumptions[challenge.assumptionId] = {
      ...existing,
      status: 'challenged',
      challengeNote: challenge.note,
    };
  }

  const submission: FeedbackSubmission = {
    ...input,
    submissionId,
    submittedAt: nowIso,
  };

  const nextState: SessionState = {
    ...current,
    updatedAt: nowIso,
    phase: input.intent === 'approve' ? 'approved' : 'revising',
    decisions,
    assumptions,
    submissions: [...current.submissions, submission],
  };

  const paths = getSessionPaths(sessionId, homeDir);
  await writeJsonAtomic(paths.statePath, nextState);
  await appendEvent(paths.eventsPath, {
    type: 'feedback_submitted',
    at: nowIso,
    submissionId,
    roundNumber: input.roundNumber,
    intent: input.intent,
  });
  return { session: nextState, submission };
}

export async function popUnacknowledgedSubmission(
  sessionId: string,
  homeDir?: string,
): Promise<FeedbackSubmission | undefined> {
  const current = await loadSession(sessionId, homeDir);
  const index = current.submissions.findIndex((item) => !item.acknowledgedAt);
  if (index === -1) {
    return undefined;
  }

  const nowIso = new Date().toISOString();
  const target = current.submissions[index];
  if (!target) {
    return undefined;
  }
  const acknowledged: FeedbackSubmission = {
    ...target,
    acknowledgedAt: nowIso,
  };

  const nextSubmissions = current.submissions.map((item, idx) =>
    idx === index ? acknowledged : item,
  );
  const nextState: SessionState = {
    ...current,
    updatedAt: nowIso,
    submissions: nextSubmissions,
  };

  const paths = getSessionPaths(sessionId, homeDir);
  await writeJsonAtomic(paths.statePath, nextState);
  await appendEvent(paths.eventsPath, {
    type: 'feedback_acknowledged',
    at: nowIso,
    submissionId: acknowledged.submissionId,
  });
  return acknowledged;
}

export async function markLedgerExported(
  sessionId: string,
  outputPath: string,
  homeDir?: string,
): Promise<SessionState> {
  const current = await loadSession(sessionId, homeDir);
  const nowIso = new Date().toISOString();
  const resolvedPath = path.resolve(outputPath);
  const nextState: SessionState = {
    ...current,
    updatedAt: nowIso,
    exportedLedgerPath: resolvedPath,
  };
  const paths = getSessionPaths(sessionId, homeDir);
  await writeJsonAtomic(paths.statePath, nextState);
  await appendEvent(paths.eventsPath, {
    type: 'ledger_exported',
    at: nowIso,
    path: resolvedPath,
  });
  return nextState;
}

export async function closeSession(
  sessionId: string,
  reason: string,
  homeDir?: string,
): Promise<SessionState> {
  const current = await loadSession(sessionId, homeDir);
  const nowIso = new Date().toISOString();
  const nextState: SessionState = {
    ...current,
    updatedAt: nowIso,
    phase: current.phase === 'approved' ? 'approved' : 'closed',
  };
  const paths = getSessionPaths(sessionId, homeDir);
  await writeJsonAtomic(paths.statePath, nextState);
  await appendEvent(paths.eventsPath, { type: 'session_closed', at: nowIso, reason });
  return nextState;
}

export async function writeServerMetadata(
  metadata: ServerMetadata,
  homeDir?: string,
): Promise<void> {
  const paths = getSessionPaths(metadata.sessionId, homeDir);
  await writeJsonAtomic(paths.serverPath, metadata);
}

export async function readServerMetadata(
  sessionId: string,
  homeDir?: string,
): Promise<ServerMetadata | undefined> {
  const paths = getSessionPaths(sessionId, homeDir);
  try {
    const raw = await fs.readFile(paths.serverPath, 'utf8');
    return JSON.parse(raw) as ServerMetadata;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    return undefined;
  }
}

export async function clearServerMetadata(sessionId: string, homeDir?: string): Promise<void> {
  const paths = getSessionPaths(sessionId, homeDir);
  try {
    await fs.unlink(paths.serverPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}
