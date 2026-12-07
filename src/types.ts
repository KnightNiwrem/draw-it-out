export const SCHEMA_VERSION = 1 as const;

export type DoorType = 'one-way' | 'two-way';

/**
 * User's stated firmness on a decision:
 * - locked: invariant; downstream agents must not deviate without explicit approval.
 * - leaning: working default; follow by default, pause and ask if implementation hits friction.
 * - open: unresolved; isolate behind a seam or run a timeboxed spike before committing.
 */
export type ConvictionLevel = 'locked' | 'leaning' | 'open';

export type SessionPhase = 'discovering' | 'awaiting-feedback' | 'revising' | 'approved' | 'closed';

export type RoundKind = 'initial' | 'delta';

export type FeedbackIntent = 'iterate' | 'approve';

export type AssumptionStatus = 'accepted' | 'challenged' | 'promoted';

export type FlowDirection = 'LR' | 'TB';

export type NodeTone = 'neutral' | 'accent' | 'warning' | 'success' | 'muted';

export type EdgeStyle = 'solid' | 'dashed';

// --- Visual Toolkit (all offline, zero external CDN dependencies) ---

export interface FlowNode {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly tone?: NodeTone;
  readonly group?: string;
}

export interface FlowEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
  readonly style?: EdgeStyle;
}

export interface FlowDiagramVisual {
  readonly kind: 'flow';
  readonly title?: string;
  readonly caption?: string;
  readonly direction?: FlowDirection;
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
}

export interface SequenceParticipant {
  readonly id: string;
  readonly label: string;
}

export interface SequenceStep {
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly style?: EdgeStyle;
  readonly note?: string;
}

export interface SequenceDiagramVisual {
  readonly kind: 'sequence';
  readonly title?: string;
  readonly caption?: string;
  readonly participants: readonly SequenceParticipant[];
  readonly steps: readonly SequenceStep[];
}

export interface ComparisonColumn {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly pros: readonly string[];
  readonly cons: readonly string[];
  readonly recommended?: boolean;
}

export interface ComparisonVisual {
  readonly kind: 'comparison';
  readonly title?: string;
  readonly caption?: string;
  readonly columns: readonly ComparisonColumn[];
}

export interface CodeVisual {
  readonly kind: 'code';
  readonly title?: string;
  readonly caption?: string;
  readonly language?: string;
  readonly filePath?: string;
  readonly code: string;
}

export interface SvgVisual {
  readonly kind: 'svg';
  readonly title?: string;
  readonly caption?: string;
  readonly svg: string;
}

export interface HtmlVisual {
  readonly kind: 'html';
  readonly title?: string;
  readonly caption?: string;
  readonly html: string;
  readonly heightPx?: number;
}

export type SlideVisual =
  | FlowDiagramVisual
  | SequenceDiagramVisual
  | ComparisonVisual
  | CodeVisual
  | SvgVisual
  | HtmlVisual;

// --- Durable Ledger Entities (session-scoped, updated across rounds) ---

export interface DecisionOption {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly tradeoffs: readonly string[];
}

export interface DecisionResolution {
  readonly selectedOptionId?: string;
  readonly customDirection?: string;
  readonly conviction: ConvictionLevel;
  readonly note?: string;
  readonly decidedInRound: number;
  readonly decidedAt: string;
}

export interface DecisionRecord {
  readonly id: string;
  readonly title: string;
  readonly question: string;
  readonly whyAsking: string;
  readonly doorType: DoorType;
  readonly options: readonly DecisionOption[];
  readonly recommendedOptionId: string;
  readonly recommendationRationale: string;
  readonly introducedInRound: number;
  readonly lastUpdatedRound: number;
  readonly promotedFromAssumptionId?: string;
  readonly resolution?: DecisionResolution;
}

export interface AssumptionRecord {
  readonly id: string;
  readonly statement: string;
  readonly rationale: string;
  readonly status: AssumptionStatus;
  readonly introducedInRound: number;
  readonly challengeNote?: string;
  readonly promotedDecisionId?: string;
}

// --- Slides (round-scoped presentation artifacts) ---

export interface BaseSlide {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly visuals?: readonly SlideVisual[];
  /** Optional pre-authored detail for instant browser expansion without an agent round-trip. */
  readonly deepDiveMarkdown?: string;
}

export interface CodebaseFinding {
  readonly label: string;
  readonly detail: string;
  readonly fileRefs?: readonly string[];
}

export interface ContextSlide extends BaseSlide {
  readonly kind: 'context';
  readonly findings: readonly CodebaseFinding[];
}

export interface MentalModelSlide extends BaseSlide {
  readonly kind: 'mental-model';
  readonly proposedFlow: readonly string[];
  readonly changesFromPriorRound?: readonly string[];
}

export interface DecisionSlide extends BaseSlide {
  readonly kind: 'decision';
  /** References SessionState.decisions[decisionId]. */
  readonly decisionId: string;
}

