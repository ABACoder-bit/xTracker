# xTracker — 3D Life-Graph & Task Compass

**xTracker** is a personal, zero-knowledge, cross-platform Progressive Web App (PWA) hosted on GitHub Pages that turns scattered thoughts, recurring habits, and multi-horizon goals into a dependency-linked **3D life-graph** and an active **Weekday Execution Compass**.

Instead of a passive to-do list where you spend your free time deciding *what* to do, xTracker recommends the single best unlocked task or due habit for your available time window and current energy/mood.

- **Live App:** `https://abacoder-bit.github.io/xTracker/` *(deployed via GitHub Actions on pushes to `main`)*
- **Private Data Repo:** `ABACoder-bit/xTracker_Data` *(sibling `../xTracker_Data/` locally — stores only client-side encrypted JSON envelopes)*
- **Core Docs:** [docs/SPEC.md](docs/SPEC.md) · [docs/BLUEPRINT.md](docs/BLUEPRINT.md) · [AGENTS.md](AGENTS.md)

---

## 1. Project Status (as of 2026-12-30 · v1.1 integrated)

All implementation phases (**Phases 1 → 4**), post-audit hardening, **data-safety patch (`xtracker-fixes.patch`)**, and **v1.1 focus features (`IDEAS.md`)** are **complete and verified by automated checks**. Only live manual end-to-end testing (real GitHub PAT sync, live Gemini API calls, and WebGL/iOS Safari PWA rendering) remains.

| Phase | Scope | Status |
| :--- | :--- | :--- |
| **Phase 1 — Foundation & Vault** | Vite + React + TS PWA (`base: '/xTracker/'`), CI/Pages workflow (`.github/workflows/deploy.yml`), Web Crypto AES-GCM-256 + PBKDF2-SHA256 (600k) non-extractable `CryptoKey` in IndexedDB, SHA-checked GitHub REST sync, Device Onboarding UI (anchors initial `/graph.enc.json` salt on first-device init). | Complete |
| **Phase 2 — Core Engine** | Versioned schemas (`schemaVersion`) & forward migrations, 5 horizons (no `annual`), 6 life domains, sequential/parallel DAG unlock & cycle detection, hard per-domain + total Active Orbit WIP caps (default `2`/domain, `3` total), local adaptive scoring engine + online weight learning, post-completion time logging & estimate calibration. | Complete |
| **Phase 3A — Local Daily Flows** | 100% local, zero-LLM offline Quick Brain Dump → append-only `/inbox/`, compaction-before-delete Fast Merge & Triage UI, Weekday Execution Compass with *Single + Reroll* vs. *Primary + Quick-Win* toggle, customizable base scoring weights panel, and deferred after-the-fact time logging. | Complete |
| **Phase 3B — BYOK Gemini Triage** | Provider-agnostic LLM client (`gemini` MVP + `openai_compatible_zdr` ready), ~100-token stateless preference summary builder, schema/WIP-guarded AI triage Q&A, and 18-case triage evaluation suite. | Complete |
| **Phase 4 — 3D Galaxy & Rituals** | Lazy-loaded `react-force-graph-3d` view with WebGL fallback, fog-of-war / skill-tree node styling, camera fly-to recommended node (habits kept separate), Weekend Macro-Planning view, and Quarterly Sit-Down Mode (90-day reflection → 4 × 3-week cycles + suggested review/rest week). | Complete |
| **v1.1 Data Safety & Focus** | Queue captures & cache edits locally on *any* GitHub failure (401/403/409/429/5xx); sync on `visibilitychange`; confirm before vault reset; total cap (`3` active initiatives across all domains); **Main / Small / Trial** slots; fixed **Main project boost** (`+0.25`, immune to weight learning); `want_to` / `have_to` / `feel_should` activation guard; `doneDefinition`; Done/Drop with optional `dropLesson` (dropped items unblock dependents). | Complete |

### Latest Automated Verification
- **Typecheck** (`npm run typecheck`): **PASS** (0 errors)
- **Lint** (`npm run lint`): **PASS** (0 errors/warnings)
- **Unit & E2E Tests** (`vitest run`): **PASS — 21/21 test files, 120/120 tests passed** (includes `dataSafety.test.ts` covering HTTP 401/403/409/429/500/503 queueing, online conflict resolution, total cap = 3, `feel_should` guard, Main slot boost, and `dropNodeWithLesson`)
- **Production PWA Build** (`vite build`): **PASS** (`base: '/xTracker/'`, lazy-split `Galaxy3DCanvas`, Workbox service worker precache generated)
- **Data Repo Safety:** `../xTracker_Data/` is untouched by automated tests (tests always mock GitHub and `fake-indexeddb`).

