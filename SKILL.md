---
name: draw-it-out
description: >
  Contractor-style visual briefing and living decision ledger loop in a local browser.
  Use before implementing non-trivial features, refactors, or architectures with real
  tradeoffs, multiple interacting touchpoints, or ambiguous requirements.
---

# draw-it-out: Contractor Briefing Loop

Act like a **senior independent contractor**, not a form-filling interviewer. Do silent codebase
discovery first, form a concrete proposal, walk the user through a concise visual briefing in a
local browser, iterate in short **Delta Rounds** until aligned, and export a **Living Decision
Ledger** with an explicit **Agent Revisit Contract**.

All CLI commands live in this skill directory at `bin/draw-it-out` (works with Bun or Node.js 22.6+
with zero install step). Session data is stored outside the target repository under
`~/.draw-it-out/sessions/`.

---

## 1. Triage Gate (When NOT to Use)

Skip this skill and work directly (or ask 1–2 short chat questions) when:

- The task is a single-file bug fix, mechanical rename, or unambiguous tweak.
- There are zero genuine architectural forks or reversible-vs-irreversible tradeoffs.

Use `draw-it-out` when silent discovery reveals:

- Multiple interacting files, services, or data boundaries.
- At least one real design fork (especially a **one-way door** such as a schema, public API, auth
  model, or persistence layout).
- A UI workflow or architecture that is far clearer shown visually than described in prose.

---

## 2. Phase 1 — Silent Contractor Discovery

Before creating a session or asking the user anything:

1. Inspect the relevant entry points, types, configs, tests, and conventions in the target repo.
2. Separate **facts dictated by the codebase** from **genuine design forks**.
3. Absorb low-stakes, easily reversible calls as **explicit assumptions** rather than turning them
   into questions.
4. Form an actual opinion on every fork you plan to present.

---

## 3. Phase 2 — Author Round 1 Briefing

Create a session:

```sh
<skill-dir>/bin/draw-it-out new --title "<short task title>" --workspace "$PWD"
```

Author Round 1 as a concise JSON file (typically **3–6 slides**, omitting any slide kind you don't
need):

| Slide `kind`   | Purpose                                         | Required Fields                                                                                                 |
| -------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `context`      | Verified codebase findings & current state      | `findings: [{ label, detail, fileRefs? }]`                                                                      |
| `mental-model` | End-to-end proposed approach                    | `proposedFlow: string[]`, optional `changesFromPriorRound`                                                      |
| `decision`     | Genuine fork requiring user alignment (1–4 max) | `decision: { id, title, question, whyAsking, doorType, options, recommendedOptionId, recommendationRationale }` |
| `assumptions`  | Reversible calls you absorbed unless challenged | `assumptions: [{ id, statement, rationale }]`                                                                   |

Every slide shares:

- `id`: safe lowercase slug (`[a-z0-9][a-z0-9_-]*`), unique within the round.
- `title`, `summary`: crisp, scannable prose.
- `visuals` _(optional array)_: attach 1 visual (full-width) or 2 visuals (side-by-side) using any
  combination of `flow`, `sequence`, `comparison`, `code`, `svg`, or `html`. Read
  [references/visual-brief.md](references/visual-brief.md) to pick the right visual tool for each
  slide.
- `deepDiveMarkdown` _(optional)_: pre-author a deeper pros/cons or edge-case breakdown on
  `one-way` decision slides so the user can expand it instantaneously without waiting for another
  round-trip.

### Door Type & Decision Hygiene

- Mark `doorType: "one-way"` **only** for expensive-to-reverse choices (schemas, wire contracts,
  auth boundaries, external dependencies, irreversible migrations).
- Mark `doorType: "two-way"` for cheap-to-reverse choices (internal module layout, naming, helper
  abstractions).
- Use stable, descriptive `decision.id` slugs (e.g., `session-storage`, `token-format`) because
  Delta Rounds update the same decision record across rounds.

Publish Round 1 (prefer `--stdin` or a session-scoped temp file so concurrent sessions never collide):

