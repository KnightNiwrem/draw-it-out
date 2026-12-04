import type { RoundDraft } from '../src/types.ts';

export function makeRoundOneDraft(): RoundDraft {
  return {
    kind: 'initial',
    title: 'Session Storage & Wakeup Architecture',
    slides: [
      {
        id: 'context-overview',
        kind: 'context',
        title: 'Current Repository Touchpoints',
        summary:
          'Silent discovery verified existing Bun + Biome conventions and zero runtime deps.',
        visuals: [
          {
            kind: 'flow',
            title: 'Current vs Target Boundary',
            direction: 'LR',
            nodes: [
              {
                id: 'agent',
                label: 'Coding Agent',
                detail: 'CLI calls',
                tone: 'accent',
                group: 'Host',
              },
              {
                id: 'store',
                label: 'Session Store',
                detail: '~/.draw-it-out',
                tone: 'neutral',
                group: 'Host',
              },
              { id: 'deck', label: 'Local Deck', detail: '127.0.0.1', tone: 'success' },
            ],
            edges: [
              { from: 'agent', to: 'store', label: 'round add' },
              { from: 'store', to: 'deck', label: 'SSE push', style: 'dashed' },
            ],
          },
          {
            kind: 'code',
            title: 'Derived Tension Helper',
            filePath: 'src/types.ts',
            language: 'ts',
            code: "export function hasHighStakesTension(d: DecisionRecord): boolean {\n  return d.doorType === 'one-way' && d.resolution?.conviction !== 'locked';\n}",
          },
        ],
        findings: [
          {
            label: 'Zero-dependency Node 22+ & Bun parity',
            detail:
              'Using node:* built-ins and erasable TypeScript avoids any install step for skill users.',
            fileRefs: ['tsconfig.json', 'bin/draw-it-out'],
          },
        ],
      },
      {
        id: 'proposal-flow',
        kind: 'mental-model',
        title: 'Proposed Zero-Bounce Wakeup Loop',
        summary:
          'Browser POST records feedback atomically; CLI wait pops unacknowledged submissions.',
        visuals: [
          {
            kind: 'sequence',
            title: 'Feedback Wakeup Sequence',
            participants: [
              { id: 'agent', label: 'Agent' },
              { id: 'server', label: 'Loopback Server' },
              { id: 'browser', label: 'Browser' },
            ],
            steps: [
              { from: 'agent', to: 'server', label: 'wait --timeout 240' },
              {
                from: 'browser',
                to: 'server',
                label: 'POST /api/feedback',
                note: 'Batched answers',
              },
              { from: 'server', to: 'agent', label: 'Submission JSON', style: 'dashed' },
            ],
          },
          {
            kind: 'html',
            title: 'Approval Guard Wireframe',
            heightPx: 180,
            html: '<div style="padding:12px;border:1px solid #fdba8c;border-radius:8px;background:#fff7ed;"><strong>One-Way Door Guard</strong><p>Warn before approving unresolved one-way doors.</p></div>',
          },
        ],
        proposedFlow: [
          'Agent writes Round 1 draft JSON and publishes via CLI.',
          'Loopback server broadcasts session snapshots over SSE.',
          'User submits batched decisions, comments, and assumption challenges.',
        ],
      },
      {
        id: 'decision-storage',
        kind: 'decision',
        title: 'Where Should Session State Live?',
        summary: 'Decide whether session state stays outside target repositories.',
        visuals: [
          {
            kind: 'comparison',
            title: 'Storage Tradeoffs',
            columns: [
              {
                id: 'home-dir',
                label: '~/.draw-it-out/sessions',
                summary: 'External per-user session directory',
                recommended: true,
                pros: ['Zero .gitignore churn', 'Works across repos'],
                cons: ['Requires explicit export to commit ledger'],
              },
              {
                id: 'repo-local',
                label: '.draw-it-out/ in repo',
                summary: 'Hidden directory inside workspace',
                pros: ['Co-located with source files'],
                cons: ['Noisy git status unless ignored'],
              },
            ],
          },
          {
            kind: 'svg',
            title: 'Firmness Scale',
            svg: '<svg viewBox="0 0 300 80" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="15" width="85" height="45" rx="6" fill="#ecfdf3" stroke="#166534"/><text x="52" y="42" text-anchor="middle" font-size="12">Locked</text></svg>',
          },
        ],
        deepDiveMarkdown:
          '### Why external storage wins\n- Keeps **target repos** completely untouched.\n- Exports clean Markdown only on approval.',
        decision: {
          id: 'session-storage',
          title: 'Session Storage Location',
          question: 'Should sessions live under ~/.draw-it-out/sessions or inside target repos?',
          whyAsking: 'Changing storage paths later affects existing user sessions and tooling.',
          doorType: 'one-way',
          recommendedOptionId: 'home-dir',
          recommendationRationale: 'Avoids polluting every target repository with temporary files.',
          options: [
            {
              id: 'home-dir',
              label: 'External ~/.draw-it-out/sessions',
              summary: 'Store state outside target repos with explicit Markdown export.',
              tradeoffs: ['Requires running export to commit the final ledger'],
            },
            {
              id: 'repo-local',
              label: 'Repo-local .draw-it-out/',
              summary: 'Store session files directly inside the target repo.',
              tradeoffs: ['Requires .gitignore entries in every target repo'],
            },
          ],
        },
      },
      {
        id: 'default-assumptions',
        kind: 'assumptions',
        title: 'Reversible Defaults Absorbed',
        summary: 'Low-stakes choices we defaulted to unless you want to override them.',
        assumptions: [
          {
            id: 'idle-timeout',
            statement: 'Auto-close idle loopback servers after 30 minutes with no open tabs.',
            rationale: 'Prevents zombie processes without interrupting active reviews.',
          },
          {
            id: 'export-markdown-only',
            statement: 'Export Living Decision Ledger as Markdown only in v1.',
            rationale: 'Keeps v1 lean while sessions remain viewable in the local deck.',
          },
        ],
      },
    ],
  };
}

