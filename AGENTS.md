# xTracker — 3D Life-Graph & Task Compass
Spec: [docs/SPEC.md](docs/SPEC.md) · Blueprint: [docs/BLUEPRINT.md](docs/BLUEPRINT.md)

## Workspace
- App repo: `xTracker/` (Vite + React + TS PWA, `base: '/xTracker/'`).
- Sibling private data repo: `../xTracker_Data/` (`/inbox/`, `/graph.enc.json`, `/habits.enc.json`).

## Commands (run inside `xTracker/`)
- Install: `npm install` · Dev: `npm run dev`
- Test all: `npm test` · One test: `npx vitest run <path>`
- Typecheck: `npm run typecheck` · Lint: `npm run lint` · Build: `npm run build`

## Done means
- `typecheck`, `lint`, `test`, and `build` all pass with actual command output shown.
- Task acceptance criteria in `docs/SPEC.md` are met.
- At each phase end, run a fresh-context read-only `reviewer` sub-agent against `docs/SPEC.md`.

## Non-obvious invariants
- Build engine-first, UI-decoupled; Phase 3A is 100% local/zero-LLM, Phase 3B adds BYOK Gemini + ~100-token stateless preference summary + eval set.
- Web Crypto CSE: PBKDF2-SHA256 (600k iterations) + vault-level 16-byte salt derives a non-extractable AES-GCM-256 `CryptoKey` stored in IndexedDB.
- Encrypted payloads use a fresh 12-byte random IV per write and versioned `{ schemaVersion, kdf, iv, ciphertext }` envelope.
- `/inbox/<timestamp>-<device>.enc.json` is strictly append-only; never edit in place—compact into `/graph.enc.json` during Merge.
- `/habits.enc.json` stays separate from the 3D graph; Active Orbit enforces a hard per-domain WIP cap (default 2, configurable).
- Automated tests mock the GitHub API and `fake-indexeddb`; never read or write `../xTracker_Data/`.

## Anti-goals
- No custom backend server, hosted database, or local LLM hosting.
- No passive linear to-do list or Obsidian-style manual vault UX.
- No annual horizon tracking, upfront countdown timers, or LLM automation-vs-manual analysis.
- No plaintext personal data, PATs, passphrases, or API keys in git, logs, or test fixtures.

## Autonomy & reminders
- Edit freely inside `xTracker/`; ask before `npm install` of new dependencies, touching `../xTracker_Data/`, `git push`, or deploying.
- Phase 1 Task 1 reminder: when pushing `.github/workflows/deploy.yml`, remind the user to enable GitHub `Settings -> Pages -> Source: GitHub Actions`.