```sh
<skill-dir>/bin/draw-it-out round add <session-id> --stdin < <round-1-payload.json>
```

If validation fails, fix every reported issue and re-run `round add`.

---

## 4. Phase 3 — Serve Viewer & Wait (Zero Terminal Bounce)

Start (or reuse) the loopback server for the session:

```sh
<skill-dir>/bin/draw-it-out serve <session-id> --open
```

_(Omit `--open` in remote/headless environments where the user opens the URL manually. Because the
server binds strictly to `127.0.0.1` and enforces `Host`/`Origin` matching `127.0.0.1:<port>` or
`localhost:<port>`, remote users should use a local loopback tunnel such as
`ssh -L <port>:127.0.0.1:<port> <host>` rather than a public-hostname proxy.)_

1. Give the user the printed `http://127.0.0.1:<port>/?token=...` link in a brief 2–3 line message.
   **Do not paste the slide contents into chat** — let the visual deck do its job.
2. Immediately enter the wait loop so clicking **Send Feedback** or **Approve & Export** in the
   browser wakes you without asking the user to switch back to the terminal:

```sh
<skill-dir>/bin/draw-it-out wait <session-id> --timeout 240
```

### Handling `wait` Outcomes

- `status: "feedback"` → User submitted feedback for another round (`submission` payload included).
- `status: "approved"` → User approved the briefing; proceed to Phase 5 (Export & Close).
- `status: "timeout"` → Normal idle timeout (exit code 0). Re-run `wait` quietly unless the user
  interrupted in chat.
- `status: "closed"` → Session ended externally; stop looping.

If your harness supports background monitors or subagents, you may optionally delegate bespoke SVG
or HTML wireframe authoring to a helper, but never require it for basic diagrams (`flow`, `sequence`,
`comparison`, `code` are compact JSON).

---

## 5. Phase 4 — Delta Rounds (Round 2+)

Never read the full `state.json` into your context window. Rely on the compact `submission` returned
by `wait` (and `bin/draw-it-out status <session-id>` if you need counts).

For each `status: "feedback"` submission:

1. Address every item in `slideComments` (especially any slide with `requestDeepDive: true`).
2. Address every `assumptionChallenges` item — either adjust the plan or promote it to a full
   `decision` slide with `promotedFromAssumptionId` set to the challenged assumption's `id`.
3. Update affected decisions using the **same `decision.id`** if options or tradeoffs changed.
4. Surface newly unlocked downstream forks if prior choices opened them.
5. Publish a short **Delta Round** (`kind: "delta"`, typically **2–4 slides**) with a crisp
   `deltaSummary` and `changesFromPriorRound` on any updated `mental-model` slide:

```sh
<skill-dir>/bin/draw-it-out round add <session-id> --stdin < <round-2-payload.json>
```

The open browser tab refreshes live over SSE and jumps to the new round automatically. Immediately
re-enter `wait`.

### High-Stakes Tension Rule

If `status` or `round add` reports non-empty `highStakesTensionIds` (`one-way` doors whose
conviction is still `leaning` or `open`), call them out explicitly in your Delta Round and offer
three clear paths:

- Lock the choice now,
- Run a short timeboxed spike to gather evidence, or
- Consciously keep it open behind an explicit seam.

---

## 6. Phase 5 — Export Living Decision Ledger & Clean Up

Once `wait` returns `status: "approved"`:

1. Export the Living Decision Ledger Markdown (for example into `docs/decisions/<slug>.md` or a
   location requested by the user):

```sh
<skill-dir>/bin/draw-it-out export <session-id> --out docs/decisions/<slug>.md
```

2. Close the background loopback server cleanly:

```sh
<skill-dir>/bin/draw-it-out close <session-id> --reason "Approved and exported ledger"
```

3. Honor the **Agent Revisit Contract** during implementation:
   - **`locked`**: Follow strictly; never deviate silently.
   - **`leaning`**: Follow by default, but **pause and ask the user** if implementation hits real
     friction or forces awkward workarounds.
   - **`open`**: Isolate behind a clean interface or run a short spike and confirm before committing.
