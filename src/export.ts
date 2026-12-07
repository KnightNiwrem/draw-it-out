import {
  type AssumptionRecord,
  type ContextSlide,
  type DecisionRecord,
  getHighStakesTensions,
  type MentalModelSlide,
  type SessionState,
} from './types.ts';

function formatInlineText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function formatCodeSpan(value: string): string {
  const clean = formatInlineText(value);
  const longestTicks = clean.match(/`+/g)?.reduce((max, run) => Math.max(max, run.length), 0) ?? 0;
  const fence = '`'.repeat(longestTicks + 1);
  const needsPadding = clean.startsWith('`') || clean.endsWith('`');
  return needsPadding ? `${fence} ${clean} ${fence}` : `${fence}${clean}${fence}`;
}

function describeDecisionChoice(decision: DecisionRecord): string {
  const resolution = decision.resolution;
  if (!resolution) {
    const recommended = decision.options.find((opt) => opt.id === decision.recommendedOptionId);
    return recommended
      ? `Unanswered (contractor recommended: **${formatInlineText(recommended.label)}**)`
      : 'Unanswered';
  }
  const parts: string[] = [];
  if (resolution.selectedOptionId) {
    const chosen = decision.options.find((opt) => opt.id === resolution.selectedOptionId);
    parts.push(`**${formatInlineText(chosen ? chosen.label : resolution.selectedOptionId)}**`);
  }
  if (resolution.customDirection) {
    parts.push(`Custom direction: ${formatInlineText(resolution.customDirection)}`);
  }
  return parts.length > 0 ? parts.join(' — ') : 'Open — no option selected yet';
}

function renderDecisionSection(decision: DecisionRecord): string {
  const doorLabel =
    decision.doorType === 'one-way'
      ? 'One-Way Door (expensive to reverse)'
      : 'Two-Way Door (reversible)';
  const conviction = decision.resolution?.conviction ?? 'open';
  const lines: string[] = [
    `### ${formatInlineText(decision.title)} (\`${decision.id}\`)`,
    '',
    `- **Door Type:** ${doorLabel}`,
    `- **Conviction:** \`${conviction}\``,
    `- **Direction:** ${describeDecisionChoice(decision)}`,
    `- **Question:** ${formatInlineText(decision.question)}`,
    `- **Why this mattered:** ${formatInlineText(decision.whyAsking)}`,
  ];

  if (decision.resolution?.note) {
    lines.push(`- **User note:** ${formatInlineText(decision.resolution.note)}`);
  }

  const chosenOption = decision.resolution?.selectedOptionId
    ? decision.options.find((opt) => opt.id === decision.resolution?.selectedOptionId)
    : undefined;
  if (chosenOption && chosenOption.tradeoffs.length > 0) {
    lines.push(
      `- **Accepted tradeoffs:** ${chosenOption.tradeoffs.map(formatInlineText).join('; ')}`,
    );
  }

  const alternatives = decision.options.filter(
    (opt) => opt.id !== decision.resolution?.selectedOptionId,
  );
  if (alternatives.length > 0) {
    lines.push(
      `- **Alternatives considered:** ${alternatives.map((opt) => `${formatInlineText(opt.label)} (${formatInlineText(opt.summary)})`).join(' | ')}`,
    );
  }

  if (decision.resolution) {
    lines.push(`- **Decided in:** Round ${decision.resolution.decidedInRound}`);
  }

  return lines.join('\n');
}

function renderDecisionGroup(
  heading: string,
  decisions: readonly DecisionRecord[],
  emptyText: string,
): string[] {
  const lines: string[] = [heading, ''];
  if (decisions.length === 0) {
    lines.push(emptyText, '');
    return lines;
  }
  for (const decision of decisions) {
    lines.push(renderDecisionSection(decision), '');
  }
  return lines;
}

function renderTensionsSection(tensions: readonly DecisionRecord[]): string[] {
  if (tensions.length === 0) {
    return [];
  }
  const lines: string[] = [
    '## High-Stakes Tensions (One-Way Doors Not Yet Locked)',
    '',
    'These decisions are expensive to reverse (`one-way`) yet are still `leaning` or `open`. Confirm or spike before cementing dependent code:',
    '',
  ];
  for (const decision of tensions) {
    const conviction = decision.resolution?.conviction ?? 'open';
    lines.push(
      `- **${formatInlineText(decision.title)}** (\`${decision.id}\`) — currently \`${conviction}\`: ${describeDecisionChoice(decision)}`,
    );
  }
  lines.push('');
  return lines;
}

function renderApprovalNotes(session: SessionState): string[] {
  const latestRoundNumber = session.rounds[session.rounds.length - 1]?.roundNumber;
  const approval = [...session.submissions].reverse().find((sub) => sub.intent === 'approve');
  if (
    !approval ||
    (latestRoundNumber !== undefined && approval.roundNumber !== latestRoundNumber)
  ) {
    return [];
  }
  const hasOverall = Boolean(approval.overallNote);
  const comments = approval.slideComments.filter((c) => c.comment.length > 0 || c.requestDeepDive);
  if (!hasOverall && comments.length === 0) {
    return [];
  }
  const lines: string[] = ['## Approval Notes & Conditions', ''];
  if (approval.overallNote) {
    lines.push(`- **Overall approval note:** ${formatInlineText(approval.overallNote)}`);
  }
  for (const comment of comments) {
    const suffix = comment.requestDeepDive ? ' _(requested deeper follow-up)_' : '';
    const body = comment.comment
      ? `${formatInlineText(comment.comment)}${suffix}`
      : 'Requested deeper follow-up';
    lines.push(`- **Slide \`${comment.slideId}\`:** ${body}`);
  }
  lines.push('');
  return lines;
}

function renderAssumptionLine(assumption: AssumptionRecord): string {
  const badge =
    assumption.status === 'accepted'
      ? 'Accepted'
      : assumption.status === 'promoted'
        ? `Promoted -> \`${assumption.promotedDecisionId ?? 'decision'}\``
        : 'Challenged';
  const extra = assumption.challengeNote
    ? ` — *Challenge:* ${formatInlineText(assumption.challengeNote)}`
    : '';
  return `- **[${badge}]** \`${assumption.id}\`: ${formatInlineText(assumption.statement)} *(Rationale: ${formatInlineText(assumption.rationale)})*${extra}`;
}

function findLatestSlideByKind<T extends ContextSlide | MentalModelSlide>(
  session: SessionState,
  kind: T['kind'],
): T | undefined {
  for (let r = session.rounds.length - 1; r >= 0; r--) {
    const round = session.rounds[r];
    if (!round) {
      continue;
    }
    for (let s = round.slides.length - 1; s >= 0; s--) {
      const slide = round.slides[s];
      if (slide && slide.kind === kind) {
        return slide as T;
      }
    }
  }
  return undefined;
}

function renderSupportingContext(session: SessionState): string[] {
  const lines: string[] = [];
  const assumptions = Object.values(session.assumptions);
  if (assumptions.length > 0) {
    lines.push('## Contractor Assumptions', '');
    for (const assumption of assumptions) {
      lines.push(renderAssumptionLine(assumption));
    }
    lines.push('');
  }

  const latestMentalModel = findLatestSlideByKind<MentalModelSlide>(session, 'mental-model');
  if (latestMentalModel) {
    lines.push('## Agreed Mental Model', '', latestMentalModel.summary, '');
    for (let i = 0; i < latestMentalModel.proposedFlow.length; i++) {
      lines.push(`${i + 1}. ${latestMentalModel.proposedFlow[i]}`);
    }
    lines.push('');
  }

  const latestContext = findLatestSlideByKind<ContextSlide>(session, 'context');
  if (latestContext) {
    lines.push('## Verified Codebase Context', '');
    for (const finding of latestContext.findings) {
      const refs =
        finding.fileRefs && finding.fileRefs.length > 0
          ? ` (${finding.fileRefs.map((ref) => formatCodeSpan(ref)).join(', ')})`
          : '';
      lines.push(
        `- **${formatInlineText(finding.label)}:** ${formatInlineText(finding.detail)}${refs}`,
      );
    }
    lines.push('');
  }

  if (session.rounds.length > 0) {
    lines.push('## Briefing Round History', '');
    for (const round of session.rounds) {
      const delta = round.deltaSummary ? ` — ${round.deltaSummary}` : '';
      lines.push(
        `- **Round ${round.roundNumber} (${round.kind}):** ${round.title} (${round.slides.length} slides)${delta}`,
      );
    }
    lines.push('');
  }

  return lines;
}

export function compileLivingDecisionLedger(session: SessionState): string {
  const decisions = Object.values(session.decisions);
  const locked = decisions.filter((d) => d.resolution?.conviction === 'locked');
  const leaning = decisions.filter((d) => d.resolution?.conviction === 'leaning');
  const open = decisions.filter((d) => !d.resolution || d.resolution.conviction === 'open');

  const lines: string[] = [
    `# Living Decision Ledger: ${formatInlineText(session.title)}`,
    '',
    `- **Session ID:** \`${session.sessionId}\``,
    `- **Workspace:** ${formatCodeSpan(session.workspacePath)}`,
    `- **Phase:** \`${session.phase}\``,
    `- **Rounds Completed:** ${session.rounds.length}`,
    `- **Last Updated:** ${session.updatedAt}`,
    '',
    '## Agent Revisit Contract',
    '',
    '> **Read this before writing code.** Decisions below carry explicit firmness levels so downstream',
    '> implementation agents know what is fixed law versus a revisitable working default.',
    '>',
    '> 1. **Locked Invariants (`locked`):** Treat as hard constraints. Do not deviate without explicit user sign-off.',
    '> 2. **Working Defaults (`leaning`):** Follow by default, **but pause and ask the user** if real code',
    '>    reveals awkward workarounds, unexpected coupling, or a cleaner design. Never hack around a tentative call.',
    '> 3. **Open Seams / Spikes (`open`):** Do not cement irreversible architecture around these. Isolate behind a',
    '>    clean boundary or run a short timeboxed spike and confirm before committing.',
    '',
    ...renderTensionsSection(getHighStakesTensions(session)),
    ...renderApprovalNotes(session),
    ...renderDecisionGroup('## Locked Invariants (`locked`)', locked, '_None locked yet._'),
    ...renderDecisionGroup(
      '## Working Defaults (`leaning` — Revisit If Friction Appears)',
      leaning,
      '_None._',
    ),
    ...renderDecisionGroup('## Open Seams & Spikes (`open`)', open, '_None._'),
    ...renderSupportingContext(session),
  ];

  return lines.join('\n');
}
