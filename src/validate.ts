import {
  type AssumptionChallenge,
  type AssumptionDraft,
  type CodebaseFinding,
  type ComparisonColumn,
  type ConvictionLevel,
  type DecisionDraft,
  type DecisionOption,
  type DecisionResponse,
  type DoorType,
  type EdgeStyle,
  type FeedbackInput,
  type FeedbackIntent,
  type FlowDirection,
  type FlowEdge,
  type FlowNode,
  type NodeTone,
  type RoundDraft,
  type RoundKind,
  SCHEMA_VERSION,
  type SequenceParticipant,
  type SequenceStep,
  type ServerMetadata,
  type SessionPhase,
  type SessionState,
  type SlideComment,
  type SlideDraft,
  type SlideVisual,
} from './types.ts';

const SAFE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const MAX_VISUAL_BYTES = 250_000;

const DOOR_TYPES: ReadonlySet<string> = new Set<DoorType>(['one-way', 'two-way']);
const CONVICTION_LEVELS: ReadonlySet<string> = new Set<ConvictionLevel>([
  'locked',
  'leaning',
  'open',
]);
const ROUND_KINDS: ReadonlySet<string> = new Set<RoundKind>(['initial', 'delta']);
const FEEDBACK_INTENTS: ReadonlySet<string> = new Set<FeedbackIntent>(['iterate', 'approve']);
const FLOW_DIRECTIONS: ReadonlySet<string> = new Set<FlowDirection>(['LR', 'TB']);
const NODE_TONES: ReadonlySet<string> = new Set<NodeTone>([
  'neutral',
  'accent',
  'warning',
  'success',
  'muted',
]);
const EDGE_STYLES: ReadonlySet<string> = new Set<EdgeStyle>(['solid', 'dashed']);
const SESSION_PHASES: ReadonlySet<string> = new Set<SessionPhase>([
  'discovering',
  'awaiting-feedback',
  'revising',
  'approved',
  'closed',
]);

