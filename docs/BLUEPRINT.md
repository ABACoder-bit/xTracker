# Project Blueprint: xTracker · v1 · 2026-12-13

### 1. Snapshot
**xTracker** is a personal, cross-platform PWA (iPhone, Android, Linux, Windows) hosted on GitHub Pages that turns scattered thoughts, recurring habits, and multi-horizon goals into a dependency-linked 3D life-graph and active task compass. Built for solo personal use, it eliminates free-time decision paralysis by actively recommending the single best task or habit for your current time window and mood/energy. We build **engine-first and UI-decoupled**: encrypted vault + GitHub sync first, then schemas/graph/adaptive scoring, then local daily flows (3A), BYOK Gemini triage (3B), and finally the 3D galaxy and macro rituals.

### 2. Done When & Not Doing
- **Done when (v1.0):**
  - Deployed static PWA at `https://abacoder-bit.github.io/xTracker/` with all CI checks (`typecheck`, `lint`, `test`, `build`) passing.
  - Zero-knowledge client-side encryption (AES-GCM-256, non-extractable `CryptoKey` in IndexedDB) syncs append-only `/inbox/`, `/graph.enc.json`, and `/habits.enc.json` against the private `xTracker_Data` repo using a Fine-Grained PAT.
  - Offline Quick Brain Dump, Fast Merge & Triage (manual in 3A, BYOK Gemini + ~100-token stateless preference summary in 3B), Weekday Compass with online weight learning and Reroll/Quick-Win toggle, post-completion time logging, and 3D galaxy + Weekend/Quarterly rituals all pass automated tests and a fresh-context spec review.
- **Not doing (anti-goals):**
  - No custom backend server, database, or local LLM hosting.
  - No passive linear to-do list or Obsidian-like manual vault UX.
  - No annual horizon tracking, upfront countdown timers, or LLM automation-vs-manual analysis (pinned to backlog).
  - No plaintext personal data committed to git or sent to unencrypted storage; no automated tests writing to `../xTracker_Data/`.

### 3. Constraints & Assumptions
- **Team & budget:** Solo developer; zero hosting cost (GitHub Pages + private GitHub repo); zero LLM cost through Phase 3A; BYOK Gemini API only in Phase 3B (moving to ZDR cloud provider for production).
- **Sensitivity:** Personal life goals, tasks, habits, and thoughts — strictly encrypted on-device before leaving the browser; PAT, passphrase, and LLM keys never stored in repo files, logs, or commits.
- **Adopted defaults (locked in):**
  1. `npm` + **Vitest** + `fake-indexeddb`.
  2. Edit freely inside `xTracker/`; ask before installing dependencies, touching `../xTracker_Data/`, pushing, or deploying.
  3. Phase 3 split into **3A** (100% local/zero-LLM) and **3B** (BYOK Gemini triage + ~15–20 case eval set).
  4. GitHub Actions CI (`.github/workflows/deploy.yml`) gating PRs/pushes and auto-deploying `dist/` to GitHub Pages (`base: '/xTracker/'`).
  5. Default **2 active initiatives per domain** WIP cap (user-configurable); **PBKDF2-SHA256 (600k iterations)** with a vault-level 16-byte salt (shared across vault files so the single cached non-extractable `CryptoKey` decrypts everything without re-entering the passphrase) + fresh 12-byte random IV per write; automated tests mock GitHub API only.

### 4. Setup at a Glance
| Component | Decision | Trigger (why) | Cost / Risk |
| :--- | :--- | :--- | :--- |
| **Tool** | Antigravity CLI (Linux / bash) | Active environment with sandbox + sub-agents | Low; note `xTracker/AGENTS.md` auto-loads when CWD is inside `xTracker/` |
| **Instructions file** | `xTracker/AGENTS.md` (<60 lines) | Default rung (1) — exact commands, invariants, anti-goals | Tiny standing context |
| **Connections** | `git` CLI only for now (`gh` optional later) | Local repo ops; no MCP connectors needed in v1 | Zero standing context |
| **Procedures** | None for v1 | No repeated 3× prompt yet (revisit when release/eval repeats) | Zero upkeep |
| **Enforcement** | GitHub Actions CI + sandbox + `AGENTS.md` rules | Must-always pass `typecheck`/`lint`/`test`/`build` before deploy | 1 small workflow YAML (added in Phase 1 Task 1) |
| **Sub-agents** | 1 read-only `reviewer` sub-agent (plus built-in `research`) | Fresh-context review against `docs/SPEC.md` at phase boundaries | Used only at phase end |
| **Parallel work** | None for v1 | Single writer avoids conflicting schema/engine choices | Avoids merge/token overhead |
| **Models** | Default planning/execution models; lighter model for simple bulk lookups | Keep defaults until a trigger appears | Balanced cost/quality |

