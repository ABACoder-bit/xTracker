# Project Spec: 3D Gamified Life-Graph & Task Compass (Working Title)
**Version:** 1.0 (Finalized Spec)

## 1. Core Vision & Primary Problem
- **Core Problem:** Too many open initiatives and rapid ideas across all areas of life causing **decision paralysis** during free time (spending free time deciding *what* to do instead of *doing* it).
- **Vision:** A personalized, open-world, game-oriented life-operating system (combining life planner, task compass, activity tracker, and idea vault) that turns scattered thoughts and long-term goals into a dependency-linked graph that actively recommends **the one best thing to work on right now**.
- **Anti-Goal:** Must not feel like a passive linear to-do list or Obsidian vault where you still have to manually decide what to do.
- **Build Strategy:** **Engine-first, UI-decoupled.** Lock down the data model, dependency graph, encryption/sync layer, and recommendation engine first; layer the 3D galaxy (`react-force-graph-3d`) and mobile/desktop UI polish iteratively on top.

## 2. Target Platforms & Tech Stack
- **Devices:** iPhone (iOS), Android, Linux, Windows.
- **Delivery:** Cross-platform **Web App / PWA** hosted on **GitHub Pages** (static client, no custom server or local model hosting).
- **Frontend & Core Stack:**
  - **Framework:** Vite + React + TypeScript
  - **PWA / Offline:** `vite-plugin-pwa` + IndexedDB (offline capture queue & local key/token storage)
  - **State Management:** `zustand`
  - **3D Visualization:** `vasturiano/react-force-graph` (`react-force-graph-3d`, Three.js / WebGL)
  - **UX Inspiration:** `rafreid/gsdview` (3D progress/blocker styling) and `EkinBarisC/forte` (offline-first PWA structure)

## 3. Goal Hierarchy, Initiatives & Lifecycle
Nodes map across five actionable horizons (Annual dropped as too long for active tracking):
1. **Life Goals** (North Stars / Galaxies)
2. **6-Month Horizons** (Sectors)
3. **Quarterly (3-Month) Goals** (Systems — anchored by a **Quarterly Sit-Down Review** ritual)
4. **3-Week Cycles / Initiatives** (4 cycles per quarter — covers tech builds, job hunting, flat hunting, health, social, admin)
5. **Atomic Tasks & Raw Ideas** (Nodes / Moons)

**Initiative & Idea States (WIP Control):**
- **Active Orbit:** Hard, domain-scoped WIP slots per 3-week cycle (e.g., 1–2 active initiatives per life domain). Eligible for Weekday Recommendations.
- **Hibernating / Backlog:** Paused initiatives; excluded from daily recommendations unless a hard external deadline is approaching.
- **Idea Vault / Catalog:** Searchable, tagged repository for rapid/random ideas—kept separate from active execution so they do not create clutter or guilt.

## 4. Data Model (Iterable & Separated)
- **Schema Design:** Versioned (`schemaVersion`) and extensible so fields can be added or modified over time without breaking existing data.
- **Main Graph Nodes (`/graph.enc.json`):** `id`, `title`, `description`, `type`, `domain`, `status`, `horizon`, `qualitativePriority` (non-numeric), `deadline`, `estimatedMinutes`, `actualMinutes` (logged post-completion), `energyLevel`, `moodTags`, `dependencies` (parallel/sequential), `skillUnlocked` (optional).
- **Recurring Habits & Activities (Separate Store — `/habits.enc.json`):** Kept out of the main 3D graph to prevent visual clutter, while optionally linked to parent goals and surfaced by the Weekday Compass. Fields: `id`, `title`, `domain`, `parentGoalId`, `targetPerWeek`, `lastCompletedAt`, `repeatability` (commitment level), `energyLevel`, `estimatedMinutes`.

## 5. Primary User Cadence & Flows
1. **Frictionless Brain Dump (Anytime — Mobile & Desktop):**
   - Quick-capture raw thoughts, tasks, or random ideas while busy.
   - Encrypted on-device and saved as a unique append-only file in `/inbox/` (queued in IndexedDB if offline).
2. **Fast Merge & Triage Mode (Anytime / Mid-Week or Weekend):**
   - Triggered on-demand whenever the user has a few minutes — catches intra-week deadlines without waiting for the weekend.
   - Pulls unprocessed `/inbox/` files and routes each item to **Active Orbit**, **Hibernating**, **Idea Vault**, or **Recurring Habits** via quick Q&A.
   - Maps **parallel vs. sequential** dependencies, links to goals/cycles, compacts into `/graph.enc.json`, and cleans up `/inbox/`.
3. **Weekend Mode (Weekly Macro-Planning):**
   - Zoomed-out view to organize clusters, review progress in the current 3-week cycle, and shape the upcoming week.
4. **Quarterly Sit-Down Mode (Every 3 Months):**
   - Dedicated reflection & planning flow to review the past 3 months, set the next 3-month goals against 6-month/Life horizons, and break them into **four 3-week cycles**.
