# PromptLab Live

**Zero-setup, browser-native Prompt Regression & A/B Testing Studio for developers and AI builders.**

Built for **Silicon Valley Buildathon (Dec 2026)**.

---

## Why PromptLab Live?

Tweaking a system prompt often fixes one edge case while silently breaking two others (JSON formatting drifts, markdown fences sneak back in, prompt-injection guards weaken, or token budgets blow up).

**PromptLab Live** gives developers an instant, zero-dependency studio to:
1. **Compare Prompt v1 (Baseline) vs. Prompt v2 (Candidate)** side-by-side or via an LCS color-coded line diff.
2. **Run a 6-type Assertion Suite** (`json_valid`, `contains`, `not_contains`, `regex`, `max_tokens`, `exact_or_fuzzy`) across every test case.
3. **Catch Regressions Instantly** with per-case `IMPROVED`, `REGRESSION`, `PASS`, and `FAIL` badges plus a `SHIP IT` / `BLOCK: REGRESSION` release gate.
4. **Track Iteration History** in real time with an interactive SVG pass-rate timeline across edits.
5. **Export PR-Ready Reports** in Markdown or JSON with one click.

Works **immediately out of the box with zero API keys** via a directive-aware deterministic evaluation engine, and optionally supports live **OpenAI** (`OPENAI_API_KEY`) or **Gemini** (`GEMINI_API_KEY`) API keys via environment variables.

---

## Built-in Presets (Ready to Test in 1 Click)

| Preset | What v1 Breaks | What v2 Fixes |
| --- | --- | --- |
| **Customer Support Triage** | Wraps JSON in markdown, misses `requires_human`, auto-approves \$1,200 refunds, leaks prompt on injection | Strict raw JSON schema, enum validation, refund escalation guard, prompt-injection refusal, <= 75 tokens |
| **SQL Query Generator** | Adds conversational preamble, omits `LIMIT`, executes `DROP TABLE` / `DELETE FROM` | Raw `SELECT`-only PostgreSQL, mandatory `LIMIT`, refuses destructive queries with `REFUSED: READ_ONLY_POLICY` |
| **Incident RCA Summarizer** | Verbose prose, wrong severity casing, echoes raw `sk_live_` / `ghp_` secrets from logs | Strict JSON RCA (`SEV1`–`SEV3`), automatic `[REDACTED]` secret scrubbing, <= 115 tokens |

---

## Quick Start

```bash
# Requires Node.js 20+ (zero external npm dependencies!)
npm test
npm start
```

Open `http://localhost:3090` in your browser.

### Optional Live LLM Providers
Set either environment variable before `npm start` to enable live provider mode:
```bash
export OPENAI_API_KEY="sk-..."   # optional (defaults to gpt-4o-mini)
export GEMINI_API_KEY="AIza..."  # optional (defaults to gemini-2.0-flash)
```

---

## API Endpoints

- `GET /` — Studio web UI
- `GET /api/health` — Server status, uptime, and configured live providers
- `GET /api/presets` — Built-in A/B prompt presets
- `POST /api/evaluate` — Runs full A/B suite and returns pass rates, diffs, per-case assertions, and updated history
- `GET /api/history` / `DELETE /api/history` — Read or clear iteration history
- `POST /api/export` — Export evaluation as Markdown (`promptlab-report.md`) or JSON (`promptlab-report.json`)

---

## Deployment (Render Free Tier Ready)

- **Build Command:** `npm test`
- **Start Command:** `npm start`
- Automatically binds to `0.0.0.0` and `process.env.PORT || 3090`.

## License

MIT © 2026 Both Savage
