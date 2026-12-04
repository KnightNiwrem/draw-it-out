# Visual Briefing Guide (`references/visual-brief.md`)

Every slide accepts `visuals?: SlideVisual[]` — an array of **0, 1, or 2+ visuals**.

- **1 visual** renders full-width on the slide.
- **2 visuals** render side-by-side automatically (ideal for _Before vs. After_, _Architecture + Code_,
  or _Wireframe + Sequence_).

All six visual types render **100% offline** with zero CDN requests. Pick the tool that communicates
the idea with the fewest tokens and highest clarity.

---

## Choosing the Right Visual Tool

| Visual `kind` | Best For                                                                                                  | Why Pick It                                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `flow`        | System architecture, data pipelines, module boundaries, state graphs                                      | Compact JSON, guaranteed clean auto-layout SVG, supports swimlane `group` boxes and semantic node tones                         |
| `sequence`    | Request/response flows, auth handshakes, async wakeup loops, IPC protocols                                | Crisp actor lifelines, directional + dashed return arrows, and inline callout notes                                             |
| `comparison`  | Tradeoff matrices, evaluating 2–4 approaches side-by-side                                                 | Native accessible option cards with `recommended` highlight, `+` pros, and `−` cons                                             |
| `code`        | Real file touchpoints, TypeScript interfaces, config diffs, SQL schemas                                   | Monospace code block with `filePath` and `language` header                                                                      |
| `html`        | Low-fi UI wireframes, layout mockups, screen states, interactive form sketches                            | Rendered inside a strict sandboxed `<iframe sandbox="" srcdoc="...">` (`default-src 'none'`); great for visual layout proposals |
| `svg`         | Bespoke diagrams that don't fit `flow`/`sequence` (2×2 matrices, timelines, memory layouts, spatial maps) | Full SVG precision inside a strict sandboxed iframe                                                                             |

### Practical Heuristics

- Prefer **`flow`** and **`sequence`** over raw `svg` for boxes-and-arrows diagrams — they never
  suffer from overlapping text or clipped coordinates and consume far fewer tokens.
- Prefer **`comparison`** over hand-built HTML tables when comparing options.
- Use **`html`** whenever the user needs to _see_ a UI screen, modal, layout, or before/after
  wireframe. Keep inline `<style>` concise, neutral, and focused on hierarchy over polish.
- Use **`svg`** when spatial geometry matters (timelines, layered stacks, Venn/matrix diagrams).
  Always include an explicit `viewBox` and readable `>= 12px` font sizes.
- Pair **2 visuals** in `visuals: [before, after]` when proposing a refactor or UI redesign.

---

## Compact Schema Examples

### 1. `flow` — Architecture / Dataflow

```json
{
  "kind": "flow",
  "title": "Proposed Request Pipeline",
  "direction": "LR",
  "nodes": [
    { "id": "cli", "label": "CLI", "detail": "src/cli.ts", "tone": "accent", "group": "Local" },
    {
      "id": "state",
      "label": "State Store",
      "detail": "atomic JSON",
      "tone": "neutral",
      "group": "Local"
    },
    { "id": "ui", "label": "Deck UI", "detail": "SSE live sync", "tone": "success" }
  ],
  "edges": [
    { "from": "cli", "to": "state", "label": "round add" },
    { "from": "state", "to": "ui", "label": "watch -> SSE", "style": "dashed" }
  ]
}
```
Available `tone` values: `"neutral"`, `"accent"`, `"warning"`, `"success"`, `"muted"`.

### 2. `sequence` — Protocol / Lifecycle

```json
{
  "kind": "sequence",
  "title": "Zero-Bounce Feedback Wakeup",
  "participants": [
    { "id": "agent", "label": "Coding Agent" },
    { "id": "server", "label": "Loopback Server" },
    { "id": "browser", "label": "User Browser" }
  ],
  "steps": [
    { "from": "agent", "to": "server", "label": "wait --timeout 240" },
    {
      "from": "browser",
      "to": "server",
      "label": "POST /api/feedback",
      "note": "Batched decisions + notes"
    },
    { "from": "server", "to": "agent", "label": "Unacknowledged submission", "style": "dashed" }
  ]
}
```

