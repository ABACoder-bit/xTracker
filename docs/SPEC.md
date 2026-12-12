# xTracker — v1.0 Product & Technical Specification
**Status:** Locked v1.0 Spec · **Date:** 2026-12-13

## 1. Core Vision, Problem & Anti-Goals
- **Core Problem:** Too many open initiatives and rapid ideas across all areas of life cause **decision paralysis** during free time (spending free time deciding *what* to do instead of *doing* it).
- **Vision:** A personalized, open-world, game-oriented life-operating system (combining life planner, task compass, activity tracker, and idea vault) that turns scattered thoughts and long-term goals into a dependency-linked 3D graph that actively recommends **the one best thing to work on right now**.
- **Build Strategy:** **Engine-first, UI-decoupled.** Lock down the encrypted vault/sync layer, versioned schemas, dependency graph resolver, and adaptive recommendation engine first; layer daily flows, BYOK AI triage, and the 3D galaxy (`react-force-graph-3d`) iteratively on top.
- **Anti-Goals (Not Doing in v1.0):**
  - No passive linear to-do list or Obsidian-like manual vault UX where the user must still manually decide what to do.
  - No custom backend server, hosted database, or local LLM hosting.
  - No annual horizon tracking (dropped as too long for active execution).
  - No upfront countdown timers (after-the-fact time logging only).
  - No LLM automation-vs-manual analysis (pinned to future backlog to keep ZDR token usage low).
  - No plaintext personal data, PATs, passphrases, or API keys committed to git or logs; no automated tests reading/writing `../xTracker_Data/`.

## 2. Target Platforms, Stack & Tooling
- **Target Devices:** iPhone (iOS), Android, Linux, Windows.
- **Delivery:** Static cross-platform **Web App / PWA** hosted on **GitHub Pages** (`https://abacoder-bit.github.io/xTracker/`, Vite `base: '/xTracker/'`).
- **Frontend & Core Stack:**
  - **Framework:** Vite + React + TypeScript
  - **PWA & Local Persistence:** `vite-plugin-pwa` + IndexedDB (non-extractable `CryptoKey`, Fine-Grained PAT, settings, offline `/inbox/` capture queue)
  - **State Management:** `zustand`
  - **3D Visualization:** `vasturiano/react-force-graph` (`react-force-graph-3d`, Three.js / WebGL)
  - **UX Inspiration:** `rafreid/gsdview` (3D progress/blocker styling) and `EkinBarisC/forte` (offline-first PWA structure)
- **Tooling & Verification Gate:**
  - **Package Manager & Test Runner:** `npm` + **Vitest** + `fake-indexeddb`
  - **Checks:** `npm run typecheck` (`tsc --noEmit`), `npm run lint` (ESLint), `npm test` (`vitest run`), `npm run build` (`vite build`)
  - **CI/CD:** GitHub Actions (`.github/workflows/deploy.yml`) running all 4 checks on PRs and pushes to `main`, and auto-deploying `dist/` to GitHub Pages on pushes to `main`.

## 3. Goal Hierarchy, Life Domains & WIP Control
Nodes map across five actionable horizons:
1. **Life Goals** (North Stars / Galaxies)
2. **6-Month Horizons** (Sectors)
3. **Quarterly (3-Month) Goals** (Systems — anchored by a **Quarterly Sit-Down Review** ritual)
4. **3-Week Cycles / Initiatives** (4 cycles per quarter — covers tech builds, job hunting, flat hunting, health, social, admin)
5. **Atomic Tasks & Raw Ideas** (Nodes / Moons)

**Life Domains Covered:**
- Work & Career Growth (e.g., job hunting, skill building)
- Learning & Skill Building
- Fun Projects & Open-Source / Technical Projects
- Health & Fitness
- Social & Relationships
- Administrative & Life Maintenance (e.g., finding a better flat)

**Initiative & Idea States (WIP Control):**
- **Active Orbit:** Hard, domain-scoped WIP slots per 3-week cycle — **default 2 active initiatives per domain** (user-configurable in settings). Only Active Orbit tasks (plus due habits) are eligible for Weekday Compass recommendations.
- **Hibernating / Backlog:** Paused initiatives; excluded from daily recommendations unless a hard external deadline is approaching.
- **Idea Vault / Catalog:** Searchable, tagged repository for rapid/random ideas, kept separate from active execution to prevent clutter and guilt.