### Remaining Manual Testing Checklist
- [ ] Confirm `CI & Deploy to GitHub Pages` is green in the GitHub **Actions** tab and verify `https://abacoder-bit.github.io/xTracker/` loads and installs as a PWA.
- [ ] Create a Fine-Grained PAT scoped strictly to `ABACoder-bit/xTracker_Data` (`Contents: Read and write`) and complete onboarding on Device 1 (verify `graph.enc.json` appears encrypted on GitHub).
- [ ] Test offline Quick Brain Dump → reconnect flush → Merge & Triage → Weekday Compass → complete & log time → 3D Galaxy fly-to recommended node.
- [ ] Onboard Device 2 with the same passphrase and confirm it unlocks seamlessly and syncs the same encrypted graph/habits/weights.
- [ ] Test live BYOK Gemini API triage (optional — add key in **Vault** tab) and verify real WebGL rendering on desktop and mobile (iOS/Android).

---

## 2. The Core Idea

### Problem & Vision
- **Problem:** Decision paralysis during free time caused by too many open initiatives and ideas across life areas.
- **Solution:** An engine-first, game-oriented life OS that turns captures into a dependency-linked graph and actively recommends the **one best unlocked action right now** based on available time, mood/energy, urgency, downstream unlock leverage, active cycle, and staleness.
- **Anti-Goals:** No backend server, hosted database, or local LLM hosting; no passive linear to-do list or Obsidian-style manual vault UX; no annual horizon tracking; no upfront countdown timers; no plaintext personal data or secrets in git.

### 5 Actionable Horizons (No Annual Tracking)
1. **Life Goals** — North Stars / Galaxies
2. **6-Month Horizons** — Sectors
3. **Quarterly (3-Month) Goals** — Systems *(Quarterly Sit-Down Review)*
4. **3-Week Cycles / Initiatives** — 4 cycles per quarter *(WIP-capped per domain)*
5. **Atomic Tasks & Raw Ideas** — Nodes / Moons

### 6 Life Domains
- Work & Career Growth (`work_career`)
- Learning & Skill Building (`learning_skills`)
- Fun Projects & Open-Source / Technical Projects (`fun_projects`)
- Health & Fitness (`health_fitness`)
- Social & Relationships (`social_relationships`)
- Administrative & Life Maintenance (`admin_maintenance`)

### Execution States & Daily Loops
- **Active Orbit:** Hard per-domain WIP cap (default **2 active initiatives per domain**, configurable in Weekend Mode). Eligible for Weekday Compass recommendations.
- **Hibernating / Backlog:** Paused initiatives excluded from daily picks unless a hard deadline approaches.
- **Idea Vault:** Searchable, tagged catalog kept out of active execution guilt.
- **Recurring Habits (`/habits.enc.json`):** Stored separately from the 3D graph to avoid visual clutter, while surfaced by the Weekday Compass when due.
- **6 App Tabs:**
  1. **Compass** — Weekday Execution Compass, *Single + Reroll* vs. *Primary + Quick-Win* toggle, after-the-fact time logging, and collapsible **Scoring Weights & Adaptive Learning** sliders.
  2. **Galaxy 3D** — Interactive `react-force-graph-3d` view with fog-of-war states (`completed`, `unlocked`, `locked`), skill-tree badges, domain/status filters, and **Fly to Recommended**.
  3. **Brain Dump** — Frictionless offline-capable quick capture → append-only `/inbox/`.
  4. **Merge** — Anytime Fast Merge & Triage (manual zero-LLM or optional BYOK Gemini Q&A) with sequential/parallel dependency builder and WIP swap support.
  5. **Rituals** — **Weekend Mode** (cycle progress, WIP slot management, Idea Vault search/promote) and **Quarterly Sit-Down** (90-day reflection, 5-horizon alignment, generate 4 × 3-week cycles).
  6. **Vault** — Sync status, device ID, offline queue count, optional BYOK Gemini API key management, and local device reset.

---

## 3. Getting Started (Using the App)

1. **Create a Fine-Grained GitHub PAT**
   - GitHub → *Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token*.
   - Repository access: **Only select repositories** → pick your private `xTracker_Data` repo.
   - Permissions: **Contents: Read and write** (*Metadata: Read-only* is selected automatically).
