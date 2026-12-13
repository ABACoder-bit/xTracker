import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { getDefaultQuarterPlan } from '../components/labels.ts';
import {
  WipCapExceededError,
  addIdeaVaultItem,
  getActiveInitiativesForDomain,
  getUnlockedSkills,
  recommendNextAction,
  validateWipCaps,
  type ScoredCandidate,
} from '../engine/index.ts';
import { buildGalaxySceneData } from '../galaxy/index.ts';
import {
  STRATEGIC_HORIZONS,
  addAlignedGoal,
  assignNodeToCycle,
  buildQuarterlyReflectionSummary,
  filterIdeaVault,
  getActiveCycleProgress,
  planQuarterWithFourCycles,
  promoteIdeaToNode,
} from '../rituals/index.ts';
import { useAppStore } from '../store/appStore.ts';
import {
  completeDeviceOnboarding,
  type FetchLike,
} from '../sync/index.ts';
import {
  LocalVault,
  base64ToBytes,
  bytesToBase64,
  createLocalVault,
  deleteLocalVaultDatabase,
  type EncryptedEnvelope,
} from '../vault/index.ts';

const TEST_PASSPHRASE = 'e2e-synthetic-passphrase-2026';
const WRONG_PASSPHRASE = 'wrong-passphrase-attempt';
const DUMMY_PAT = 'github_pat_dummy_e2e_value';
const DUMMY_GEMINI_KEY = 'dummy-gemini-e2e-key';

interface MockRemoteFile {
  sha: string;
  contentBase64: string;
  rawText: string;
}

function createInMemoryGitHubRemote(owner = 'example-owner', repo = 'xTracker_Data') {
  const files = new Map<string, MockRemoteFile>();
  let shaSeq = 1;
  const getCalls: Array<{ url: string; cache?: RequestCache }> = [];

  const fetchImpl: FetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const parsed = new URL(url);
    const repoPrefix = `/repos/${owner}/${repo}`;

    if (method === 'GET') {
      getCalls.push({ url, cache: init?.cache });
    }

    if (parsed.pathname === repoPrefix && method === 'GET') {
      return new Response(
        JSON.stringify({
          name: repo,
          private: true,
          default_branch: 'main',
          owner: { login: owner },
        }),
        { status: 200 },
      );
    }

    if (parsed.pathname.startsWith(`${repoPrefix}/branches/`) && method === 'GET') {
      const branch = decodeURIComponent(
        parsed.pathname.slice(`${repoPrefix}/branches/`.length),
      );
      if (branch === 'main') {
        return new Response(JSON.stringify({ name: 'main' }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
    }

    const contentsPrefix = `${repoPrefix}/contents/`;
    if (parsed.pathname.startsWith(contentsPrefix)) {
      const path = decodeURIComponent(parsed.pathname.slice(contentsPrefix.length));

      if (method === 'GET' && path === 'inbox') {
        const entries = Array.from(files.entries())
          .filter(([p]) => p.startsWith('inbox/'))
          .map(([p, entry]) => ({
            type: 'file',
            name: p.slice('inbox/'.length),
            path: p,
            sha: entry.sha,
            size: entry.contentBase64.length,
          }));
        if (entries.length === 0) {
          return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
        }
        return new Response(JSON.stringify(entries), { status: 200 });
      }

      if (method === 'GET') {
        const entry = files.get(path);
        if (!entry) {
          return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            type: 'file',
            name: path.split('/').pop(),
            path,
            sha: entry.sha,
            content: entry.contentBase64,
            encoding: 'base64',
          }),
          { status: 200 },
        );
      }

      if (method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          content?: string;
          sha?: string;
        };
        const existing = files.get(path);
        if (existing) {
          if (!body.sha || body.sha !== existing.sha) {
            return new Response(JSON.stringify({ message: 'SHA conflict' }), {
              status: existing && !body.sha ? 422 : 409,
            });
          }
        } else if (body.sha) {
          return new Response(JSON.stringify({ message: 'SHA mismatch' }), { status: 409 });
        }

        const contentBase64 = body.content ?? '';
        const rawText = new TextDecoder().decode(base64ToBytes(contentBase64));
        const nextSha = `sha-${shaSeq++}`;
        files.set(path, { sha: nextSha, contentBase64, rawText });
        return new Response(
          JSON.stringify({ content: { path, sha: nextSha } }),
          { status: 201 },
        );
      }

      if (method === 'DELETE') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { sha?: string };
        const existing = files.get(path);
        if (!existing) {
          return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
        }
        if (body.sha !== existing.sha) {
          return new Response(JSON.stringify({ message: 'SHA conflict' }), { status: 409 });
        }
        files.delete(path);
        return new Response(JSON.stringify({ commit: { sha: `del-${shaSeq++}` } }), {
          status: 200,
        });
      }
    }

    return new Response(JSON.stringify({ message: `Unhandled ${method} ${url}` }), {
      status: 404,
    });
  };

  return { files, getCalls, fetchImpl };
}

