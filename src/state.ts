import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type AssumptionRecord,
  type DecisionDraft,
  type DecisionOption,
  type DecisionRecord,
  type DecisionResolution,
  type FeedbackSubmission,
  getHighStakesTensions,
  isSessionClosed,
  type Round,
  SCHEMA_VERSION,
  type ServerMetadata,
  type SessionEvent,
  type SessionState,
  type Slide,
  type SlideDraft,
} from './types.ts';
import {
  parseServerMetadata,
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

const LOCK_RETRY_MS = 20;
const LOCK_TIMEOUT_MS = 5000;
const STALE_LOCK_MS = 15_000;

function createSessionId(title: string, now: Date): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const suffix = crypto.randomBytes(4).toString('hex');
  return `${yyyy}${mm}${dd}-${slugifyTitle(title)}-${suffix}`;
}

export async function writeTextAtomic(
  targetPath: string,
  content: string,
  mode = 0o600,
): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true, mode: mode === 0o600 ? 0o700 : 0o755 });
  const existingMode = await fs
    .stat(targetPath)
    .then((stat) => stat.mode & 0o777)
    .catch(() => undefined);
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    if (existingMode !== undefined) {
      await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
      if (existingMode !== 0o600) {
        await fs.chmod(tmpPath, existingMode);
      }
    } else {
      await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode });
    }
    await fs.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