### 3. `comparison` — Structured Tradeoffs

```json
{
  "kind": "comparison",
  "title": "Session Storage Location",
  "columns": [
    {
      "id": "external-home",
      "label": "~/.draw-it-out/sessions",
      "summary": "Keep session artifacts outside target repos",
      "recommended": true,
      "pros": ["Zero .gitignore churn in target repos", "Shared history across workspaces"],
      "cons": ["Needs explicit export step to commit ledger into repo"]
    },
    {
      "id": "repo-local",
      "label": ".draw-it-out/ in repo",
      "summary": "Store session files beside target code",
      "pros": ["Lives right next to code"],
      "cons": ["Pollutes git status unless ignored", "Risk of committing temporary drafts"]
    }
  ]
}
```

### 4. `code` — Real Signatures & Touchpoints

```json
{
  "kind": "code",
  "title": "Derived Tension Invariant",
  "filePath": "src/types.ts",
  "language": "ts",
  "code": "export function hasHighStakesTension(d: DecisionRecord): boolean {\n  return d.doorType === 'one-way' && d.resolution?.conviction !== 'locked';\n}"
}
```

### 5. `html` — Low-Fi Wireframe (Sandboxed)

```json
{
  "kind": "html",
  "title": "Proposed Approval Guard Wireframe",
  "heightPx": 220,
  "html": "<style>.card{border:1px solid #fdba8c;background:#fff7ed;padding:16px;border-radius:8px;max-width:420px;margin:auto} .row{display:flex;gap:8px;justify-content:flex-end;margin-top:12px} button{padding:6px 12px;border-radius:6px;border:1px solid #d1d5db;background:#fff}</style><div class=\"card\"><strong>1 One-Way Door Still Tentative</strong><p>Confirm or spike before cementing dependent code.</p><div class=\"row\"><button>Review Tensions</button><button style=\"background:#166534;color:#fff;border-color:#166534\">Approve Anyway</button></div></div>"
}
```

### 6. `svg` — Bespoke Diagram (Sandboxed)

```json
{
  "kind": "svg",
  "title": "Decision Firmness Spectrum",
  "svg": "<svg viewBox=\"0 0 480 110\" xmlns=\"http://www.w3.org/2000/svg\"><rect x=\"10\" y=\"20\" width=\"140\" height=\"64\" rx=\"8\" fill=\"#ecfdf3\" stroke=\"#166534\" stroke-width=\"1.5\"/><text x=\"80\" y=\"50\" text-anchor=\"middle\" font-size=\"13\" font-weight=\"700\" fill=\"#14532d\">Locked</text><text x=\"80\" y=\"68\" text-anchor=\"middle\" font-size=\"11\" fill=\"#166534\">Hard invariant</text><rect x=\"170\" y=\"20\" width=\"140\" height=\"64\" rx=\"8\" fill=\"#fff9eb\" stroke=\"#9a5b00\" stroke-width=\"1.5\"/><text x=\"240\" y=\"50\" text-anchor=\"middle\" font-size=\"13\" font-weight=\"700\" fill=\"#9a5b00\">Leaning</text><text x=\"240\" y=\"68\" text-anchor=\"middle\" font-size=\"11\" fill=\"#9a5b00\">Pause if friction</text><rect x=\"330\" y=\"20\" width=\"140\" height=\"64\" rx=\"8\" fill=\"#f7f0ff\" stroke=\"#6b21a8\" stroke-width=\"1.5\"/><text x=\"400\" y=\"50\" text-anchor=\"middle\" font-size=\"13\" font-weight=\"700\" fill=\"#6b21a8\">Open / Spike</text><text x=\"400\" y=\"68\" text-anchor=\"middle\" font-size=\"11\" fill=\"#6b21a8\">Keep seam loose</text></svg>"
}
```

> **Sandbox note:** `html` and `svg` visuals always render inside `<iframe sandbox="" srcdoc="...">`
> with `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:`.
> Scripts and external URLs are intentionally blocked.