## 4. Data Model (Versioned & Separated)
- **Schema Versioning:** Every persisted payload carries `schemaVersion` so fields can evolve via deterministic forward migrations without breaking existing data.
- **Main Graph (`/graph.enc.json`):**
  - **Nodes:** `id`, `title`, `description`, `type`, `domain`, `status`, `horizon`, `qualitativePriority` (non-numeric), `deadline`, `estimatedMinutes`, `actualMinutes` (logged post-completion), `energyLevel`, `moodTags`, `dependencies` (parallel/sequential), `skillUnlocked` (optional).
  - **Metadata & Learning:** Idea Vault items, 3-week cycle definitions, per-domain WIP cap configuration (default `2`), and learned adaptive scoring weights/preferences.
- **Recurring Habits & Activities (`/habits.enc.json`):**
  - Stored separately from the main 3D graph to prevent visual clutter while optionally linking to parent goals (`parentGoalId`) and surfacing in the Weekday Compass.
  - **Fields:** `id`, `title`, `domain`, `parentGoalId`, `targetPerWeek`, `lastCompletedAt`, `repeatability` (commitment level), `energyLevel`, `estimatedMinutes`.
- **Append-Only Quick Captures (`/inbox/<timestamp>-<device>.enc.json`):**
  - Each raw capture is written as its own immutable, encrypted file in `/inbox/` to avoid multi-device merge conflicts. Offline captures queue in IndexedDB and flush when online.

## 5. Primary User Cadence & Flows
1. **Frictionless Brain Dump (Anytime — Mobile & Desktop):**
   - Quick-capture raw thoughts, tasks, or random ideas while busy.
   - Encrypted on-device and saved as a unique append-only file in `/inbox/` (queued in IndexedDB if offline).
2. **Fast Merge & Triage Mode (Anytime / Mid-Week or Weekend):**
   - Triggered on-demand whenever the user has a few minutes to catch intra-week deadlines without waiting for the weekend.
   - Pulls unprocessed `/inbox/` files and routes each item to **Active Orbit** (respecting per-domain WIP caps), **Hibernating**, **Idea Vault**, or **Recurring Habits** via quick Q&A (manual in Phase 3A; BYOK Gemini assist in Phase 3B).
   - Maps **parallel vs. sequential** dependencies, links to goals/cycles, compacts into `/graph.enc.json` (and `/habits.enc.json`), and deletes processed `/inbox/` files.
3. **Weekend Mode (Weekly Macro-Planning):**
   - Zoomed-out view to organize clusters, review progress in the current 3-week cycle, adjust Active Orbit slots, and shape the upcoming week.
4. **Quarterly Sit-Down Mode (Every 3 Months):**
   - Dedicated reflection & planning flow to review the past 3 months, align 3-month goals against 6-month/Life horizons, and break them into **four 3-week cycles**.
5. **Weekday Mode (Execution Compass):**
   - User inputs **available free time** and **current mood/energy**.
   - **Local Adaptive Scoring Engine (Zero LLM Cost):**
     - Pulls eligible unlocked nodes from Active Orbit + due Recurring Habits.
     - Combines customizable base weights (Urgency, Mood/Energy Fit, Graph Unlock Value, Active Cycle, Staleness) with **real-time online weight learning** (contextual bandit / pairwise nudging from accepts vs. skips/rerolls) persisted in `/graph.enc.json`.
     - **Testable Presentation Modes (MVP Toggle):** Supports switching between *Single Pick + Limited Rerolls* and *1 Primary Pick + 1 Quick-Win Alternative*.
6. **Gamification & Time Tracking:**
   - **Skill-Tree / Fog-of-War Unlocks:** Completing nodes illuminates the graph, unlocks downstream dependencies, and builds a visual skill tree of learned capabilities.
   - **After-the-Fact Time Logging:** No upfront timers; after completion (or on next check-in), prompts *"How much time did you take?"* to record `actualMinutes` and calibrate future estimates.

## 6. Security, Storage, Sync & AI Architecture
- **Private Data Repo:** `ABACoder-bit/xTracker_Data` (local sibling `../xTracker_Data/`).
- **GitHub Auth (Serverless):**
  - **Fine-Grained Personal Access Token (PAT)** scoped strictly to read/write only the single private data repository.
  - Entered once per device during onboarding (alongside Repo URL, Master Passphrase, and optional LLM API key), stored locally in IndexedDB, and revocable per device from GitHub settings.
- **Zero-Knowledge Client-Side Encryption (Web Crypto API):**
  - All JSON payloads are encrypted/decrypted strictly in the browser before upload or after fetch.
  - **Key Derivation:** **PBKDF2-SHA256 (600,000 iterations)** using a **vault-level 16-byte random salt** generated at vault initialization and shared across vault files so one cached key decrypts `/graph.enc.json`, `/habits.enc.json`, and `/inbox/*.enc.json` without re-entering the passphrase.
  - **Device Persistence:** Derived key is stored in IndexedDB as a **non-extractable AES-GCM-256 `CryptoKey`** (`extractable: false`); the raw master passphrase is never persisted.
  - **Per-Write Envelope:** Every encrypted write generates a **fresh random 12-byte AES-GCM IV** and writes `{ schemaVersion, kdf: { alg, hash, iterations, salt }, iv, ciphertext }`.