5. **Weekday Mode (Execution Compass):**
   - User inputs **available free time** and **current mood/energy**.
   - **Local Adaptive Scoring Engine (Zero LLM Cost):**
     - Pulls eligible nodes from Active Orbit + due Recurring Habits.
     - Uses customizable base weights (Urgency, Mood/Energy Fit, Graph Unlock Value, Active Cycle, Staleness) + **real-time online weight learning** (contextual bandit / pairwise nudging based on accepts vs. skips/rerolls) saved in encrypted JSON.
     - **Testable Presentation Modes (MVP Toggle):** Supports testing *Single Pick + Limited Rerolls* vs. *1 Primary Pick + 1 Quick-Win Alternative*.
6. **Gamification & Time Tracking:**
   - **Skill-Tree / Fog-of-War Unlocks:** Completing nodes illuminates the graph, unlocks downstream dependencies, and builds a visual skill tree of learned/unlocked capabilities.
   - **After-the-Fact Time Logging:** No upfront timers; after completion (or on next check-in), prompts *"How much time did you take?"* to track actual effort and refine future estimates.

## 6. Life Domains Covered
- Work & Career Growth (e.g., job hunting, skill building)
- Learning & Skill Building
- Fun Projects & Open-Source / Technical Projects
- Health & Fitness
- Social & Relationships
- Administrative & Life Maintenance (e.g., finding a better flat)

## 7. Architecture, Storage, Security & AI
- **Hosting:** GitHub Pages (static client).
- **Data Store (Private GitHub Repo via API):**
  - `/inbox/<timestamp>-<device>.enc.json` — append-only quick captures (conflict-free across devices).
  - `/graph.enc.json` — compacted master graph + Idea Vault + learned user weights/preferences.
  - `/habits.enc.json` — separate recurring activities/habits store.
- **GitHub Auth (Serverless):**
  - **Fine-Grained Personal Access Token (PAT)** scoped strictly to read/write only the single private data repository.
  - Entered once per device during onboarding (alongside Repo URL, Master Passphrase, and LLM API key) and stored locally in IndexedDB; revocable per device from GitHub settings.
- **Encryption (Zero-Knowledge CSE):**
  - All JSON payloads encrypted/decrypted strictly in the browser (Web Crypto API / AES-GCM).
  - **Device Persistence:** Master passphrase entered **once per new device**; derived key stored in IndexedDB as a **non-extractable `CryptoKey`** for seamless auto-fetch/decrypt.
- **AI / LLM Layer (BYOK Cloud — Zero Local Hosting):**
  - **Testing / MVP:** Gemini API (direct from browser; dummy data on free tier or Paid Tier to exclude training).
  - **Production:** Provider-agnostic **Zero-Data-Retention (ZDR)** cloud API.
  - **Stateless Memory Injection:** Browser passes a compact (~100-token) preference summary derived from local weights into triage prompts so the ZDR model stays personalized without server-side retention.

## 8. Pinned / Future Ideas (Backlog)
- **Automation-vs-Manual Analysis:** LLM estimating what portion of an idea can be automated vs. done manually. *(Pinned to keep ZDR token usage low.)*
- **Mobile vs. Desktop 3D UX Tuning:** Progressive enhancement after core engine is proven.

## 9. Locked-In Decisions
- [x] **AI & Encryption Boundary:** BYOK Cloud (Gemini MVP → ZDR Prod) + Web Crypto non-extractable key per device
- [x] **Conflict Resolution & GitHub JSON Layout:** Append-only `/inbox/` + anytime fast Merge Mode → `/graph.enc.json`
- [x] **Build Priority:** Engine-first (data model + recommendation logic), UI decoupled & iterative
- [x] **Recommendation Engine:** Local adaptive weights (online learning in encrypted JSON) + testable Reroll/Quick-Win modes
- [x] **Project & WIP Management:** Domain-scoped Active Orbit slots + Hibernating + searchable Idea Vault
- [x] **Data Schema & Cadence:** Separate `/habits.enc.json`, extensible schema, qualitative priority, 3-month review → 4 × 3-week cycles
- [x] **Gamification & Time Tracking:** Skill-Tree / Fog-of-War unlocks + post-completion time logging
- [x] **Base Repo Strategy & Tech Stack:** Clean Vite + React + TypeScript PWA + `zustand` + `react-force-graph-3d`
- [x] **GitHub Auth:** Fine-Grained PAT scoped to the private data repo, stored locally per device

## 10. Suggested MVP Build Order
1. **Phase 1 — Foundation & Vault:** Vite + React + TS PWA scaffold, Web Crypto CSE module (passphrase → IndexedDB `CryptoKey`), GitHub API sync (`/inbox/`, `/graph.enc.json`, `/habits.enc.json`), and device onboarding screen.
2. **Phase 2 — Core Engine:** Versioned TypeScript schemas, dependency graph resolver (unlock detection), local adaptive scoring engine + online weight updater, and post-completion time logging.
3. **Phase 3 — Daily Flows & AI Triage:** Quick Brain Dump UI (offline-capable), Fast Merge & Triage Mode with Gemini API + stateless preference injection, and Weekday Execution Compass (with Reroll vs. Quick-Win toggle).
4. **Phase 4 — 3D Galaxy & Rituals:** `react-force-graph-3d` integration (fog-of-war/skill-tree styling, camera fly-to recommended node), Weekend Macro-Planning view, and Quarterly Sit-Down Mode.
