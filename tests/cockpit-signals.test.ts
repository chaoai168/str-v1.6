import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  evalInboxLight,
  evalOccupancyLight,
  evalPricingLight,
  evalRevenueLight,
  evalReviewsLight,
  evalSystemLight,
  evalTaxLight,
} from '../src/lib/services/cockpit-signals';

describe('Deterministic Cockpit Traffic-Light Rules', () => {
  it('evaluates Revenue by net profit, 40%/45% margin, and data completeness', () => {
    assert.equal(evalRevenueLight({ netProfit: 1_500_000, grossMarginPct: 61, missingIssueCount: 0, bookings: 20 }).color, 'green');
    assert.equal(evalRevenueLight({ netProfit: 500_000, grossMarginPct: 42, missingIssueCount: 0, bookings: 10 }).color, 'amber');
    assert.equal(evalRevenueLight({ netProfit: 500_000, grossMarginPct: 55, missingIssueCount: 2, bookings: 10 }).color, 'amber');
    assert.equal(evalRevenueLight({ netProfit: 200_000, grossMarginPct: 38, missingIssueCount: 0, bookings: 10 }).color, 'red');
    assert.equal(evalRevenueLight({ netProfit: -50_000, grossMarginPct: 50, missingIssueCount: 0, bookings: 5 }).color, 'red');
  });

  it('evaluates Occupancy by Hokkaido season baseline and 14-day empty unit guard', () => {
    // Shoulder month (Nov): 31% is Green if no empty 14d units
    assert.equal(evalOccupancyLight({ occPct: 31, monthNumber: 11, emptyNext14dUnits: [] }).color, 'green');
    assert.equal(evalOccupancyLight({ occPct: 20, monthNumber: 11, emptyNext14dUnits: [] }).color, 'amber');
    assert.equal(evalOccupancyLight({ occPct: 12, monthNumber: 11, emptyNext14dUnits: [] }).color, 'red');
    // Peak month (Jan): needs 50% for Green, 40% for Amber
    assert.equal(evalOccupancyLight({ occPct: 55, monthNumber: 1, emptyNext14dUnits: [] }).color, 'green');
    assert.equal(evalOccupancyLight({ occPct: 44, monthNumber: 1, emptyNext14dUnits: [] }).color, 'amber');
    // Any unit empty in next 14 days is Red
    assert.equal(evalOccupancyLight({ occPct: 65, monthNumber: 1, emptyNext14dUnits: ['Tokinoma'] }).color, 'red');
  });

  it('evaluates Pricing by 40% floor violations and next-30d updates', () => {
    assert.equal(evalPricingLight({ belowFloorNights: 0, nearTermPendingCount: 0 }).color, 'green');
    assert.equal(evalPricingLight({ belowFloorNights: 0, nearTermPendingCount: 4 }).color, 'amber');
    assert.equal(evalPricingLight({ belowFloorNights: 1, nearTermPendingCount: 0 }).color, 'red');
  });

  it('evaluates Inbox by wait time (>=2h) and arriving/in-house urgency', () => {
    const nowMs = Date.parse('2026-11-24T12:00:00Z');
    assert.equal(evalInboxLight({ waiting: [], todayJst: '2026-11-24', tomorrowJst: '2026-11-25', nowMs }).color, 'green');
    assert.equal(
      evalInboxLight({
        waiting: [{ checkin: '2026-12-20', checkout: '2026-12-25', last_message_at: '2026-11-24T11:30:00Z' }],
        todayJst: '2026-11-24',
        tomorrowJst: '2026-11-25',
        nowMs,
      }).color,
      'amber'
    );
    assert.equal(
      evalInboxLight({
        waiting: [{ checkin: '2026-12-20', checkout: '2026-12-25', last_message_at: '2026-11-24T09:00:00Z' }],
        todayJst: '2026-11-24',
        tomorrowJst: '2026-11-25',
        nowMs,
      }).color,
      'red'
    );
    assert.equal(
      evalInboxLight({
        waiting: [{ checkin: '2026-11-25', checkout: '2026-11-28', last_message_at: '2026-11-24T11:55:00Z' }],
        todayJst: '2026-11-24',
        tomorrowJst: '2026-11-25',
        nowMs,
      }).color,
      'red'
    );
  });

  it('evaluates Reviews, System, and Tax rules accurately', () => {
    assert.equal(evalReviewsLight({ avgScore: 4.8, recentUnreplied: [], scorecards: [{ unit: 'A', abbScore: 4.9, bkgScore: 9.2 }] }).color, 'green');
    assert.equal(evalReviewsLight({ avgScore: 4.8, recentUnreplied: [{ overall_score: 5, score_scale: 5 }], scorecards: [] }).color, 'amber');
    assert.equal(evalReviewsLight({ avgScore: 4.8, recentUnreplied: [{ overall_score: 3, score_scale: 5 }], scorecards: [] }).color, 'red');
    assert.equal(evalReviewsLight({ avgScore: 4.8, recentUnreplied: [], scorecards: [{ unit: 'B', abbScore: 4.3, bkgScore: null }] }).color, 'red');

    assert.equal(evalSystemLight('healthy').color, 'green');
    assert.equal(evalSystemLight('warning').color, 'amber');
    assert.equal(evalSystemLight('error').color, 'red');

    assert.equal(evalTaxLight({ missingRateCount: 0, daysLeftInMonth: 12, exportedThisMonth: false }).color, 'green');
    assert.equal(evalTaxLight({ missingRateCount: 0, daysLeftInMonth: 3, exportedThisMonth: false }).color, 'amber');
    assert.equal(evalTaxLight({ missingRateCount: 0, daysLeftInMonth: 3, exportedThisMonth: true }).color, 'green');
    assert.equal(evalTaxLight({ missingRateCount: 1, daysLeftInMonth: 15, exportedThisMonth: true }).color, 'red');
  });
});