export interface AssumptionsSlide extends BaseSlide {
  readonly kind: 'assumptions';
  /** References SessionState.assumptions[id]. */
  readonly assumptionIds: readonly string[];
}

export type Slide = ContextSlide | MentalModelSlide | DecisionSlide | AssumptionsSlide;

export interface Round {
  readonly roundNumber: number;
  readonly kind: RoundKind;
  readonly title: string;
  readonly deltaSummary?: string;
  readonly slides: readonly Slide[];
  readonly publishedAt: string;
}

// --- Agent Input Payloads (inline authoring; normalized into session ledger on ingest) ---

export interface DecisionDraft {
  readonly id: string;
  readonly title: string;
  readonly question: string;
  readonly whyAsking: string;
  readonly doorType: DoorType;
  readonly options: readonly DecisionOption[];
  readonly recommendedOptionId: string;
  readonly recommendationRationale: string;
  readonly promotedFromAssumptionId?: string;
}

export interface AssumptionDraft {
  readonly id: string;
  readonly statement: string;
  readonly rationale: string;
}

export interface DecisionSlideDraft extends BaseSlide {
  readonly kind: 'decision';
  readonly decision: DecisionDraft;
}

export interface AssumptionsSlideDraft extends BaseSlide {
  readonly kind: 'assumptions';
  readonly assumptions: readonly AssumptionDraft[];
}

export type SlideDraft =
  | ContextSlide
  | MentalModelSlide
  | DecisionSlideDraft
  | AssumptionsSlideDraft;

export interface RoundDraft {
  readonly kind: RoundKind;
  readonly title: string;
  readonly deltaSummary?: string;
  readonly slides: readonly SlideDraft[];
}

// --- Batched User Feedback ---

export interface SlideComment {
  readonly slideId: string;
  readonly comment: string;
  readonly requestDeepDive?: boolean;
}

export interface DecisionResponse {
  readonly decisionId: string;
  readonly selectedOptionId?: string;
  readonly customDirection?: string;
  readonly conviction: ConvictionLevel;
  readonly note?: string;
}

export interface AssumptionChallenge {
  readonly assumptionId: string;
  readonly note: string;
}

export interface FeedbackInput {
  readonly roundNumber: number;
  readonly intent: FeedbackIntent;
  readonly overallNote?: string;
  readonly slideComments: readonly SlideComment[];
  readonly decisionResponses: readonly DecisionResponse[];
  readonly assumptionChallenges: readonly AssumptionChallenge[];
}

export interface FeedbackSubmission extends FeedbackInput {
  readonly submissionId: string;
  readonly submittedAt: string;
  readonly acknowledgedAt?: string;
}

// --- Persisted Session State, Events & Server Metadata ---

export interface SessionState {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly sessionId: string;
  readonly title: string;
  readonly workspacePath: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly phase: SessionPhase;
  readonly rounds: readonly Round[];
  readonly decisions: Readonly<Record<string, DecisionRecord>>;
  readonly assumptions: Readonly<Record<string, AssumptionRecord>>;
  readonly submissions: readonly FeedbackSubmission[];
  readonly exportedLedgerPath?: string;
  readonly closedAt?: string;
}

export type SessionEvent =
  | { readonly type: 'session_created'; readonly at: string; readonly title: string }
  | { readonly type: 'round_published'; readonly at: string; readonly roundNumber: number }
  | {
      readonly type: 'feedback_submitted';
      readonly at: string;
      readonly submissionId: string;
      readonly roundNumber: number;
      readonly intent: FeedbackIntent;
    }
  | { readonly type: 'feedback_acknowledged'; readonly at: string; readonly submissionId: string }
  | { readonly type: 'ledger_exported'; readonly at: string; readonly path: string }
  | { readonly type: 'session_closed'; readonly at: string; readonly reason: string };

export interface ServerMetadata {
  readonly sessionId: string;
  readonly pid: number;
  readonly port: number;
  readonly token: string;
  readonly url: string;
  readonly startedAt: string;
}

// --- CLI / Wait Protocol ---

export type WaitOutcome =
  | { readonly status: 'feedback'; readonly submission: FeedbackSubmission }
  | { readonly status: 'approved'; readonly submission: FeedbackSubmission }
  | { readonly status: 'timeout'; readonly waitedSeconds: number }
  | { readonly status: 'closed'; readonly reason: string };

/** Derived invariant: flags one-way doors that are not yet locked. */
export function hasHighStakesTension(decision: DecisionRecord): boolean {
  return decision.doorType === 'one-way' && decision.resolution?.conviction !== 'locked';
}

export function getHighStakesTensions(session: SessionState): readonly DecisionRecord[] {
  return Object.values(session.decisions).filter(hasHighStakesTension);
}

export function isSessionClosed(session: SessionState): boolean {
  return session.phase === 'closed' || Boolean(session.closedAt);
}