export function makeRoundTwoDeltaDraft(): RoundDraft {
  return {
    kind: 'delta',
    title: 'Delta: Promote Idle Timeout & Confirm Storage',
    deltaSummary:
      'Promoted idle-timeout assumption into a decision and tightened storage contract.',
    slides: [
      {
        id: 'delta-model',
        kind: 'mental-model',
        title: 'Updated Lifecycle Plan',
        summary: 'Adjusted idle handling based on Round 1 feedback.',
        changesFromPriorRound: [
          'Made idle timeout configurable via --idle-minutes.',
          'Clarified explicit close command after export.',
        ],
        proposedFlow: [
          'Serve starts detached loopback server with configurable idle timeout.',
          'Export writes Living Decision Ledger and close stops the server.',
        ],
      },
      {
        id: 'decision-idle-policy',
        kind: 'decision',
        title: 'Server Idle Shutdown Policy',
        summary: 'Promoted from your Round 1 assumption challenge.',
        decision: {
          id: 'idle-policy',
          title: 'Server Idle Shutdown Policy',
          question: 'How long should an idle background server stay alive?',
          whyAsking: 'You challenged the 30-minute default.',
          doorType: 'two-way',
          recommendedOptionId: 'thirty-min',
          recommendationRationale: '30 minutes balances convenience and process hygiene.',
          promotedFromAssumptionId: 'idle-timeout',
          options: [
            {
              id: 'thirty-min',
              label: '30 minutes idle TTL',
              summary: 'Shut down after 30 minutes with no SSE clients.',
              tradeoffs: ['Re-run serve if returning much later'],
            },
            {
              id: 'manual-only',
              label: 'Manual close only',
              summary: 'Keep running until draw-it-out close is called.',
              tradeoffs: ['Risk of leftover background processes'],
            },
          ],
        },
      },
    ],
  };
}