function resetAppStore() {
  useAppStore.setState({
    appName: 'xTracker',
    status: 'ready',
    vaultState: 'loading',
    repoLabel: null,
    deviceId: null,
    queuedCount: 0,
    onboardingMode: null,
    vaultError: null,
    hasLlmApiKey: false,
    activeTab: 'compass',
    graph: null,
    habits: null,
    graphSha: undefined,
    habitsSha: undefined,
    graphDirty: false,
    habitsDirty: false,
    syncConflictDocs: [],
    presentationMode: 'reroll',
    pendingInbox: [],
    syncError: null,
    lastSyncedAt: null,
    compassMinutesInput: '45',
    compassEnergy: 'medium',
    compassMoodTagsInput: '',
    compassExcludedIds: [],
    compassRerollsUsed: 0,
    compassAcceptedId: null,
    pendingHabitTimeLogs: [],
    galaxyFocusNodeId: null,
  });
}

const createdDatabases: string[] = [];
const openedVaults: LocalVault[] = [];

function openNamedVault(label: string): LocalVault {
  const dbName = `xtracker-e2e-${label}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const vault = createLocalVault(dbName);
  createdDatabases.push(dbName);
  openedVaults.push(vault);
  return vault;
}

afterEach(async () => {
  resetAppStore();
  while (openedVaults.length > 0) {
    openedVaults.pop()?.close();
  }
  while (createdDatabases.length > 0) {
    const dbName = createdDatabases.pop();
    if (dbName) {
      await deleteLocalVaultDatabase(dbName);
    }
  }
});

describe('xTracker End-to-End Multi-Device Lifecycle (Phases 1 -> 4)', () => {
  it(
    'runs onboarding, offline brain dump, manual + AI triage, 3D galaxy fog-of-war, weekday compass, weekend/quarterly rituals, and device B sync with zero plaintext leakage',
    { timeout: 15_000 },
    async () => {
      const remote = createInMemoryGitHubRemote();
      const deviceAVault = openNamedVault('device-a');
      const deviceBVault = openNamedVault('device-b');

      // 1. Device A onboarding on empty private repo
      const onboardA = await completeDeviceOnboarding(
        {
          repoUrl: 'https://github.com/example-owner/xTracker_Data',
          branch: 'main',
          pat: DUMMY_PAT,
          passphrase: TEST_PASSPHRASE,
          confirmPassphrase: TEST_PASSPHRASE,
        },
        { vault: deviceAVault, fetchImpl: remote.fetchImpl },
      );
      expect(onboardA.mode).toBe('initialized');

      const storedKey = await deviceAVault.getVaultKey();
      expect(storedKey?.key.extractable).toBe(false);
      const credsA = await deviceAVault.getCredentials();
      expect(JSON.stringify(credsA)).not.toContain(TEST_PASSPHRASE);

      await useAppStore.getState().hydrateFromVault(deviceAVault);
      expect(useAppStore.getState().vaultState).toBe('ready');
      await useAppStore.getState().syncWorkspace({
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });

      // Verify GET requests always opt out of HTTP cache
      expect(remote.getCalls.some((c) => c.cache === 'no-store')).toBe(true);

      // 2. Offline Brain Dump (5 synthetic captures queued locally in IndexedDB)
      const captureTexts = [
        'Build Shader Terrain Prototype',
        'Benchmark PWA Offline Cache',
        'Wire Camera Fly-To Transitions',
        'Morning Mobility Routine 3x Weekly',
        'Design Isometric Starfield Theme',
      ];

      for (const rawText of captureTexts) {
        const captureRes = await useAppStore.getState().submitQuickCapture({
          rawText,
          suggestedDomain:
            rawText.includes('Mobility') ? 'health_fitness' : 'fun_projects',
          vault: deviceAVault,
          isOnline: false,
          fetchImpl: remote.fetchImpl,
        });
        expect(captureRes.status).toBe('queued');
      }
      expect(useAppStore.getState().queuedCount).toBe(5);
      expect(useAppStore.getState().pendingInbox).toHaveLength(5);

      // Ensure queued envelopes have distinct 12-byte IVs
      const queued = await deviceAVault.listQueuedCaptures();
      expect(queued).toHaveLength(5);
      const ivSet = new Set(queued.map((q) => q.envelope.iv));
      expect(ivSet.size).toBe(5);

      // 3. Reconnect -> flush offline inbox queue to append-only /inbox/*.enc.json
      await useAppStore.getState().syncWorkspace({
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });
      expect(useAppStore.getState().queuedCount).toBe(0);
      expect(useAppStore.getState().pendingInbox).toHaveLength(5);

      const remoteInboxCount = Array.from(remote.files.keys()).filter((k) =>
        k.startsWith('inbox/'),
      ).length;
      expect(remoteInboxCount).toBe(5);

      // Zero plaintext assertion on remote files
      for (const remoteFile of remote.files.values()) {
        for (const text of captureTexts) {
          expect(remoteFile.rawText).not.toContain(text);
        }
        expect(remoteFile.rawText).not.toContain(DUMMY_PAT);
        expect(remoteFile.rawText).not.toContain(TEST_PASSPHRASE);
      }

      // 4. Fast Merge & Triage: Manual routing + WIP enforcement + BYOK Gemini assist
      const itemByText = (substr: string) => {
        const found = useAppStore
          .getState()
          .pendingInbox.find((item) => item.capture.rawText.includes(substr));
        if (!found) throw new Error(`Missing inbox item matching "${substr}"`);
        return found;
      };

      // Triage 2 initiatives into fun_projects Active Orbit (hits default WIP cap 2/2)
      await useAppStore.getState().commitSingleTriage({
        captureItem: itemByText('Shader Terrain'),
        decision: {
          destination: 'active_orbit',
          title: 'Build Shader Terrain Prototype',
          nodeType: 'initiative',
          domain: 'fun_projects',
          horizon: 'cycle',
          qualitativePriority: 'high',
          estimatedMinutes: 30,
          energyLevel: 'medium',
          moodTags: ['creative', 'focus'],
        },
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });

      await useAppStore.getState().commitSingleTriage({
        captureItem: itemByText('Benchmark PWA'),
        decision: {
          destination: 'active_orbit',
          title: 'Benchmark PWA Offline Cache',
          nodeType: 'initiative',
          domain: 'fun_projects',
          horizon: 'cycle',
          qualitativePriority: 'normal',
          estimatedMinutes: 25,
          energyLevel: 'low',
        },
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });

      const shaderInit = useAppStore
        .getState()
        .graph!.nodes.find((n) => n.title === 'Build Shader Terrain Prototype')!;
      expect(shaderInit).toBeDefined();

      // Triage sequential dependent task blocked by shaderInit, unlocking skill 'WebGL Shaders'
      await useAppStore.getState().commitSingleTriage({
        captureItem: itemByText('Camera Fly-To'),
        decision: {
          destination: 'active_orbit',
          title: 'Wire Camera Fly-To Transitions',
          nodeType: 'task',
          domain: 'fun_projects',
          horizon: 'task',
          qualitativePriority: 'high',
          estimatedMinutes: 35,
          energyLevel: 'medium',
          parentId: shaderInit.id,
          dependencies: [{ nodeId: shaderInit.id, mode: 'sequential' }],
          skillUnlocked: 'WebGL Shaders',
        },
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });

      // Confirm 3rd active initiative in fun_projects without swap is rejected cleanly
      const ideaCapture = itemByText('Isometric Starfield');
      await expect(
        useAppStore.getState().commitSingleTriage({
          captureItem: ideaCapture,
          decision: {
            destination: 'active_orbit',
            title: 'Overflow Initiative Blocked',
            nodeType: 'initiative',
            domain: 'fun_projects',
            horizon: 'cycle',
            qualitativePriority: 'low',
            estimatedMinutes: 40,
            energyLevel: 'medium',
          },
          vault: deviceAVault,
          isOnline: true,
          fetchImpl: remote.fetchImpl,
        }),
      ).rejects.toThrow(WipCapExceededError);

      // Triage the random idea cleanly to Idea Vault
      await useAppStore.getState().commitSingleTriage({
        captureItem: ideaCapture,
        decision: {
          destination: 'idea_vault',
          title: 'Design Isometric Starfield Theme',
          notes: ideaCapture.capture.rawText,
          domain: 'fun_projects',
          tags: ['webgl', 'visuals'],
        },
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });

      // Configure BYOK Gemini key in LocalVault and use mocked Gemini assist for habit capture
      await useAppStore.getState().updateLlmApiKey(DUMMY_GEMINI_KEY, deviceAVault);
      expect(useAppStore.getState().hasLlmApiKey).toBe(true);

      let sentGeminiPrompt = '';
      const geminiFetch: FetchLike = async (_url, init) => {
        sentGeminiPrompt = String(init?.body ?? '');
        const aiPayload = {
          decision: {
            destination: 'habit',
            title: 'Morning Mobility Routine',
            domain: 'health_fitness',
            targetPerWeek: 3,
            repeatability: 'steady',
            energyLevel: 'low',
            estimatedMinutes: 15,
            moodTags: ['morning'],
          },
          confidence: 'high',
          rationale: 'Recurring weekly health routine belongs in habits store.',
          clarifyingQuestions: [],
        };
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(aiPayload) }] } }],
          }),
          { status: 200 },
        );
      };

      const habitCapture = itemByText('Mobility Routine');
      const aiSuggestion = await useAppStore.getState().requestAiTriageSuggestion({
        captureItem: habitCapture,
        vault: deviceAVault,
        fetchImpl: geminiFetch,
      });
      expect(aiSuggestion.decision.destination).toBe('habit');
      // Prompt contains stateless preference summary, never credentials or unreferenced Idea Vault items
      expect(sentGeminiPrompt).toContain('Preference Summary:');
      expect(sentGeminiPrompt).not.toContain(DUMMY_PAT);
      expect(sentGeminiPrompt).not.toContain(TEST_PASSPHRASE);
      expect(sentGeminiPrompt).not.toContain('Design Isometric Starfield Theme');

      await useAppStore.getState().commitSingleTriage({
        captureItem: habitCapture,
        decision: aiSuggestion.decision,
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });

      // Inbox should now be completely empty locally and on remote
      expect(useAppStore.getState().pendingInbox).toHaveLength(0);
      const remainingInbox = Array.from(remote.files.keys()).filter((k) =>
        k.startsWith('inbox/'),
      );
      expect(remainingInbox).toHaveLength(0);

      // Zero plaintext leaked to remote encrypted graph/habits envelopes
      const remoteGraphRaw = remote.files.get('graph.enc.json')?.rawText ?? '';
      const remoteHabitsRaw = remote.files.get('habits.enc.json')?.rawText ?? '';
      expect(remoteGraphRaw).toContain('"schemaVersion"');
      expect(remoteGraphRaw).not.toContain('Build Shader Terrain Prototype');
      expect(remoteHabitsRaw).not.toContain('Morning Mobility Routine');

      // 5. Phase 4: 3D Galaxy fog-of-war & habit separation
      const sceneBefore = buildGalaxySceneData(useAppStore.getState().graph!);
      expect(sceneBefore.nodes.some((n) => n.title.includes('Mobility'))).toBe(false);
      const lockedCameraNodeBefore = sceneBefore.nodes.find(
        (n) => n.title === 'Wire Camera Fly-To Transitions',
      )!;
      expect(lockedCameraNodeBefore.fogState).toBe('locked');
      expect(lockedCameraNodeBefore.blockingIds).toEqual([shaderInit.id]);

      // 6. Weekday Compass + online weight learning + completion + unlock + deferred time
      const recReroll = recommendNextAction(
        useAppStore.getState().graph!,
        useAppStore.getState().habits!,
        {
          availableMinutes: 45,
          energyLevel: 'medium',
          moodTags: ['creative'],
          now: '2026-12-13T12:00:00.000Z',
        },
        { mode: 'reroll' },
      );
      expect(recReroll.primary).not.toBeNull();
      expect(recReroll.primary?.title).not.toBe('Wire Camera Fly-To Transitions');

      const recQuickWin = recommendNextAction(
        useAppStore.getState().graph!,
        useAppStore.getState().habits!,
        {
          availableMinutes: 45,
          energyLevel: 'medium',
          now: '2026-12-13T12:00:00.000Z',
        },
        { mode: 'quick-win' },
      );
      expect(recQuickWin.mode).toBe('quick-win');
      expect(recQuickWin.primary).not.toBeNull();

      // Record reroll + accept feedback (online weight update)
      const weightsBefore = { ...useAppStore.getState().graph!.scoringWeights };
      const contrastFeatures =
        recQuickWin.mode === 'quick-win' && recQuickWin.quickWin
          ? recQuickWin.quickWin.features
          : undefined;
      await useAppStore.getState().submitCompassFeedback({
        feedback: {
          action: 'accept',
          targetFeatures: recReroll.primary!.features,
          ...(contrastFeatures ? { contrastFeatures } : {}),
          now: '2026-12-13T12:05:00.000Z',
        },
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });
      const weightsAfter = useAppStore.getState().graph!.scoringWeights;
      expect(weightsAfter).not.toEqual(weightsBefore);

      // Complete shaderInit WITHOUT immediate time -> unlocks dependent task
      const shaderCandidate: ScoredCandidate = {
        kind: 'node',
        id: shaderInit.id,
        title: shaderInit.title,
        domain: shaderInit.domain,
        energyLevel: shaderInit.energyLevel,
        estimatedMinutes: shaderInit.estimatedMinutes,
        score: 1,
        reason: 'Primary active initiative',
        features: {
          urgency: 0.5,
          moodEnergyFit: 1,
          graphUnlockValue: 1,
          activeCycle: 0,
          staleness: 0.2,
        },
      };
      const shaderCompletion = await useAppStore.getState().completeCompassCandidate({
        candidate: shaderCandidate,
        completedAt: '2026-12-13T13:00:00.000Z',
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });
      expect(shaderCompletion.newlyUnlocked.map((n) => n.title)).toContain(
        'Wire Camera Fly-To Transitions',
      );

      // Fog-of-war should now show dependent task as unlocked!
      const sceneAfterUnlock = buildGalaxySceneData(useAppStore.getState().graph!);
      expect(
        sceneAfterUnlock.nodes.find((n) => n.title === 'Wire Camera Fly-To Transitions')
          ?.fogState,
      ).toBe('unlocked');

      // Deferred after-the-fact time log for shaderInit
      await useAppStore.getState().logDeferredNodeTime({
        nodeId: shaderInit.id,
        actualMinutes: 32,
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });
      expect(
        useAppStore.getState().graph!.nodes.find((n) => n.id === shaderInit.id)
          ?.actualMinutes,
      ).toBe(32);

      // Complete + deferred time log for the habit
      const habit = useAppStore.getState().habits!.habits[0];
      const habitCandidate: ScoredCandidate = {
        kind: 'habit',
        id: habit.id,
        title: habit.title,
        domain: habit.domain,
        energyLevel: habit.energyLevel,
        estimatedMinutes: habit.estimatedMinutes,
        score: 0.8,
        reason: 'Due habit',
        features: {
          urgency: 0.4,
          moodEnergyFit: 0.8,
          graphUnlockValue: 0.2,
          activeCycle: 0,
          staleness: 0.5,
        },
      };
      await useAppStore.getState().completeCompassCandidate({
        candidate: habitCandidate,
        completedAt: '2026-12-13T13:15:00.000Z',
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });
      expect(useAppStore.getState().pendingHabitTimeLogs).toHaveLength(1);

      await useAppStore.getState().logDeferredHabitTime({
        habitId: habit.id,
        actualMinutes: 14,
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });
      expect(useAppStore.getState().pendingHabitTimeLogs).toHaveLength(0);

      // Complete the newly unlocked dependent task -> unlocks skill 'WebGL Shaders'
      const cameraNode = useAppStore
        .getState()
        .graph!.nodes.find((n) => n.title === 'Wire Camera Fly-To Transitions')!;
      await useAppStore.getState().completeCompassCandidate({
        candidate: {
          kind: 'node',
          id: cameraNode.id,
          title: cameraNode.title,
          domain: cameraNode.domain,
          energyLevel: cameraNode.energyLevel,
          estimatedMinutes: cameraNode.estimatedMinutes,
          score: 0.9,
          reason: 'Unlocked follow-up task',
          features: {
            urgency: 0.6,
            moodEnergyFit: 0.9,
            graphUnlockValue: 0.8,
            activeCycle: 0,
            staleness: 0.1,
          },
        },
        actualMinutes: 38,
        completedAt: '2026-12-13T14:00:00.000Z',
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });
      expect(getUnlockedSkills(useAppStore.getState().graph!)).toContain('WebGL Shaders');

      // 7. Weekend Macro-Planning & Quarterly Sit-Down
      // Filter Idea Vault & promote idea with atomic swap when cap is re-filled
      const webglIdeas = filterIdeaVault(useAppStore.getState().graph!, {
        search: 'isometric',
        domain: 'fun_projects',
      });
      expect(webglIdeas).toHaveLength(1);

      await useAppStore.getState().mutateGraphAndPersist({
        updater: (g, now) => {
          // Promote idea as an initiative into fun_projects (1 active left -> fills to 2/2)
          return promoteIdeaToNode(g, {
            ideaId: webglIdeas[0].id,
            status: 'active_orbit',
            nodeType: 'initiative',
            horizon: 'cycle',
            qualitativePriority: 'high',
            estimatedMinutes: 45,
            energyLevel: 'high',
            now,
          });
        },
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });

      expect(
        getActiveInitiativesForDomain(useAppStore.getState().graph!, 'fun_projects'),
      ).toHaveLength(2);

      // Add another idea, perform atomic swapHibernateId promotion when 2/2 full,
      // and flush an offline graph mutation on reconnect
      const benchmarkInit = useAppStore
        .getState()
        .graph!.nodes.find((n) => n.title === 'Benchmark PWA Offline Cache')!;
      expect(benchmarkInit).toBeDefined();

      const graphShaBeforeOffline = remote.files.get('graph.enc.json')?.sha;
      await useAppStore.getState().mutateGraphAndPersist({
        updater: (g, now) => {
          const withSecondIdea = addIdeaVaultItem(
            g,
            {
              id: 'idea-swap-2',
              title: 'Build Offline Telemetry Inspector',
              notes: 'Swap into full fun_projects domain',
              domain: 'fun_projects',
              tags: ['telemetry'],
              createdAt: now,
              updatedAt: now,
            },
            now,
          );
          return promoteIdeaToNode(withSecondIdea, {
            ideaId: 'idea-swap-2',
            status: 'active_orbit',
            nodeType: 'initiative',
            horizon: 'cycle',
            qualitativePriority: 'high',
            estimatedMinutes: 35,
            energyLevel: 'medium',
            swapHibernateId: benchmarkInit.id,
            now,
          });
        },
        vault: deviceAVault,
        isOnline: false,
        fetchImpl: remote.fetchImpl,
      });

      expect(useAppStore.getState().graphDirty).toBe(true);
      expect(
        getActiveInitiativesForDomain(useAppStore.getState().graph!, 'fun_projects'),
      ).toHaveLength(2);
      expect(
        useAppStore
          .getState()
          .graph!.nodes.find((n) => n.id === benchmarkInit.id)?.status,
      ).toBe('hibernating');

      // Reconnecting flushes dirty local graph to remote GitHub
      await useAppStore.getState().syncWorkspace({
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });
      expect(useAppStore.getState().graphDirty).toBe(false);
      expect(remote.files.get('graph.enc.json')?.sha).not.toBe(graphShaBeforeOffline);

      // Hibernating node WITHOUT approaching deadline stays excluded from Compass;
      // giving a hibernating node an approaching deadline surfaces it cleanly
      const recWithDeadlineOverride = recommendNextAction(
        {
          ...useAppStore.getState().graph!,
          nodes: useAppStore.getState().graph!.nodes.map((n) =>
            n.id === benchmarkInit.id
              ? { ...n, deadline: '2026-12-14T12:00:00.000Z' }
              : n,
          ),
        },
        useAppStore.getState().habits!,
        {
          availableMinutes: 30,
          energyLevel: 'low',
          now: '2026-12-13T12:00:00.000Z',
        },
        { mode: 'quick-win' },
      );
      expect(recWithDeadlineOverride.primary?.id).toBe(benchmarkInit.id);

      // Attempting to shrink fun_projects WIP cap below 2 active initiatives must fail cleanly
      await expect(
        useAppStore.getState().mutateGraphAndPersist({
          updater: (g, now) => ({
            ...g,
            updatedAt: now,
            wipConfig: {
              ...g.wipConfig,
              domainOverrides: { fun_projects: 1 },
            },
          }),
          vault: deviceAVault,
          isOnline: true,
          fetchImpl: remote.fetchImpl,
        }),
      ).rejects.toThrow(/WIP cap/i);
      expect(useAppStore.getState().syncError).toBeNull();
      expect(validateWipCaps(useAppStore.getState().graph!)).toEqual([]);

      // Quarterly Sit-Down: 5-horizon alignment (NO annual horizon) + 4 x 3-week cycles
      expect((STRATEGIC_HORIZONS as readonly string[]).includes('annual')).toBe(false);
      const reflection = buildQuarterlyReflectionSummary(
        useAppStore.getState().graph!,
        '2026-12-13T14:30:00.000Z',
      );
      expect(reflection.completedTotal).toBe(2);
      expect(reflection.calibrationSamples).toBe(2);
      expect(reflection.unlockedSkills).toContain('WebGL Shaders');

      await useAppStore.getState().mutateGraphAndPersist({
        updater: (g, now) => {
          let next = addAlignedGoal(g, {
            title: 'Build Interactive Creative Tools',
            domain: 'fun_projects',
            horizon: 'life',
            now,
          });
          const lifeGoal = next.nodes.find((n) => n.horizon === 'life')!;
          next = addAlignedGoal(next, {
            title: 'Master 3D Browser Graphics',
            domain: 'fun_projects',
            horizon: 'six_month',
            parentId: lifeGoal.id,
            now,
          });
          const sixMonthGoal = next.nodes.find((n) => n.horizon === 'six_month')!;
          next = addAlignedGoal(next, {
            title: 'Ship xTracker 3D Compass',
            domain: 'fun_projects',
            horizon: 'quarterly',
            parentId: sixMonthGoal.id,
            now,
          });
          const quarterlyGoal = next.nodes.find((n) => n.horizon === 'quarterly')!;
          const planned = planQuarterWithFourCycles(next, {
            quarterLabel: '2026-Q4',
            startDate: '2026-12-14T00:00:00.000Z',
            cycleTitles: ['Polish 3D View', 'Perf', 'Refinement', 'Retro'],
            goalIds: [quarterlyGoal.id],
            activateFirst: true,
            now,
          });
          const activeCycle = planned.cycles.find((c) => c.status === 'active')!;
          return assignNodeToCycle(planned.graph, shaderInit.id, activeCycle.id, now);
        },
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });

      const cycleProgress = getActiveCycleProgress(useAppStore.getState().graph!);
      expect(cycleProgress.cycle?.title).toBe('Polish 3D View');
      expect(cycleProgress.totalNodes).toBe(2);
      expect(cycleProgress.completedNodes).toBe(2);
      expect(cycleProgress.completionPct).toBe(100);

      // 8. Device B Multi-Device Unlock & Cross-Device Encrypted Sync
      resetAppStore();

      await expect(
        completeDeviceOnboarding(
          {
            repoUrl: 'example-owner/xTracker_Data',
            branch: 'main',
            pat: DUMMY_PAT,
            passphrase: WRONG_PASSPHRASE,
          },
          { vault: deviceBVault, fetchImpl: remote.fetchImpl },
        ),
      ).rejects.toThrow(/Incorrect master passphrase/i);
      expect(await deviceBVault.getVaultKey()).toBeNull();

      const onboardB = await completeDeviceOnboarding(
        {
          repoUrl: 'example-owner/xTracker_Data',
          branch: 'main',
          pat: DUMMY_PAT,
          passphrase: TEST_PASSPHRASE,
        },
        { vault: deviceBVault, fetchImpl: remote.fetchImpl },
      );
      expect(onboardB.mode).toBe('unlocked');

      await useAppStore.getState().hydrateFromVault(deviceBVault);
      await useAppStore.getState().syncWorkspace({
        vault: deviceBVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });

      const deviceBState = useAppStore.getState();
      expect(deviceBState.graph?.cycles).toHaveLength(4);
      expect(deviceBState.habits?.habits).toHaveLength(1);
      expect(getUnlockedSkills(deviceBState.graph!)).toContain('WebGL Shaders');
      for (const key of Object.keys(weightsAfter) as Array<keyof typeof weightsAfter>) {
        expect(deviceBState.graph?.scoringWeights[key]).toBeCloseTo(weightsAfter[key], 10);
      }

      // Device B sends a brain dump capture -> Device A pulls and decrypts it
      const captureFromB = await deviceBState.submitQuickCapture({
        rawText: 'Follow-up note captured from mobile device B',
        suggestedDomain: 'admin_maintenance',
        vault: deviceBVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });
      expect(captureFromB.status).toBe('synced');

      resetAppStore();
      await useAppStore.getState().hydrateFromVault(deviceAVault);
      await useAppStore.getState().syncWorkspace({
        vault: deviceAVault,
        isOnline: true,
        fetchImpl: remote.fetchImpl,
      });
      expect(useAppStore.getState().pendingInbox).toHaveLength(1);
      expect(useAppStore.getState().pendingInbox[0].capture.rawText).toBe(
        'Follow-up note captured from mobile device B',
      );

      // Final sanity check: every remote GitHub value is an encrypted envelope (base64 encoded JSON)
      for (const remoteFile of remote.files.values()) {
        const parsedEnv = JSON.parse(remoteFile.rawText) as Partial<EncryptedEnvelope>;
        expect(parsedEnv.schemaVersion).toBe(1);
        expect(typeof parsedEnv.iv).toBe('string');
        expect(typeof parsedEnv.ciphertext).toBe('string');
        expect(bytesToBase64(base64ToBytes(parsedEnv.iv!))).toBe(parsedEnv.iv);
      }
    },
  );

  it('computes dynamic default quarter label and start date cleanly', () => {
    expect(getDefaultQuarterPlan(new Date('2026-02-10T09:00:00.000Z'))).toEqual({
      quarterLabel: '2026-Q1',
      startDate: '2026-02-10',
    });
    expect(getDefaultQuarterPlan(new Date('2026-12-13T18:00:00.000Z'))).toEqual({
      quarterLabel: '2026-Q4',
      startDate: '2026-12-13',
    });
  });
});
