export interface LocalComposeEntry {
  body: string;
  template: string;
  updatedAt: number;
  /**
   * Server timestamp (ms) when a background AI draft job was queued for this reservation.
   * Present only while the box holds the submitted instruction awaiting the finished AI_Draft.
   * Cleared immediately if the user manually edits the compose box or once the AI_Draft loads.
   */
  awaitingAiSinceMs?: number;
}

export interface ServerDraftSnapshot {
  body: string;
  template_key?: string | null;
  origin?: string | null;
  updated_at?: string | null;
}

export type ComposeReconcileAction =
  | { kind: 'keep_local' }
  | { kind: 'clear_local' }
  | { kind: 'load_server_draft'; body: string; template: string; updatedAt: number };

const AI_TIMESTAMP_SKEW_TOLERANCE_MS = 2000;

/**
 * Pure, deterministic reconciliation between a reservation's local browser WIP compose entry
 * and the authoritative server state (active draft + latest sent host message).
 *
 * Guarantees:
 * 1. A finished server AI_Draft ALWAYS replaces a waiting raw instruction, even under browser/server clock skew.
 * 2. A manual user edit typed after AI completion (no `awaitingAiSinceMs`) is preserved over older server drafts.
 * 3. A host reply sent from another device clears stale local WIP.
 */
export function reconcileComposeWithServer(input: {
  localWip?: LocalComposeEntry | null;
  serverDraft?: ServerDraftSnapshot | null;
  latestHostMsgMs?: number;
  nowMs?: number;
}): ComposeReconcileAction {
  const { localWip, serverDraft } = input;
  const latestHostMsgMs = input.latestHostMsgMs ?? 0;
  const nowMs = input.nowMs ?? Date.now();
  const serverDraftMs = serverDraft?.updated_at ? Date.parse(serverDraft.updated_at) : 0;
  const hasValidServerMs = Number.isFinite(serverDraftMs) && serverDraftMs > 0;
  const isServerAiDraft = Boolean(
    serverDraft?.body && (serverDraft.template_key === 'AI_Draft' || serverDraft.origin === 'ai')
  );

  // 1. If the box is waiting for a queued/running AI draft, any AI_Draft saved at or after job start
  //    ALWAYS wins immediately (comparing server timestamps only -> immune to browser clock skew).
  if (localWip && typeof localWip.awaitingAiSinceMs === 'number') {
    if (isServerAiDraft && hasValidServerMs && serverDraftMs >= localWip.awaitingAiSinceMs - AI_TIMESTAMP_SKEW_TOLERANCE_MS) {
      return {
        kind: 'load_server_draft',
        body: serverDraft!.body,
        template: serverDraft!.template_key || 'AI_Draft',
        updatedAt: serverDraftMs,
      };
    }
    return { kind: 'keep_local' };
  }

  // 2. If a host reply was sent from another device AFTER our local unsaved WIP (and no newer server draft exists), clear stale WIP.
  if (localWip && latestHostMsgMs > localWip.updatedAt && serverDraftMs <= latestHostMsgMs) {
    return { kind: 'clear_local' };
  }

  // 3. If the server has a draft and either there is no local WIP or the server draft is strictly newer, load it.
  if (serverDraft?.body && (!localWip || (hasValidServerMs && serverDraftMs > localWip.updatedAt))) {
    return {
      kind: 'load_server_draft',
      body: serverDraft.body,
      template: serverDraft.template_key || 'Saved',
      updatedAt: hasValidServerMs ? serverDraftMs : nowMs,
    };
  }

  return { kind: 'keep_local' };
}
