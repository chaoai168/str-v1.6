import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { reconcileComposeWithServer, type LocalComposeEntry } from '../src/lib/compose-reconciliation';

describe('AI Draft Multi-Reservation Switch & Reconciliation', () => {
  it('reproduces Salinda -> Choon Buay -> Salinda: finished AI_Draft always replaces waiting raw instruction even if browser clock is ahead', () => {
    const jobCreatedIso = '2026-12-25T01:31:52.732Z';
    const aiFinishedIso = '2026-12-25T01:32:35.234Z';

    // Simulate Mac/iPhone browser clock running 5 minutes ahead of server UTC!
    const skewedBrowserNowMs = Date.parse('2026-12-25T01:37:00.000Z');

    // User typed raw instruction on Salinda (132), pressed AI Draft, and switched to Choon Buay (140)
    const salindaLocalWip: LocalComposeEntry = {
      body: 'draft a polite message that they can checkin anytime from 15:00 and we will coordinate with housekeeping to see if early check in is possible',
      template: 'Chk_In',
      updatedAt: skewedBrowserNowMs,
      awaitingAiSinceMs: Date.parse(jobCreatedIso),
    };

    // User returns to Salinda after her AI draft finished on server
    const action = reconcileComposeWithServer({
      localWip: salindaLocalWip,
      serverDraft: {
        body: 'Dear Salinda,\n\nYes, you are welcome to check in anytime from 15:00 today via self check-in.',
        template_key: 'AI_Draft',
        origin: 'ai',
        updated_at: aiFinishedIso,
      },
      latestHostMsgMs: Date.parse('2026-12-24T12:08:20.026Z'),
      nowMs: skewedBrowserNowMs,
    });

    assert.equal(action.kind, 'load_server_draft');
    assert.equal(action.template, 'AI_Draft');
    assert.ok(action.body.startsWith('Dear Salinda,'));
    assert.equal(action.updatedAt, Date.parse(aiFinishedIso));
  });

  it('keeps showing the user instruction while the background AI draft is still running (older AI draft does not prematurely overwrite)', () => {
    const olderAiDraftIso = '2026-12-24T10:00:00.000Z';
    const newJobCreatedIso = '2026-12-25T01:31:52.732Z';

    const localWip: LocalComposeEntry = {
      body: 'draft a message confirming early check in with housekeeping',
      template: '',
      updatedAt: Date.parse(newJobCreatedIso) - 1000,
      awaitingAiSinceMs: Date.parse(newJobCreatedIso),
    };

    const action = reconcileComposeWithServer({
      localWip,
      serverDraft: {
        body: 'Old AI draft from yesterday',
        template_key: 'AI_Draft',
        origin: 'ai',
        updated_at: olderAiDraftIso,
      },
    });

    assert.equal(action.kind, 'keep_local');
  });

  it('preserves manual user edits typed AFTER AI draft finished (no awaitingAiSinceMs flag)', () => {
    const aiFinishedIso = '2026-12-25T01:32:35.234Z';
    const manualEditMs = Date.parse('2026-12-25T01:34:00.000Z');

    const localWip: LocalComposeEntry = {
      body: 'Dear Salinda, I edited this manually to say 14:30 is OK!',
      template: 'AI_Draft',
      updatedAt: manualEditMs,
      // awaitingAiSinceMs is undefined because user typed in textarea
    };

    const action = reconcileComposeWithServer({
      localWip,
      serverDraft: {
        body: 'Dear Salinda, original AI draft before manual edit',
        template_key: 'AI_Draft',
        origin: 'ai',
        updated_at: aiFinishedIso,
      },
    });

    assert.equal(action.kind, 'keep_local');
  });

  it('clears stale local WIP when a host reply was already sent from another device', () => {
    const localWip: LocalComposeEntry = {
      body: 'Unsent draft typed on laptop',
      template: '',
      updatedAt: Date.parse('2026-12-25T01:00:00.000Z'),
    };

    const action = reconcileComposeWithServer({
      localWip,
      serverDraft: null,
      latestHostMsgMs: Date.parse('2026-12-25T01:05:00.000Z'),
    });

    assert.equal(action.kind, 'clear_local');
  });
});
