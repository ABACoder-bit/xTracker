export {
  createSyncClientFromVault,
  loadOrSyncVaultData,
  persistGraphAndHabits,
  type LoadedVaultData,
  type PersistVaultDocsOptions,
  type PersistVaultDocsResult,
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
