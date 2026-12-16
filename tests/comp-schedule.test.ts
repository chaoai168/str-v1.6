import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeCompMinGapHours, evaluateScheduledCompRefresh } from '../src/lib/comp-schedule';

describe('Comp Refresh 24h Schedule Math', () => {
  it('uses a 20h min gap for 24h daily cycles so a 48-minute run finishing at 02:36 JST still runs at 01:00 JST next night', () => {
    assert.equal(computeCompMinGapHours(24), 20);
    assert.equal(computeCompMinGapHours(48), 44);
    assert.equal(computeCompMinGapHours(72), 68);

    // Exact production regression: Dec 14 finished at 02:36 JST (2026-12-13T17:36:34Z)
    // Next night check at Dec 15 01:05 JST (2026-12-14T16:05:00Z) = 22.47h later
    const decision = evaluateScheduledCompRefresh({
      nowMs: Date.parse('2026-12-14T16:05:00Z'),
      tz: 'JST',
      targetTime: '01:00',
      cycleHours: 24,
      lastCompletedAt: '2026-12-13T17:36:34.207Z',
      manualRequestedAt: '2026-12-06T01:18:37.979Z',
      state: 'paused_captcha',
    });

    assert.equal(decision.shouldRun, true);
    assert.equal(decision.isManual, false);
    assert.equal(decision.minGapHours, 20);
  });

  it('prevents running twice inside the same 01:00 JST hour', () => {
    const decision = evaluateScheduledCompRefresh({
      nowMs: Date.parse('2026-12-14T16:55:00Z'), // 01:55 JST
      tz: 'JST',
      targetTime: '01:00',
      cycleHours: 24,
      lastCompletedAt: '2026-12-14T16:40:00Z', // 01:40 JST (15m ago)
      manualRequestedAt: null,
      state: 'done',
    });

    assert.equal(decision.shouldRun, false);
  });

  it('runs immediately outside target hour when manual Comp Refresh is queued', () => {
    const decision = evaluateScheduledCompRefresh({
      nowMs: Date.parse('2026-12-15T01:00:00Z'), // 10:00 JST
      tz: 'JST',
      targetTime: '01:00',
      cycleHours: 24,
      lastCompletedAt: '2026-12-14T16:40:00Z',
      manualRequestedAt: '2026-12-15T00:59:00Z',
      state: 'queued',
    });

    assert.equal(decision.shouldRun, true);
    assert.equal(decision.isManual, true);
  });
});
