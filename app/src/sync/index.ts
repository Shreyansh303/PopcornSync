// The sync core: shared clock, shared playback state, drift control and the coordinator. Pure logic,
// no DOM. See app/README.md, "Sync".

export { DEFAULT_CLOCK, SharedClock } from './clock.ts';
export type { PingStamp, PongStamp, SharedClockConfig } from './clock.ts';
export { DEFAULT_DRIFT, DriftController } from './drift.ts';
export type { DriftConfig, DriftDecision, DriftStats } from './drift.ts';
export { parseAction, parseState, parseSyncMessage, SYNC_EXTENSIONS, SYNC_TYPE } from './messages.ts';
export type { Ack, ActionMsg, Digest, PingMsg, PongMsg, ResyncMsg, StateMsg, StatusMsg, SyncMessage } from './messages.ts';
export { formatDuration, formatTime, noteText } from './notes.ts';
export type { ActionNote, BackNote, NoteKind, NoteRef, SyncNote, Who } from './notes.ts';
export { DEFAULT_SYNC_TIMING, SyncSession } from './session.ts';
export type { PlayerPort, SyncEvents, SyncPhase, SyncSessionOptions, SyncStats, SyncTiming, SyncView } from './session.ts';
export { actionKey, applyAction, compareActions, expectedPosition, foldActions, initialState, isRunning, stateDigest } from './state.ts';
export type { ActionKind, Hold, HoldWhy, PlaybackState, Snapshot, SyncAction } from './state.ts';