async function writeJsonAtomic(targetPath: string, data: unknown): Promise<void> {
  await writeTextAtomic(targetPath, `${JSON.stringify(data, null, 2)}\n`, 0o600);
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function isStaleDeadLock(lockPath: string): Promise<boolean> {
  const stat = await fs.stat(lockPath);
  if (Date.now() - stat.mtimeMs <= STALE_LOCK_MS) {
    return false;
  }
  const content = await fs.readFile(lockPath, 'utf8');
  const pid = Number(content.split(':')[0]);
  return !(Number.isInteger(pid) && pid > 0 && isProcessAlive(pid));
}

async function tryBreakStaleLock(lockPath: string): Promise<boolean> {
  try {
    if (!(await isStaleDeadLock(lockPath))) {
      return false;
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }

  const reclaimPath = `${lockPath}.reclaim`;
  try {
    const handle = await fs.open(reclaimPath, 'wx', 0o600);
    await handle.close();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const stat = await fs.stat(reclaimPath).catch(() => undefined);
      if (stat && Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
        await fs.unlink(reclaimPath).catch(() => {});
      }
    }
    return false;
  }

  try {
    if (!(await isStaleDeadLock(lockPath))) {
      return false;
    }
    await fs.unlink(lockPath);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  } finally {
    await fs.unlink(reclaimPath).catch(() => {});
  }
}

async function withSessionLock<T>(
  sessionId: string,
  homeDir: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const paths = getSessionPaths(sessionId, homeDir);
  const lockPath = path.join(paths.sessionDir, '.lock');
  const ownerToken = `${process.pid}:${crypto.randomBytes(6).toString('hex')}`;
  const tmpLockPath = `${lockPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;

  try {
    await fs.writeFile(tmpLockPath, ownerToken, { encoding: 'utf8', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Session "${sessionId}" not found in ${paths.rootDir}`);
    }
    throw error;
  }

  try {
    while (true) {
      try {
        await fs.link(tmpLockPath, lockPath);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          throw new Error(`Session "${sessionId}" not found in ${paths.rootDir}`);
        }
        if (code !== 'EEXIST') {
          throw error;
        }
        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for lock on session "${sessionId}"`);
        }
        const brokeStale = await tryBreakStaleLock(lockPath);
        if (!brokeStale) {
          await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
        }
      }
    }
  } finally {
    await fs.unlink(tmpLockPath).catch(() => {});
  }

  try {
    return await fn();
  } finally {
    try {
      const currentOwner = await fs.readFile(lockPath, 'utf8');
      if (currentOwner === ownerToken) {
        await fs.unlink(lockPath);
      }
    } catch {
      // Lock was already removed.
    }
  }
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
  const rootDir = path.join(resolveHomeDir(options.homeDir), 'sessions');
  await fs.mkdir(rootDir, { recursive: true, mode: 0o700 });

  let sessionId = '';
  let paths: SessionPaths | undefined;
  for (let attempt = 0; attempt < 5; attempt++) {
    sessionId = createSessionId(title, now);
    const candidate = getSessionPaths(sessionId, options.homeDir);
    try {
      await fs.mkdir(candidate.sessionDir, { mode: 0o700 });
      paths = candidate;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }
  }
  if (!paths) {
    throw new Error('Failed to allocate a unique session ID');
  }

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

function optionsMatch(left: DecisionOption, right: DecisionOption): boolean {
  return (
    left.label === right.label &&
    left.summary === right.summary &&
    left.tradeoffs.length === right.tradeoffs.length &&
    left.tradeoffs.every((item, idx) => item === right.tradeoffs[idx])
  );
}

function reconcileDecisionResolution(
  existing: DecisionRecord | undefined,
  next: DecisionDraft,
): DecisionResolution | undefined {
  if (!existing) {
    return undefined;
  }
  const prior = existing.resolution;
  if (!prior?.selectedOptionId) {
    return prior;
  }

  const nextOption = next.options.find((opt) => opt.id === prior.selectedOptionId);
  const prevOption = existing.options.find((opt) => opt.id === prior.selectedOptionId);
  const optionChangedOrRemoved =
    !nextOption || !prevOption || !optionsMatch(prevOption, nextOption);

  if (!optionChangedOrRemoved) {
    return prior;
  }
  if (!prior.customDirection) {
    return undefined;
  }
  return {
    ...prior,
    selectedOptionId: undefined,
    conviction: prior.conviction === 'locked' ? 'leaning' : prior.conviction,
  };
}

interface PendingPromotion {
  readonly assumptionId: string;
  readonly decisionId: string;
}

function applyRoundSlides(
  slideDrafts: readonly SlideDraft[],
  roundNumber: number,
  decisions: Record<string, DecisionRecord>,
  assumptions: Record<string, AssumptionRecord>,
): { readonly slides: Slide[]; readonly pendingPromotions: PendingPromotion[] } {
  const slides: Slide[] = [];
  const pendingPromotions: PendingPromotion[] = [];

  for (const slideDraft of slideDrafts) {
    if (slideDraft.kind === 'decision') {
      const existing = Object.hasOwn(decisions, slideDraft.decision.id)
        ? decisions[slideDraft.decision.id]
        : undefined;
      const nextDecision: DecisionRecord = {
        ...slideDraft.decision,
        introducedInRound: existing?.introducedInRound ?? roundNumber,
        lastUpdatedRound: roundNumber,
        resolution: reconcileDecisionResolution(existing, slideDraft.decision),
      };
      decisions[nextDecision.id] = nextDecision;

      if (nextDecision.promotedFromAssumptionId) {
        pendingPromotions.push({
          assumptionId: nextDecision.promotedFromAssumptionId,
          decisionId: nextDecision.id,
        });
      }

      const { decision: _ignored, ...baseFields } = slideDraft;
      slides.push({ ...baseFields, kind: 'decision', decisionId: nextDecision.id });
    } else if (slideDraft.kind === 'assumptions') {
      const ids: string[] = [];
      for (const assumptionDraft of slideDraft.assumptions) {
        const existing = Object.hasOwn(assumptions, assumptionDraft.id)
          ? assumptions[assumptionDraft.id]
          : undefined;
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
      slides.push({ ...baseFields, kind: 'assumptions', assumptionIds: ids });
    } else {
      slides.push(slideDraft);
    }
  }

  return { slides, pendingPromotions };
}

function applyPendingPromotions(
  pendingPromotions: readonly PendingPromotion[],
  assumptions: Record<string, AssumptionRecord>,
): void {
  for (const promotion of pendingPromotions) {
    const promotedSource = Object.hasOwn(assumptions, promotion.assumptionId)
      ? assumptions[promotion.assumptionId]
      : undefined;
    if (!promotedSource) {
      throw new ValidationError([
        `decision "${promotion.decisionId}" references unknown promotedFromAssumptionId "${promotion.assumptionId}"`,
      ]);
    }
    assumptions[promotedSource.id] = {
      ...promotedSource,
      status: 'promoted',
      promotedDecisionId: promotion.decisionId,
    };
  }
}

export async function addRound(
  sessionId: string,
  rawDraft: unknown,
  homeDir?: string,
): Promise<{ readonly session: SessionState; readonly round: Round }> {
  const draft = validateRoundDraft(rawDraft);
  return withSessionLock(sessionId, homeDir, async () => {
    const current = await loadSession(sessionId, homeDir);

    if (isSessionClosed(current)) {
      throw new ValidationError(['Cannot add a round to a closed session']);
    }
    if (current.phase === 'approved') {
      throw new ValidationError(['Cannot add a round to an approved session']);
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
    const { slides, pendingPromotions } = applyRoundSlides(
      draft.slides,
      roundNumber,
      decisions,
      assumptions,
    );
    applyPendingPromotions(pendingPromotions, assumptions);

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
  });
}

export async function recordFeedback(
  sessionId: string,
  rawFeedback: unknown,
  homeDir?: string,
): Promise<{ readonly session: SessionState; readonly submission: FeedbackSubmission }> {
  return withSessionLock(sessionId, homeDir, async () => {
    const current = await loadSession(sessionId, homeDir);
    if (isSessionClosed(current)) {
      throw new ValidationError(['Cannot submit feedback to a closed session']);
    }
    if (current.phase === 'approved') {
      throw new ValidationError(['Cannot submit feedback to an already approved session']);
    }

    const input = validateFeedbackInput(rawFeedback, current);
    const nowIso = new Date().toISOString();
    const submissionId = `sub-${crypto.randomBytes(4).toString('hex')}`;

    const decisions: Record<string, DecisionRecord> = { ...current.decisions };
    for (const response of input.decisionResponses) {
      const existing = Object.hasOwn(decisions, response.decisionId)
        ? decisions[response.decisionId]
        : undefined;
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
      const existing = Object.hasOwn(assumptions, challenge.assumptionId)
        ? assumptions[challenge.assumptionId]
        : undefined;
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
  });
}

export async function popUnacknowledgedSubmission(
  sessionId: string,
  homeDir?: string,
): Promise<FeedbackSubmission | undefined> {
  return withSessionLock(sessionId, homeDir, async () => {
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
  });
}

export async function markLedgerExported(
  sessionId: string,
  outputPath: string,
  homeDir?: string,
): Promise<SessionState> {
  return withSessionLock(sessionId, homeDir, async () => {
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
  });
}

export async function closeSession(
  sessionId: string,
  reason: string,
  homeDir?: string,
): Promise<SessionState> {
  return withSessionLock(sessionId, homeDir, async () => {
    const current = await loadSession(sessionId, homeDir);
    const nowIso = new Date().toISOString();
    const nextState: SessionState = {
      ...current,
      updatedAt: nowIso,
      closedAt: current.closedAt ?? nowIso,
      phase: current.phase === 'approved' ? 'approved' : 'closed',
    };
    const paths = getSessionPaths(sessionId, homeDir);
    await writeJsonAtomic(paths.statePath, nextState);
    await appendEvent(paths.eventsPath, { type: 'session_closed', at: nowIso, reason });
    return nextState;
  });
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
    return parseServerMetadata(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

export async function clearServerMetadata(
  sessionId: string,
  homeDir?: string,
  expectedPid?: number,
): Promise<void> {
  const paths = getSessionPaths(sessionId, homeDir);
  if (expectedPid !== undefined) {
    const current = await readServerMetadata(sessionId, homeDir);
    if (current && current.pid !== expectedPid) {
      return;
    }
  }
  try {
    await fs.unlink(paths.serverPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}