- **AI / LLM Layer (BYOK Cloud — Zero Local Hosting):**
  - **Phases 1–3A:** 100% local, zero LLM calls or API keys required.
  - **Phase 3B (Testing / MVP):** Gemini API called directly from browser (dummy data on free tier or Paid Tier to exclude training), validated against a ~15–20 case triage eval set.
  - **Production:** Provider-agnostic **Zero-Data-Retention (ZDR)** cloud API.
  - **Stateless Memory Injection:** Browser builds a compact (~100-token) preference summary from local weights and passes it in triage prompts so the ZDR model stays personalized without server-side retention or full-vault exposure.
- **Test & Repo Safety:** Automated tests always mock the GitHub REST API and use `fake-indexeddb`; tests and agents never read or write `../xTracker_Data/`. Manual live-sync smoke tests use dummy data only.

## 7. Phased Build Plan & Acceptance Criteria
1. **Phase 1 — Foundation & Vault (Tasks 1–3):**
   - *Task 1 (Scaffold & CI):* Vite + React + TS + `vite-plugin-pwa` + `zustand` + Vitest + `fake-indexeddb` + ESLint in `xTracker/` (`base: '/xTracker/'`), `typecheck`/`lint`/`test`/`build` scripts, `.github/workflows/deploy.yml`, and smoke test. *(Note: remind user to enable **Settings → Pages → Source: GitHub Actions** on `ABACoder-bit/xTracker` when pushing `.github/workflows/deploy.yml`.)*
   - *Task 2 (Crypto & Local Vault):* Web Crypto CSE module (PBKDF2-SHA256 600k + vault salt → non-extractable AES-GCM-256 `CryptoKey` in IndexedDB, fresh 12-byte IV, versioned envelope) + IndexedDB store for PAT, settings, and offline capture queue.
   - *Task 3 (GitHub Sync & Onboarding UI):* GitHub REST client (append-only `/inbox/`, SHA-checked `/graph.enc.json` & `/habits.enc.json` read/write, offline queue flush, mocked in Vitest) + Device Onboarding screen.
   - *Done when:* Encrypt/decrypt round-trip, IndexedDB persistence, mocked sync/offline flush, and onboarding validation pass unit tests and CI builds Pages bundle.
2. **Phase 2 — Core Engine:**
   - Versioned TS schemas + migrations, 5-horizon/6-domain graph & separate habits store, dependency unlock resolver, Active Orbit WIP cap enforcement (default 2/domain), local adaptive scoring + online weight updater, post-completion time logging.
   - *Done when:* Deterministic Vitest suite covers schema migration, parallel/sequential unlock detection, WIP caps, online weight updates, and scoring edge cases.
3. **Phase 3A — Local Daily Flows (Zero-LLM):**
   - Offline-capable Quick Brain Dump UI → `/inbox/`, manual Fast Merge & Triage UI → `/graph.enc.json` & `/habits.enc.json`, Weekday Execution Compass with Reroll vs. Quick-Win toggle and post-completion time logging.
   - *Done when:* Full capture → merge → recommend → complete → log-time loop works offline and synced with zero API keys.
4. **Phase 3B — BYOK Gemini Triage:**
   - Provider-agnostic LLM client (Gemini MVP → ZDR ready), ~100-token stateless preference summary builder, AI-assisted triage Q&A, plus a ~15–20 case triage eval suite.
   - *Done when:* Triage suggestions validate strictly against schema, respect WIP caps, and meet the eval rubric.
5. **Phase 4 — 3D Galaxy & Rituals:**
   - `react-force-graph-3d` integration (fog-of-war/skill-tree styling, camera fly-to recommended node), Weekend Macro-Planning view, Quarterly Sit-Down Mode (3-month goals → 4 × 3-week cycles).
   - *Done when:* 3D galaxy renders synced state smoothly and Weekend/Quarterly rituals update cycles without corrupting graph invariants.

## 8. Pinned Future Backlog (Out of v1.0)
- **Automation-vs-Manual Analysis:** LLM estimating what portion of an idea can be automated vs. done manually (pinned to keep ZDR token usage low).
- **Mobile vs. Desktop 3D UX Tuning:** Progressive enhancement after core engine is proven.
