export type TrafficLight = 'green' | 'amber' | 'red';

export interface SignalResult {
  color: TrafficLight;
  reason: string;
}

const PEAK_MONTHS = new Set([12, 1, 2, 7, 8]);

export function evalRevenueLight(input: {
  netProfit: number;
  grossMarginPct: number;
  missingIssueCount: number;
  bookings: number;
}): SignalResult {
  if (input.netProfit < 0) {
    return { color: 'red', reason: 'Net loss this period' };
  }
  if (input.bookings > 0 && input.grossMarginPct < 40) {
    return { color: 'red', reason: `Margin ${input.grossMarginPct}% below 40% floor` };
  }
  if (input.missingIssueCount > 0) {
    return { color: 'amber', reason: `${input.missingIssueCount} stays missing amounts` };
  }
  if (input.bookings > 0 && input.grossMarginPct < 45) {
    return { color: 'amber', reason: `Margin ${input.grossMarginPct}% (target 45%+)` };
  }
  if (input.bookings === 0) {
    return { color: 'amber', reason: 'No confirmed stays in period' };
  }
  return { color: 'green', reason: `Profitable · ${input.grossMarginPct}% margin` };
}

export function evalOccupancyLight(input: {
  occPct: number;
  monthNumber: number;
  emptyNext14dUnits: string[];
}): SignalResult {
  const isPeak = PEAK_MONTHS.has(input.monthNumber);
  const greenMin = isPeak ? 50 : 25;
  const amberMin = greenMin - 10;

  if (input.emptyNext14dUnits.length > 0) {
    return {
      color: 'red',
      reason: `${input.emptyNext14dUnits.length} unit${input.emptyNext14dUnits.length === 1 ? '' : 's'} empty next 14d`,
    };
  }
  if (input.occPct < amberMin) {
    return { color: 'red', reason: `${input.occPct}% below ${isPeak ? 'peak' : 'shoulder'} baseline` };
  }
  if (input.occPct < greenMin) {
    return { color: 'amber', reason: `${input.occPct}% vs ${greenMin}% ${isPeak ? 'peak' : 'shoulder'} target` };
  }
  return { color: 'green', reason: `${input.occPct}% on ${isPeak ? 'peak' : 'shoulder'} baseline` };
}

export function evalPricingLight(input: {
  belowFloorNights: number;
  nearTermPendingCount: number;
}): SignalResult {
  if (input.belowFloorNights > 0) {
    return { color: 'red', reason: `${input.belowFloorNights} nights below 40% floor` };
  }
  if (input.nearTermPendingCount > 0) {
    return { color: 'amber', reason: `${input.nearTermPendingCount} updates open in next 30d` };
  }
  return { color: 'green', reason: 'Next 30d priced above floor' };
}

export function evalInboxLight(input: {
  waiting: Array<{ checkin: string; checkout: string; last_message_at: string | null }>;
  todayJst: string;
  tomorrowJst: string;
  nowMs: number;
}): SignalResult {
  if (input.waiting.length === 0) {
    return { color: 'green', reason: 'Zero guests waiting' };
  }
  let arrivingOrInHouse = 0;
  let overTwoHours = 0;
  for (const r of input.waiting) {
    if (r.checkin <= input.tomorrowJst && r.checkout >= input.todayJst) {
      arrivingOrInHouse++;
    }
    if (r.last_message_at) {
      const ts = Date.parse(r.last_message_at);
      if (Number.isFinite(ts) && input.nowMs - ts >= 2 * 3600_000) {
        overTwoHours++;
      }
    }
  }
  if (arrivingOrInHouse > 0) {
    return { color: 'red', reason: `${arrivingOrInHouse} arriving or in-house guest waiting` };
  }
  if (overTwoHours > 0) {
    return { color: 'red', reason: `${overTwoHours} guest waiting over 2 hours` };
  }
  return { color: 'amber', reason: `${input.waiting.length} waiting under 2 hours` };
}

export function evalReviewsLight(input: {
  avgScore: number | null;
  recentUnreplied: Array<{ overall_score: number | null; score_scale: number }>;
  scorecards: Array<{ unit: string; abbScore: number | null; bkgScore: number | null }>;
}): SignalResult {
  const lowRecent = input.recentUnreplied.filter(
    (r) =>
      r.overall_score !== null &&
      ((r.score_scale <= 5 && r.overall_score < 4) || (r.score_scale > 5 && r.overall_score < 8))
  );
  if (lowRecent.length > 0) {
    return { color: 'red', reason: `${lowRecent.length} low recent review needs response` };
  }
  const lowUnit = input.scorecards.find(
    (s) => (s.abbScore !== null && s.abbScore < 4.5) || (s.bkgScore !== null && s.bkgScore < 8.5)
  );
  if (lowUnit) {
    return { color: 'red', reason: `${lowUnit.unit} average below 4.5★` };
  }
  if (input.recentUnreplied.length > 0) {
    return { color: 'amber', reason: `${input.recentUnreplied.length} recent reviews awaiting reply` };
  }
  if (input.avgScore !== null && input.avgScore < 4.7) {
    return { color: 'amber', reason: `Average ${input.avgScore}★ (target 4.7★+)` };
  }
  return { color: 'green', reason: 'Strong scores · all recent replied' };
}

export function evalSystemLight(overallStatus?: 'healthy' | 'warning' | 'error'): SignalResult {
  if (overallStatus === 'error') return { color: 'red', reason: 'Live sync or data error' };
  if (overallStatus === 'warning') return { color: 'amber', reason: 'Core live · background reminder' };
  return { color: 'green', reason: 'All 7 live feeds healthy' };
}

export function evalTaxLight(input: {
  missingRateCount: number;
  daysLeftInMonth: number;
  exportedThisMonth: boolean;
}): SignalResult {
  if (input.missingRateCount > 0) {
    return { color: 'red', reason: `${input.missingRateCount} stays missing guest count or tier` };
  }
  if (input.daysLeftInMonth <= 5 && !input.exportedThisMonth) {
    return { color: 'amber', reason: 'Month ending soon · export filing CSV' };
  }
  return { color: 'green', reason: 'All stays mapped · ready to file' };
}