### 5. How Work Flows
```mermaid
flowchart LR
  S["Read AGENTS.md + docs/SPEC.md"] --> P["Plan small task"]
  P --> B["Implement + unit tests in xTracker/"]
  B --> V["Run typecheck + lint + test + build"]
  V -->|"Pass"| C["Commit (human OK before push/deps)"]
  V -->|"Fail"| B
  C -->|"End of Phase"| R["Fresh-context read-only reviewer vs SPEC.md"]
  R -->|"Gaps"| B
  R -->|"Clean"| D["Push -> CI gates -> GitHub Pages deploy"]
```

### 6. Connections
| System | CLI / API / Connector | Scope | Access | Setup step | Trifecta note |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **GitHub (`xTracker`)** | `git` CLI (and GitHub Actions) | App source & Pages deploy | Local commit; push on human approval | Remote `origin` already configured | No untrusted external web content ingested in coding sessions |
| **GitHub (`xTracker_Data`)** | Browser REST API (runtime only, via user's Fine-Grained PAT) | Private data repo | Not touched by agent/tests; runtime read/write scoped to single repo | User enters PAT in app onboarding UI | Agent never handles live PAT or real private payloads |
| **Gemini / ZDR LLM API** | Browser fetch (runtime only, Phase 3B) | BYOK triage prompts | Not connected to dev agent | User enters API key in app settings | Stateless ~100-token summary only; no raw vault dump |

### 7. Sub-Agents
- **`reviewer` (phase-end verification):**
  - *Trigger:* At the end of each phase (1, 2, 3A, 3B, 4) before merging/deploying.
  - *Tools:* Read and search only (no edits).
  - *Model:* Inherit default.
  - *Output contract:* Ranked correctness gaps vs. `docs/SPEC.md` with `file:line` references, missing edge-case tests, and invariant violations (skip style nitpicks).
- Built-in `research` sub-agent is available for broad read-only lookups if needed; no other custom sub-agents in v1.

### 8. Procedures & Enforcement
- **CI Gate & Deploy (`.github/workflows/deploy.yml`, created in Phase 1 Task 1):** Triggered on every PR and push to `main`; blocks Pages deployment unless `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` all pass.
- **Autonomy boundaries (enforced by sandbox + `AGENTS.md`):** Free edits inside `xTracker/`; explicit user approval required before `npm install` of new packages, any write to `../xTracker_Data/`, `git push`, or deploy actions.
- **Reusable procedures:** None in v1 (add a skill only once a multi-step prompt such as Phase 3B triage eval runs repeats 3×).

### 9. Verification
| Check | Command (run inside `xTracker/`) | Enforced where |
| :--- | :--- | :--- |
| Typecheck | `npm run typecheck` (`tsc --noEmit`) | Every task + GitHub Actions CI |
| Lint | `npm run lint` (`eslint .`) | Every task + GitHub Actions CI |
| Unit tests (all) | `npm test` (`vitest run`) | Every task + GitHub Actions CI |
| Single test file | `npx vitest run <path>` | During task iteration |
| Production build | `npm run build` (`vite build`) | Every task + GitHub Actions CI |
| Spec conformance | Fresh-context `reviewer` sub-agent vs. `docs/SPEC.md` | End of each phase |

### 10. Operating Manual
- Always read `xTracker/AGENTS.md` and `xTracker/docs/SPEC.md` before coding; plan small steps before editing.
- Keep commits small and scoped to one verifiable task; checkpoint with a commit before risky refactors and roll back rather than patching a broken attempt.
- Require actual command + output evidence for every check (never just "tests pass").
- Start a **fresh session** between unrelated tasks or phases; if two correction attempts fail on the same bug, reset with one cleaner prompt.

### 11. Roadmap & First Three Tasks
- **Phase 1 — Foundation & Vault:** Vite + React + TS PWA scaffold, CI/Pages workflow, Web Crypto CSE + IndexedDB non-extractable key store, GitHub REST sync (`/inbox/`, `/graph.enc.json`, `/habits.enc.json`), Device Onboarding UI. *Done when:* Onboarding, encrypt/decrypt round-trip, and mocked GitHub sync/offline queue pass unit tests and CI builds Pages bundle.
- **Phase 2 — Core Engine:** Versioned TypeScript schemas (`schemaVersion`), 5-horizon/6-domain graph & separate habits store, dependency unlock resolver, Active Orbit WIP cap enforcement (default 2/domain), local adaptive scoring engine + online weight learning, post-completion time logging. *Done when:* Deterministic Vitest suite covers schema migration, unlock detection, WIP caps, weight updates, and scoring edge cases.
- **Phase 3A — Local Daily Flows (Zero-LLM):** Offline-capable Quick Brain Dump UI → `/inbox/`, manual Fast Merge & Triage UI → `/graph.enc.json` & `/habits.enc.json`, Weekday Execution Compass with Reroll vs. Quick-Win toggle and post-completion time prompt. *Done when:* Full capture → merge → recommend → complete → log-time loop works offline and synced with zero API keys.
- **Phase 3B — BYOK Gemini Triage:** Provider-agnostic LLM client (Gemini MVP → ZDR ready), ~100-token stateless preference summary builder, AI-assisted triage Q&A, plus a ~15–20 case triage eval suite. *Done when:* Triage suggestions validate against schema, respect WIP caps, and meet eval rubric.
- **Phase 4 — 3D Galaxy & Rituals:** `react-force-graph-3d` integration (fog-of-war / skill-tree styling, camera fly-to recommended node), Weekend Macro-Planning view, Quarterly Sit-Down Mode (3-month goals → 4 × 3-week cycles). *Done when:* 3D view renders synced graph smoothly and rituals update cycles without corrupting state.

**Phase 1 — First Three Verifiable Tasks:**
1. **Scaffold & CI:** Initialize Vite + React + TS + `vite-plugin-pwa` + `zustand` + Vitest + `fake-indexeddb` + ESLint in `xTracker/` with `base: '/xTracker/'`, wire `typecheck`/`lint`/`test`/`build` scripts, add `.github/workflows/deploy.yml`, and verify all 4 checks pass. *(Remind user to enable **Settings → Pages → Source: GitHub Actions** when pushing `.github/workflows/deploy.yml`.)*
2. **Crypto & Local Vault:** Build the Web Crypto CSE module (PBKDF2-SHA256 600k + vault salt → non-extractable AES-GCM-256 `CryptoKey` in IndexedDB, fresh 12-byte IV per write, versioned encrypted envelope) and IndexedDB storage for PAT/settings/offline queue, verified by Vitest unit tests.
3. **GitHub Sync & Onboarding UI:** Build the GitHub REST client (append-only `/inbox/` writes, SHA-checked `/graph.enc.json` & `/habits.enc.json` read/write, offline queue flush, mocked in Vitest) and the Device Onboarding screen (Repo URL, Fine-Grained PAT, Master Passphrase, optional LLM key).

### 12. Files to Create (Upon Approval)
- `xTracker/docs/SPEC.md` — Clean, consolidated v1.0 specification merged from `project_plan.md` plus our locked operational defaults.
- `xTracker/docs/BLUEPRINT.md` — This approved Project Blueprint.
- `xTracker/AGENTS.md` — Strictly under 60 lines: exact commands, workspace layout (`../xTracker_Data`), done-when checks, critical invariants (non-extractable `CryptoKey`, vault salt + fresh IV, append-only `/inbox/`), and anti-goals.

### 13. Open Questions & Revisit Triggers
- **Open questions (deferred cleanly to later phases):**
  - Exact GitHub Pages setting on `ABACoder-bit/xTracker`: enable **Settings → Pages → Source: GitHub Actions** once Task 1 pushes `.github/workflows/deploy.yml`.
  - Exact ZDR production LLM provider choice (decided after Phase 3B Gemini MVP proves the prompt/eval set).
- **Revisit triggers:**
  - Agent gets a command or invariant wrong twice → tighten `xTracker/AGENTS.md`.
  - Same prompt typed a third time (e.g., triage eval run or release check) → add a skill in `.agents/skills/`.
  - Side task floods context → add a dedicated sub-agent.
  - Something must happen every time locally → add a git hook or Antigravity hook.
  - Anything unused for two weeks → remove it.