export class ValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Validation failed:\n${issues.map((issue) => `- ${issue}`).join('\n')}`);
    this.name = 'ValidationError';
    this.issues = issues;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRequiredString(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  issues: string[],
  options?: { readonly preserveWhitespace?: boolean },
): string {
  const value = obj[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    issues.push(`${path}.${key} must be a non-empty string`);
    return '';
  }
  return options?.preserveWhitespace ? value : value.trim();
}

function readOptionalString(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  issues: string[],
): string | undefined {
  const value = obj[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    issues.push(`${path}.${key} must be a string when provided`);
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readOptionalEnum<T extends string>(
  obj: Record<string, unknown>,
  key: string,
  allowed: ReadonlySet<string>,
  description: string,
  path: string,
  issues: string[],
): T | undefined {
  const value = obj[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !allowed.has(value)) {
    issues.push(`${path}.${key} must be ${description}`);
    return undefined;
  }
  return value as T;
}

function readStringArray(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  issues: string[],
  options: { readonly required: boolean; readonly allowEmpty?: boolean },
): readonly string[] | undefined {
  const value = obj[key];
  if (value === undefined) {
    if (options.required) {
      issues.push(`${path}.${key} is required and must be an array of strings`);
    }
    return undefined;
  }
  if (!Array.isArray(value)) {
    issues.push(`${path}.${key} must be an array of strings`);
    return undefined;
  }
  const result: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== 'string' || item.trim().length === 0) {
      issues.push(`${path}.${key}[${i}] must be a non-empty string`);
    } else {
      result.push(item.trim());
    }
  }
  if (!options.allowEmpty && result.length === 0) {
    issues.push(`${path}.${key} must contain at least one item`);
  }
  return result;
}

function readSafeId(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  issues: string[],
): string {
  const value = readRequiredString(obj, key, path, issues);
  if (value.length > 0 && !SAFE_ID_PATTERN.test(value)) {
    issues.push(`${path}.${key} ("${value}") must match ${SAFE_ID_PATTERN.source}`);
  }
  return value;
}

export function validateSessionId(value: unknown): string {
  if (typeof value !== 'string' || !SAFE_ID_PATTERN.test(value)) {
    throw new ValidationError([
      `sessionId must match ${SAFE_ID_PATTERN.source} (lowercase letters, digits, hyphens, underscores)`,
    ]);
  }
  return value;
}

function validateFlowNodes(
  rawNodes: unknown,
  path: string,
  issues: string[],
): { readonly nodes: readonly FlowNode[]; readonly nodeIds: ReadonlySet<string> } {
  const nodes: FlowNode[] = [];
  const nodeIds = new Set<string>();
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) {
    issues.push(`${path}.nodes must be a non-empty array`);
    return { nodes, nodeIds };
  }
  for (let i = 0; i < rawNodes.length; i++) {
    const nodePath = `${path}.nodes[${i}]`;
    const rawNode = rawNodes[i];
    if (!isRecord(rawNode)) {
      issues.push(`${nodePath} must be an object`);
      continue;
    }
    const id = readRequiredString(rawNode, 'id', nodePath, issues);
    if (id) {
      if (nodeIds.has(id)) {
        issues.push(`${nodePath}.id "${id}" is duplicated`);
      }
      nodeIds.add(id);
    }
    const label = readRequiredString(rawNode, 'label', nodePath, issues);
    const detail = readOptionalString(rawNode, 'detail', nodePath, issues);
    const group = readOptionalString(rawNode, 'group', nodePath, issues);
    const tone = readOptionalEnum<NodeTone>(
      rawNode,
      'tone',
      NODE_TONES,
      'one of neutral, accent, warning, success, muted',
      nodePath,
      issues,
    );
    nodes.push({ id, label, detail, tone, group });
  }
  return { nodes, nodeIds };
}

function validateFlowEdges(
  rawEdges: unknown,
  nodeIds: ReadonlySet<string>,
  path: string,
  issues: string[],
): readonly FlowEdge[] {
  const edges: FlowEdge[] = [];
  if (!Array.isArray(rawEdges)) {
    issues.push(`${path}.edges must be an array`);
    return edges;
  }
  for (let i = 0; i < rawEdges.length; i++) {
    const edgePath = `${path}.edges[${i}]`;
    const rawEdge = rawEdges[i];
    if (!isRecord(rawEdge)) {
      issues.push(`${edgePath} must be an object`);
      continue;
    }
    const from = readRequiredString(rawEdge, 'from', edgePath, issues);
    const to = readRequiredString(rawEdge, 'to', edgePath, issues);
    if (from && !nodeIds.has(from)) {
      issues.push(`${edgePath}.from references unknown node "${from}"`);
    }
    if (to && !nodeIds.has(to)) {
      issues.push(`${edgePath}.to references unknown node "${to}"`);
    }
    const label = readOptionalString(rawEdge, 'label', edgePath, issues);
    const style = readOptionalEnum<EdgeStyle>(
      rawEdge,
      'style',
      EDGE_STYLES,
      '"solid" or "dashed"',
      edgePath,
      issues,
    );
    edges.push({ from, to, label, style });
  }
  return edges;
}

function validateFlowVisual(
  obj: Record<string, unknown>,
  path: string,
  issues: string[],
): SlideVisual {
  const title = readOptionalString(obj, 'title', path, issues);
  const caption = readOptionalString(obj, 'caption', path, issues);
  const direction = readOptionalEnum<FlowDirection>(
    obj,
    'direction',
    FLOW_DIRECTIONS,
    '"LR" or "TB"',
    path,
    issues,
  );
  const { nodes, nodeIds } = validateFlowNodes(obj.nodes, path, issues);
  const edges = validateFlowEdges(obj.edges, nodeIds, path, issues);
  return { kind: 'flow', title, caption, direction, nodes, edges };
}

function validateSequenceParticipants(
  rawParticipants: unknown,
  path: string,
  issues: string[],
): {
  readonly participants: readonly SequenceParticipant[];
  readonly participantIds: ReadonlySet<string>;
} {
  const participants: SequenceParticipant[] = [];
  const participantIds = new Set<string>();
  if (!Array.isArray(rawParticipants) || rawParticipants.length < 2) {
    issues.push(`${path}.participants must contain at least 2 participants`);
    return { participants, participantIds };
  }
  for (let i = 0; i < rawParticipants.length; i++) {
    const itemPath = `${path}.participants[${i}]`;
    const raw = rawParticipants[i];
    if (!isRecord(raw)) {
      issues.push(`${itemPath} must be an object`);
      continue;
    }
    const id = readRequiredString(raw, 'id', itemPath, issues);
    if (id) {
      if (participantIds.has(id)) {
        issues.push(`${itemPath}.id "${id}" is duplicated`);
      }
      participantIds.add(id);
    }
    const label = readRequiredString(raw, 'label', itemPath, issues);
    participants.push({ id, label });
  }
  return { participants, participantIds };
}

function validateSequenceSteps(
  rawSteps: unknown,
  participantIds: ReadonlySet<string>,
  path: string,
  issues: string[],
): readonly SequenceStep[] {
  const steps: SequenceStep[] = [];
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    issues.push(`${path}.steps must contain at least 1 step`);
    return steps;
  }
  for (let i = 0; i < rawSteps.length; i++) {
    const stepPath = `${path}.steps[${i}]`;
    const raw = rawSteps[i];
    if (!isRecord(raw)) {
      issues.push(`${stepPath} must be an object`);
      continue;
    }
    const from = readRequiredString(raw, 'from', stepPath, issues);
    const to = readRequiredString(raw, 'to', stepPath, issues);
    if (from && !participantIds.has(from)) {
      issues.push(`${stepPath}.from references unknown participant "${from}"`);
    }
    if (to && !participantIds.has(to)) {
      issues.push(`${stepPath}.to references unknown participant "${to}"`);
    }
    const label = readRequiredString(raw, 'label', stepPath, issues);
    const note = readOptionalString(raw, 'note', stepPath, issues);
    const style = readOptionalEnum<EdgeStyle>(
      raw,
      'style',
      EDGE_STYLES,
      '"solid" or "dashed"',
      stepPath,
      issues,
    );
    steps.push({ from, to, label, style, note });
  }
  return steps;
}

function validateSequenceVisual(
  obj: Record<string, unknown>,
  path: string,
  issues: string[],
): SlideVisual {
  const title = readOptionalString(obj, 'title', path, issues);
  const caption = readOptionalString(obj, 'caption', path, issues);
  const { participants, participantIds } = validateSequenceParticipants(
    obj.participants,
    path,
    issues,
  );
  const steps = validateSequenceSteps(obj.steps, participantIds, path, issues);
  return { kind: 'sequence', title, caption, participants, steps };
}

function validateComparisonVisual(
  obj: Record<string, unknown>,
  path: string,
  issues: string[],
): SlideVisual {
  const title = readOptionalString(obj, 'title', path, issues);
  const caption = readOptionalString(obj, 'caption', path, issues);
  const rawColumns = obj.columns;
  const columns: ComparisonColumn[] = [];
  if (!Array.isArray(rawColumns) || rawColumns.length < 2) {
    issues.push(`${path}.columns must contain at least 2 options to compare`);
    return { kind: 'comparison', title, caption, columns };
  }
  for (let i = 0; i < rawColumns.length; i++) {
    const colPath = `${path}.columns[${i}]`;
    const raw = rawColumns[i];
    if (!isRecord(raw)) {
      issues.push(`${colPath} must be an object`);
      continue;
    }
    const id = readRequiredString(raw, 'id', colPath, issues);
    const label = readRequiredString(raw, 'label', colPath, issues);
    const summary = readRequiredString(raw, 'summary', colPath, issues);
    const pros =
      readStringArray(raw, 'pros', colPath, issues, { required: true, allowEmpty: true }) ?? [];
    const cons =
      readStringArray(raw, 'cons', colPath, issues, { required: true, allowEmpty: true }) ?? [];
    let recommended: boolean | undefined;
    if (raw.recommended !== undefined) {
      if (typeof raw.recommended !== 'boolean') {
        issues.push(`${colPath}.recommended must be a boolean`);
      } else {
        recommended = raw.recommended;
      }
    }
    columns.push({ id, label, summary, pros, cons, recommended });
  }
  return { kind: 'comparison', title, caption, columns };
}

function checkByteBudget(content: string, fieldPath: string, issues: string[]): void {
  if (Buffer.byteLength(content, 'utf8') > MAX_VISUAL_BYTES) {
    issues.push(`${fieldPath} exceeds maximum size (${MAX_VISUAL_BYTES} bytes)`);
  }
}

function validateVisual(raw: unknown, path: string, issues: string[]): SlideVisual | undefined {
  if (!isRecord(raw)) {
    issues.push(`${path} must be an object`);
    return undefined;
  }
  switch (raw.kind) {
    case 'flow':
      return validateFlowVisual(raw, path, issues);
    case 'sequence':
      return validateSequenceVisual(raw, path, issues);
    case 'comparison':
      return validateComparisonVisual(raw, path, issues);
    case 'code': {
      const code = readRequiredString(raw, 'code', path, issues, { preserveWhitespace: true });
      checkByteBudget(code, `${path}.code`, issues);
      return {
        kind: 'code',
        title: readOptionalString(raw, 'title', path, issues),
        caption: readOptionalString(raw, 'caption', path, issues),
        language: readOptionalString(raw, 'language', path, issues),
        filePath: readOptionalString(raw, 'filePath', path, issues),
        code,
      };
    }
    case 'svg': {
      const svg = readRequiredString(raw, 'svg', path, issues, { preserveWhitespace: true });
      if (svg && !svg.toLowerCase().includes('<svg')) {
        issues.push(`${path}.svg must contain an <svg> element`);
      }
      checkByteBudget(svg, `${path}.svg`, issues);
      return {
        kind: 'svg',
        title: readOptionalString(raw, 'title', path, issues),
        caption: readOptionalString(raw, 'caption', path, issues),
        svg,
      };
    }
    case 'html': {
      const html = readRequiredString(raw, 'html', path, issues, { preserveWhitespace: true });
      checkByteBudget(html, `${path}.html`, issues);
      let heightPx: number | undefined;
      if (raw.heightPx !== undefined) {
        if (
          typeof raw.heightPx !== 'number' ||
          !Number.isInteger(raw.heightPx) ||
          raw.heightPx < 120 ||
          raw.heightPx > 1400
        ) {
          issues.push(`${path}.heightPx must be an integer between 120 and 1400`);
        } else {
          heightPx = raw.heightPx;
        }
      }
      return {
        kind: 'html',
        title: readOptionalString(raw, 'title', path, issues),
        caption: readOptionalString(raw, 'caption', path, issues),
        html,
        heightPx,
      };
    }
    default:
      issues.push(
        `${path}.kind must be one of "flow", "sequence", "comparison", "code", "svg", "html"`,
      );
      return undefined;
  }
}

function validateDecisionOptions(
  rawOptions: unknown,
  path: string,
  issues: string[],
): { readonly options: readonly DecisionOption[]; readonly optionIds: ReadonlySet<string> } {
  const options: DecisionOption[] = [];
  const optionIds = new Set<string>();
  if (!Array.isArray(rawOptions) || rawOptions.length < 2) {
    issues.push(`${path}.options must contain at least 2 options`);
    return { options, optionIds };
  }
  for (let i = 0; i < rawOptions.length; i++) {
    const optPath = `${path}.options[${i}]`;
    const rawOpt = rawOptions[i];
    if (!isRecord(rawOpt)) {
      issues.push(`${optPath} must be an object`);
      continue;
    }
    const optId = readSafeId(rawOpt, 'id', optPath, issues);
    if (optId) {
      if (optionIds.has(optId)) {
        issues.push(`${optPath}.id "${optId}" is duplicated`);
      }
      optionIds.add(optId);
    }
    const label = readRequiredString(rawOpt, 'label', optPath, issues);
    const summary = readRequiredString(rawOpt, 'summary', optPath, issues);
    const tradeoffs =
      readStringArray(rawOpt, 'tradeoffs', optPath, issues, {
        required: true,
        allowEmpty: true,
      }) ?? [];
    options.push({ id: optId, label, summary, tradeoffs });
  }
  return { options, optionIds };
}

function validateDecisionDraft(
  raw: unknown,
  path: string,
  issues: string[],
): DecisionDraft | undefined {
  if (!isRecord(raw)) {
    issues.push(`${path} must be an object`);
    return undefined;
  }
  const id = readSafeId(raw, 'id', path, issues);
  const title = readRequiredString(raw, 'title', path, issues);
  const question = readRequiredString(raw, 'question', path, issues);
  const whyAsking = readRequiredString(raw, 'whyAsking', path, issues);
  const recommendationRationale = readRequiredString(raw, 'recommendationRationale', path, issues);
  const promotedFromAssumptionId = readOptionalString(
    raw,
    'promotedFromAssumptionId',
    path,
    issues,
  );
  if (promotedFromAssumptionId && !SAFE_ID_PATTERN.test(promotedFromAssumptionId)) {
    issues.push(`${path}.promotedFromAssumptionId must match ${SAFE_ID_PATTERN.source}`);
  }

  let doorType: DoorType = 'two-way';
  if (typeof raw.doorType !== 'string' || !DOOR_TYPES.has(raw.doorType)) {
    issues.push(`${path}.doorType must be "one-way" or "two-way"`);
  } else {
    doorType = raw.doorType as DoorType;
  }

  const { options, optionIds } = validateDecisionOptions(raw.options, path, issues);
  const recommendedOptionId = readRequiredString(raw, 'recommendedOptionId', path, issues);
  if (recommendedOptionId && optionIds.size > 0 && !optionIds.has(recommendedOptionId)) {
    issues.push(
      `${path}.recommendedOptionId ("${recommendedOptionId}") does not match any option id`,
    );
  }

  return {
    id,
    title,
    question,
    whyAsking,
    doorType,
    options,
    recommendedOptionId,
    recommendationRationale,
    promotedFromAssumptionId,
  };
}

function validateContextFindings(
  rawFindings: unknown,
  path: string,
  issues: string[],
): readonly CodebaseFinding[] {
  const findings: CodebaseFinding[] = [];
  if (!Array.isArray(rawFindings) || rawFindings.length === 0) {
    issues.push(`${path}.findings must be a non-empty array`);
    return findings;
  }
  for (let i = 0; i < rawFindings.length; i++) {
    const findingPath = `${path}.findings[${i}]`;
    const item = rawFindings[i];
    if (!isRecord(item)) {
      issues.push(`${findingPath} must be an object`);
      continue;
    }
    const label = readRequiredString(item, 'label', findingPath, issues);
    const detail = readRequiredString(item, 'detail', findingPath, issues);
    const fileRefs = readStringArray(item, 'fileRefs', findingPath, issues, {
      required: false,
      allowEmpty: true,
    });
    findings.push({ label, detail, fileRefs });
  }
  return findings;
}

function validateAssumptionsList(
  rawAssumptions: unknown,
  path: string,
  issues: string[],
): readonly AssumptionDraft[] {
  const assumptions: AssumptionDraft[] = [];
  const assumptionIds = new Set<string>();
  if (!Array.isArray(rawAssumptions) || rawAssumptions.length === 0) {
    issues.push(`${path}.assumptions must be a non-empty array`);
    return assumptions;
  }
  for (let i = 0; i < rawAssumptions.length; i++) {
    const itemPath = `${path}.assumptions[${i}]`;
    const item = rawAssumptions[i];
    if (!isRecord(item)) {
      issues.push(`${itemPath} must be an object`);
      continue;
    }
    const assumptionId = readSafeId(item, 'id', itemPath, issues);
    if (assumptionId) {
      if (assumptionIds.has(assumptionId)) {
        issues.push(`${itemPath}.id "${assumptionId}" is duplicated`);
      }
      assumptionIds.add(assumptionId);
    }
    const statement = readRequiredString(item, 'statement', itemPath, issues);
    const rationale = readRequiredString(item, 'rationale', itemPath, issues);
    assumptions.push({ id: assumptionId, statement, rationale });
  }
  return assumptions;
}

function validateSlideVisuals(
  rawVisuals: unknown,
  path: string,
  issues: string[],
): readonly SlideVisual[] | undefined {
  if (rawVisuals === undefined) {
    return undefined;
  }
  if (!Array.isArray(rawVisuals)) {
    issues.push(`${path}.visuals must be an array`);
    return undefined;
  }
  const visuals: SlideVisual[] = [];
  for (let i = 0; i < rawVisuals.length; i++) {
    const visual = validateVisual(rawVisuals[i], `${path}.visuals[${i}]`, issues);
    if (visual) {
      visuals.push(visual);
    }
  }
  return visuals;
}

function validateSlideDraft(raw: unknown, path: string, issues: string[]): SlideDraft | undefined {
  if (!isRecord(raw)) {
    issues.push(`${path} must be an object`);
    return undefined;
  }
  if ('visual' in raw && !('visuals' in raw)) {
    issues.push(`${path}.visual is not supported; use ${path}.visuals (an array of visuals)`);
  }

  const base = {
    id: readSafeId(raw, 'id', path, issues),
    title: readRequiredString(raw, 'title', path, issues),
    summary: readRequiredString(raw, 'summary', path, issues),
    visuals: validateSlideVisuals(raw.visuals, path, issues),
    deepDiveMarkdown: readOptionalString(raw, 'deepDiveMarkdown', path, issues),
  };

  switch (raw.kind) {
    case 'context':
      return {
        ...base,
        kind: 'context',
        findings: validateContextFindings(raw.findings, path, issues),
      };
    case 'mental-model':
      return {
        ...base,
        kind: 'mental-model',
        proposedFlow:
          readStringArray(raw, 'proposedFlow', path, issues, {
            required: true,
            allowEmpty: false,
          }) ?? [],
        changesFromPriorRound: readStringArray(raw, 'changesFromPriorRound', path, issues, {
          required: false,
          allowEmpty: true,
        }),
      };
    case 'decision': {
      const decision = validateDecisionDraft(raw.decision, `${path}.decision`, issues);
      return decision ? { ...base, kind: 'decision', decision } : undefined;
    }
    case 'assumptions':
      return {
        ...base,
        kind: 'assumptions',
        assumptions: validateAssumptionsList(raw.assumptions, path, issues),
      };
    default:
      issues.push(
        `${path}.kind must be one of "context", "mental-model", "decision", "assumptions"`,
      );
      return undefined;
  }
}

export function validateRoundDraft(input: unknown): RoundDraft {
  const issues: string[] = [];
  if (!isRecord(input)) {
    throw new ValidationError(['round payload must be a JSON object']);
  }

  let kind: RoundKind = 'initial';
  if (typeof input.kind !== 'string' || !ROUND_KINDS.has(input.kind)) {
    issues.push('round.kind must be "initial" or "delta"');
  } else {
    kind = input.kind as RoundKind;
  }

  const title = readRequiredString(input, 'title', 'round', issues);
  const deltaSummary = readOptionalString(input, 'deltaSummary', 'round', issues);

  const rawSlides = input.slides;
  const slides: SlideDraft[] = [];
  const slideIds = new Set<string>();
  const decisionIdsInRound = new Set<string>();
  const assumptionIdsInRound = new Set<string>();

  if (!Array.isArray(rawSlides) || rawSlides.length === 0) {
    issues.push('round.slides must contain at least 1 slide');
  } else {
    for (let i = 0; i < rawSlides.length; i++) {
      const slide = validateSlideDraft(rawSlides[i], `round.slides[${i}]`, issues);
      if (!slide) {
        continue;
      }
      if (slide.id && slideIds.has(slide.id)) {
        issues.push(`round.slides[${i}].id "${slide.id}" is duplicated within the round`);
      }
      slideIds.add(slide.id);

      if (slide.kind === 'decision' && slide.decision.id) {
        if (decisionIdsInRound.has(slide.decision.id)) {
          issues.push(
            `round.slides[${i}].decision.id "${slide.decision.id}" appears twice in the same round`,
          );
        }
        decisionIdsInRound.add(slide.decision.id);
      }
      if (slide.kind === 'assumptions') {
        for (const assumption of slide.assumptions) {
          if (assumption.id && assumptionIdsInRound.has(assumption.id)) {
            issues.push(
              `round.slides[${i}].assumptions id "${assumption.id}" appears twice in the same round`,
            );
          }
          if (assumption.id) {
            assumptionIdsInRound.add(assumption.id);
          }
        }
      }
      slides.push(slide);
    }
  }

  if (issues.length > 0) {
    throw new ValidationError(issues);
  }

  return { kind, title, deltaSummary, slides };
}

function validateSlideComments(
  rawComments: unknown,
  validSlideIds: ReadonlySet<string>,
  targetRoundNumber: number | undefined,
  issues: string[],
): readonly SlideComment[] {
  const slideComments: SlideComment[] = [];
  if (rawComments === undefined) {
    return slideComments;
  }
  if (!Array.isArray(rawComments)) {
    issues.push('feedback.slideComments must be an array');
    return slideComments;
  }
  for (let i = 0; i < rawComments.length; i++) {
    const path = `feedback.slideComments[${i}]`;
    const raw = rawComments[i];
    if (!isRecord(raw)) {
      issues.push(`${path} must be an object`);
      continue;
    }
    const slideId = readRequiredString(raw, 'slideId', path, issues);
    if (targetRoundNumber !== undefined && slideId && !validSlideIds.has(slideId)) {
      issues.push(`${path}.slideId "${slideId}" does not exist in round ${targetRoundNumber}`);
    }
    const requestDeepDive = raw.requestDeepDive === true;
    if (raw.requestDeepDive !== undefined && typeof raw.requestDeepDive !== 'boolean') {
      issues.push(`${path}.requestDeepDive must be a boolean`);
    }
    const comment = readOptionalString(raw, 'comment', path, issues) ?? '';
    if (comment.length === 0 && !requestDeepDive) {
      issues.push(`${path} must include a non-empty comment or requestDeepDive: true`);
    }
    slideComments.push({ slideId, comment, requestDeepDive: requestDeepDive || undefined });
  }
  return slideComments;
}

function validateDecisionResponses(
  rawResponses: unknown,
  session: SessionState,
  issues: string[],
): readonly DecisionResponse[] {
  const decisionResponses: DecisionResponse[] = [];
  if (rawResponses === undefined) {
    return decisionResponses;
  }
  if (!Array.isArray(rawResponses)) {
    issues.push('feedback.decisionResponses must be an array');
    return decisionResponses;
  }
  for (let i = 0; i < rawResponses.length; i++) {
    const path = `feedback.decisionResponses[${i}]`;
    const raw = rawResponses[i];
    if (!isRecord(raw)) {
      issues.push(`${path} must be an object`);
      continue;
    }
    const decisionId = readRequiredString(raw, 'decisionId', path, issues);
    const existingDecision =
      decisionId && Object.hasOwn(session.decisions, decisionId)
        ? session.decisions[decisionId]
        : undefined;
    if (decisionId && !existingDecision) {
      issues.push(`${path}.decisionId "${decisionId}" does not exist in session`);
    }
    const selectedOptionId = readOptionalString(raw, 'selectedOptionId', path, issues);
    if (
      existingDecision &&
      selectedOptionId &&
      !existingDecision.options.some((opt) => opt.id === selectedOptionId)
    ) {
      issues.push(
        `${path}.selectedOptionId "${selectedOptionId}" is not an option for decision "${decisionId}"`,
      );
    }
    const customDirection = readOptionalString(raw, 'customDirection', path, issues);
    const note = readOptionalString(raw, 'note', path, issues);

    let conviction: ConvictionLevel = 'open';
    if (typeof raw.conviction !== 'string' || !CONVICTION_LEVELS.has(raw.conviction)) {
      issues.push(`${path}.conviction must be "locked", "leaning", or "open"`);
    } else {
      conviction = raw.conviction as ConvictionLevel;
    }

    if (conviction !== 'open' && !selectedOptionId && !customDirection) {
      issues.push(
        `${path} must specify selectedOptionId or customDirection when conviction is "${conviction}"`,
      );
    }

    decisionResponses.push({
      decisionId,
      selectedOptionId,
      customDirection,
      conviction,
      note,
    });
  }
  return decisionResponses;
}

function validateAssumptionChallenges(
  rawChallenges: unknown,
  session: SessionState,
  issues: string[],
): readonly AssumptionChallenge[] {
  const assumptionChallenges: AssumptionChallenge[] = [];
  if (rawChallenges === undefined) {
    return assumptionChallenges;
  }
  if (!Array.isArray(rawChallenges)) {
    issues.push('feedback.assumptionChallenges must be an array');
    return assumptionChallenges;
  }
  for (let i = 0; i < rawChallenges.length; i++) {
    const path = `feedback.assumptionChallenges[${i}]`;
    const raw = rawChallenges[i];
    if (!isRecord(raw)) {
      issues.push(`${path} must be an object`);
      continue;
    }
    const assumptionId = readRequiredString(raw, 'assumptionId', path, issues);
    if (assumptionId && !Object.hasOwn(session.assumptions, assumptionId)) {
      issues.push(`${path}.assumptionId "${assumptionId}" does not exist in session`);
    }
    const note = readRequiredString(raw, 'note', path, issues);
    assumptionChallenges.push({ assumptionId, note });
  }
  return assumptionChallenges;
}

export function validateFeedbackInput(input: unknown, session: SessionState): FeedbackInput {
  const issues: string[] = [];
  if (!isRecord(input)) {
    throw new ValidationError(['feedback payload must be a JSON object']);
  }

  const latestRound = session.rounds[session.rounds.length - 1];
  const roundNumber = input.roundNumber;
  let targetRound: SessionState['rounds'][number] | undefined;
  if (!latestRound) {
    issues.push('session has no published rounds to receive feedback');
  } else if (typeof roundNumber !== 'number' || !Number.isInteger(roundNumber)) {
    issues.push('feedback.roundNumber must be an integer referencing the latest round');
  } else if (roundNumber !== latestRound.roundNumber) {
    issues.push(
      `feedback.roundNumber (${roundNumber}) must match the latest round (${latestRound.roundNumber})`,
    );
  } else {
    targetRound = latestRound;
  }

  let intent: FeedbackIntent = 'iterate';
  if (typeof input.intent !== 'string' || !FEEDBACK_INTENTS.has(input.intent)) {
    issues.push('feedback.intent must be "iterate" or "approve"');
  } else {
    intent = input.intent as FeedbackIntent;
  }

  const overallNote = readOptionalString(input, 'overallNote', 'feedback', issues);
  const validSlideIds = new Set(targetRound?.slides.map((slide) => slide.id) ?? []);
  const slideComments = validateSlideComments(
    input.slideComments,
    validSlideIds,
    targetRound?.roundNumber,
    issues,
  );
  const decisionResponses = validateDecisionResponses(input.decisionResponses, session, issues);
  const assumptionChallenges = validateAssumptionChallenges(
    input.assumptionChallenges,
    session,
    issues,
  );

  if (issues.length > 0) {
    throw new ValidationError(issues);
  }

  return {
    roundNumber: targetRound?.roundNumber ?? 1,
    intent,
    overallNote,
    slideComments,
    decisionResponses,
    assumptionChallenges,
  };
}

function validatePersistedRounds(rawRounds: unknown, issues: string[]): void {
  if (!Array.isArray(rawRounds)) {
    issues.push('session.rounds must be an array');
    return;
  }
  for (let i = 0; i < rawRounds.length; i++) {
    const round = rawRounds[i];
    if (
      !isRecord(round) ||
      typeof round.roundNumber !== 'number' ||
      !Number.isInteger(round.roundNumber) ||
      !Array.isArray(round.slides) ||
      !round.slides.every((slide) => isRecord(slide) && typeof slide.id === 'string')
    ) {
      issues.push(`session.rounds[${i}] is malformed`);
    }
  }
}

function validatePersistedDecisions(rawDecisions: unknown, issues: string[]): void {
  if (!isRecord(rawDecisions)) {
    issues.push('session.decisions must be an object');
    return;
  }
  for (const [id, decision] of Object.entries(rawDecisions)) {
    if (
      !isRecord(decision) ||
      typeof decision.doorType !== 'string' ||
      !DOOR_TYPES.has(decision.doorType) ||
      !Array.isArray(decision.options) ||
      !decision.options.every((opt) => isRecord(opt) && typeof opt.id === 'string')
    ) {
      issues.push(`session.decisions["${id}"] is malformed`);
    }
  }
}

export function validateSessionState(input: unknown): SessionState {
  const issues: string[] = [];
  if (!isRecord(input)) {
    throw new ValidationError(['session state must be a JSON object']);
  }
  if (input.schemaVersion !== SCHEMA_VERSION) {
    issues.push(`Unsupported schemaVersion: expected ${SCHEMA_VERSION}`);
  }
  if (typeof input.sessionId !== 'string' || !SAFE_ID_PATTERN.test(input.sessionId)) {
    issues.push('session.sessionId is missing or invalid');
  }
  if (typeof input.title !== 'string' || input.title.trim().length === 0) {
    issues.push('session.title is missing');
  }
  if (typeof input.workspacePath !== 'string') {
    issues.push('session.workspacePath is missing');
  }
  if (typeof input.createdAt !== 'string' || input.createdAt.length === 0) {
    issues.push('session.createdAt is missing');
  }
  if (typeof input.updatedAt !== 'string' || input.updatedAt.length === 0) {
    issues.push('session.updatedAt is missing');
  }
  if (typeof input.phase !== 'string' || !SESSION_PHASES.has(input.phase)) {
    issues.push('session.phase is invalid');
  }
  if (input.closedAt !== undefined && typeof input.closedAt !== 'string') {
    issues.push('session.closedAt must be a string when present');
  }
  if (input.exportedLedgerPath !== undefined && typeof input.exportedLedgerPath !== 'string') {
    issues.push('session.exportedLedgerPath must be a string when present');
  }
  validatePersistedRounds(input.rounds, issues);
  validatePersistedDecisions(input.decisions, issues);
  if (!isRecord(input.assumptions)) {
    issues.push('session.assumptions must be an object');
  }
  if (!Array.isArray(input.submissions)) {
    issues.push('session.submissions must be an array');
  }

  if (issues.length > 0) {
    throw new ValidationError(issues);
  }

  return input as unknown as SessionState;
}

function isLoopbackServerUrl(rawUrl: string, expectedPort: number): boolean {
  try {
    const parsed = new URL(rawUrl);
    const effectivePort = parsed.port === '' ? 80 : Number(parsed.port);
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      effectivePort === expectedPort
    );
  } catch {
    return false;
  }
}

export function parseServerMetadata(input: unknown): ServerMetadata | undefined {
  if (!isRecord(input)) {
    return undefined;
  }
  const { sessionId, pid, port, token, url, startedAt } = input;
  if (
    typeof sessionId !== 'string' ||
    !SAFE_ID_PATTERN.test(sessionId) ||
    typeof pid !== 'number' ||
    !Number.isInteger(pid) ||
    pid <= 0 ||
    typeof port !== 'number' ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    typeof token !== 'string' ||
    token.length === 0 ||
    typeof url !== 'string' ||
    !isLoopbackServerUrl(url, port) ||
    typeof startedAt !== 'string' ||
    startedAt.length === 0
  ) {
    return undefined;
  }
  return { sessionId, pid, port, token, url, startedAt };
}
