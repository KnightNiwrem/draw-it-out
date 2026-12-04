# draw-it-out

An open-source, agent-agnostic **Agent Skill** for running a **Contractor Briefing Loop** in a
local browser — replacing interrogation-style Q&A and rigid ADRs with visual proposals, delta
rounds, and a **Living Decision Ledger**.

The repository root _is_ the installable skill folder (compatible with Claude Code, Codex, Gemini
CLI, Antigravity CLI, Cursor, and Copilot). It requires **zero runtime npm dependencies** and runs
directly from TypeScript on **Node.js 22.6+** or **Bun**.

## How It Works

1. **Silent Discovery:** The agent inspects the codebase first, absorbs low-stakes reversible
   defaults as explicit assumptions, and prepares a grounded Round 1 briefing.
2. **Local Browser Briefing:** A loopback-only HTTP + SSE server (`127.0.0.1`, per-session token,
   sandboxed iframes) renders structured findings, diagrams (`flow`, `sequence`, `comparison`,
   `code`, sandboxed `svg`, and sandboxed `html` wireframes), decisions, and assumptions.
3. **Door Type × Conviction:** Every decision distinguishes **one-way** (expensive to reverse) from
   **two-way** (reversible) doors and captures user firmness (`locked`, `leaning`, `open`), flagging
   unresolved high-stakes tensions before sign-off.
4. **Delta Rounds:** One batched **Send Feedback** click wakes the agent directly (no terminal
   bounce). Round 2+ appends focused delta decks showing what changed and what unlocked.
5. **Living Decision Ledger Export:** Compiles the aligned session into a Markdown ledger headed by
   an **Agent Revisit Contract** telling future coding agents what is a hard invariant versus a
   working default they should pause and revisit if code hits friction.

## Installing as an Agent Skill

Clone this repository into your agent's skills directory (for example `~/.agents/skills/draw-it-out`
or `.agents/skills/draw-it-out`). No `npm install` or build step is needed to run the skill — the
CLI executes directly via `bin/draw-it-out` using Bun or Node.js 22.6+.

Session files are stored outside target repositories under `~/.draw-it-out/sessions/` (override with
`DRAW_IT_OUT_HOME` or `--home <dir>`).

## CLI Quick Reference

```sh
./bin/draw-it-out new --title "Auth refactor" --workspace /path/to/repo
./bin/draw-it-out round add <session-id> --file round-1.json
./bin/draw-it-out serve <session-id> --open
./bin/draw-it-out wait <session-id> --timeout 240
./bin/draw-it-out status <session-id>
./bin/draw-it-out feedback <session-id>
./bin/draw-it-out export <session-id> --out docs/decisions/auth-refactor.md
./bin/draw-it-out close <session-id>
./bin/draw-it-out list
```

## Development

Install [Bun](https://bun.sh/docs/installation) 1.4.5, then install dev dependencies:

```sh
bun install --frozen-lockfile
```

### Commands

- `bun run test` — run unit and loopback server integration tests
- `bun run test:e2e` — run headless Chromium E2E tests against `ui/deck.html`
- `bun run check` — type-check full project and portable Node-only `src/` target
- `bun run lint` — lint files with Biome
- `bun run fmt:check` / `bun run fmt` — check or format files with Biome