2. **Open the App & Onboard**
   - Visit `https://abacoder-bit.github.io/xTracker/` (or install it to your home screen as a PWA).
   - Enter your private repo URL (`https://github.com/<owner>/xTracker_Data`), Fine-Grained PAT, and a **Master Passphrase** (min 8 chars).
   - Leave the Gemini API key blank for 100% local zero-LLM mode, or add one anytime in the **Vault** tab.
   - *First device:* initializes the vault and writes an initial encrypted `/graph.enc.json` to anchor the vault salt.
   - *Additional devices:* enter the **same Master Passphrase** to unlock and sync seamlessly.
3. **First 5-Minute Loop**
   - Go to **Rituals → Quarterly Sit-Down** to add a Life/Quarterly goal and generate 4 × 3-week cycles (optional).
   - Capture 2–3 thoughts in **Brain Dump**.
   - Triage them in **Merge** (route to Active Orbit, Hibernating, Idea Vault, or Habits).
   - Open **Compass**, pick your free time and energy, and get your first recommendation.

---

## 4. Getting Started (Local Development)

Requires **Node.js 22+** and `npm`. All commands run inside `xTracker/`:

```bash
cd xTracker
npm install
npm run dev        # Start local Vite dev server
```

### Verification Commands
```bash
npm run typecheck  # tsc --noEmit
npm run lint       # eslint .
npm test           # vitest run (20 files, 104 tests — mocks GitHub & IndexedDB)
npm run build      # vite build (outputs dist/ with base: '/xTracker/')
```

Run a single test file during iteration:
```bash
npx vitest run src/engine/scoring.test.ts
```

---

## 5. Architecture & Repository Map

```text
xTracker/
├── .github/workflows/deploy.yml   # CI gate (typecheck, lint, test, build) + Pages deploy
├── docs/
│   ├── SPEC.md                    # Locked v1.0 product & technical spec
│   └── BLUEPRINT.md               # Approved setup & phase blueprint
├── AGENTS.md                      # Concise AI-agent rules & invariants
└── src/
    ├── vault/                     # Web Crypto CSE (PBKDF2-SHA256 600k, AES-GCM-256) & IndexedDB
    ├── sync/                      # GitHub Contents REST client, offline queue, onboarding
    ├── engine/                    # Schemas, migrations, DAG resolver, WIP caps, adaptive scoring, time logging
    ├── flows/                     # Session sync, 409 conflict resolution, quick capture, merge/triage, compass actions
    ├── ai/                        # Provider-agnostic BYOK LLM client, stateless summary, triage validator, 18-case eval
    ├── galaxy/                    # Pure adapter converting GraphDocument to 3D fog-of-war scene data
    ├── rituals/                   # Weekend planning & Quarterly sit-down logic
    ├── store/                     # Zustand app store (serialized mutation queue)
    ├── components/                # React UI panels + lazy-loaded Galaxy3DCanvas
    └── e2e/                       # Full multi-device lifecycle test (mocked GitHub remote)
```

### Non-Obvious Security & Sync Invariants
- **Zero-Knowledge CSE:** PBKDF2-SHA256 (600,000 iterations) + vault-level 16-byte salt derives a **non-extractable AES-GCM-256 `CryptoKey`** stored in IndexedDB. Raw passphrases are never persisted.
- **Encrypted Envelope:** Every write uses a fresh random 12-byte IV: `{ schemaVersion, kdf, iv, ciphertext }`.
- **Append-Only `/inbox/`:** Quick captures write immutable `/inbox/<timestamp>-<device>-<nonce>.enc.json` files (never edited in place). Merge compacts into `/graph.enc.json` / `/habits.enc.json` *first*, and only deletes processed `/inbox/` files after compaction succeeds.
- **Optimistic Concurrency (`409 CONFLICT`):** Dirty graph/habits pushes send `expectedSha`; conflicts never silently overwrite remote data and surface a two-choice recovery card (*Pull Latest Remote* or *Force Push Local Changes*).
- **Stateless AI Context:** Phase 3B prompts inject only an aggregate ~100-token preference summary plus minimal node/cycle IDs—never raw credentials, node descriptions, or unreferenced Idea Vault notes.
- **Test Isolation:** Automated tests never read or write `../xTracker_Data/`.

---

## 6. Pinned Backlog (Out of v1.0)
- **Automation-vs-Manual Analysis:** Deferred to keep ZDR token usage low.
- **Mobile vs. Desktop 3D UX Tuning:** Progressive enhancement after live usage feedback.
