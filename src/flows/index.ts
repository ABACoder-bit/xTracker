export {
  createSyncClientFromVault,
  loadOrSyncVaultData,
  persistGraphAndHabits,
  resolveVaultConflict,
  type LoadedVaultData,
  type PersistVaultDocsOptions,
  type PersistVaultDocsResult,
  type VaultConflictDoc,
} from './vaultSession.ts';

export {
  submitBrainDump,
  type SubmitBrainDumpOptions,
  type SubmitBrainDumpResult,
} from './quickCapture.ts';

export {
  applyTriageDecision,
  commitTriageBatch,
  loadPendingInboxCaptures,
  type CommitTriageBatchOptions,
  type CommitTriageBatchResult,
  type PendingInboxCapture,
  type TriageDecision,
} from './mergeTriage.ts';

export {
  completeCompassItemAndPersist,
  logDeferredHabitTimeAndPersist,
  logDeferredNodeTimeAndPersist,
  recordCompassFeedbackAndPersist,
} from './compassActions.ts';
