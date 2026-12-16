const TZ_OFFSETS_HOURS: Record<string, number> = {
  JST: 9,
  'Asia/Tokyo': 9,
  AEST: 10,
  AEDT: 11,
  'Australia/Melbourne': 10,
  UTC: 0,
};

/**
 * Returns the minimum elapsed hours before the next scheduled comp refresh (and per-comp
 * freshness skip threshold). Uses a 4-hour buffer on >=12h cycles (e.g. 20h for a 24h daily
 * schedule) so a 45–90 minute run that finishes after 01:30 JST never causes the next night's
 * 01:00 JST window to be skipped (which previously turned 24h schedules into 48h gaps).
 */
export function computeCompMinGapHours(cycleHours: number): number {
  const safeCycle = Math.max(6, Number.isFinite(cycleHours) ? cycleHours : 24);
  if (safeCycle >= 12) return Math.max(6, safeCycle - 4);
  return Math.max(1, safeCycle - 1);
}

export interface ScheduledCompDecision {
  shouldRun: boolean;
  isManual: boolean;
  minGapHours: number;
  reason: string;
}

export function evaluateScheduledCompRefresh(input: {
  nowMs?: number;
  tz: string;
  targetTime: string;
  cycleHours: number;
  lastCompletedAt: string | null;
  manualRequestedAt: string | null;
  state: string | null;
}): ScheduledCompDecision {
  const nowMs = input.nowMs ?? Date.now();
  const safeCycle = Math.max(6, Number.isFinite(input.cycleHours) ? input.cycleHours : 24);
  const minGapHours = computeCompMinGapHours(safeCycle);

  const isManualQueued =
    input.state === 'queued' ||
    (Boolean(input.manualRequestedAt) &&
      (!input.lastCompletedAt || Date.parse(input.manualRequestedAt!) > Date.parse(input.lastCompletedAt)));

  if (isManualQueued) {
    return {
      shouldRun: true,
      isManual: true,
      minGapHours,
      reason: `Manual Comp Refresh requested at ${input.manualRequestedAt} — smart-refreshing stale comps (> ${minGapHours}h) oldest-first!`,
    };
  }

  const offsetH = TZ_OFFSETS_HOURS[input.tz] ?? 9;
  const localNow = new Date(nowMs + offsetH * 3_600_000);
  const currentHour = localNow.getUTCHours();
  const targetHour = Number(String(input.targetTime || '01:00').split(':')[0] || 1);

  if (currentHour !== targetHour) {
    return {
      shouldRun: false,
      isManual: false,
      minGapHours,
      reason: `Skipping: current hour ${currentHour}:00 ${input.tz} != target ${input.targetTime} ${input.tz}`,
    };
  }

  const hoursSinceLast = input.lastCompletedAt
    ? (nowMs - Date.parse(input.lastCompletedAt)) / 3_600_000
    : Infinity;

  if (hoursSinceLast < minGapHours) {
    return {
      shouldRun: false,
      isManual: false,
      minGapHours,
      reason: `Skipping: last completed ${hoursSinceLast.toFixed(1)}h ago < ${minGapHours}h min gap (${safeCycle}h cycle)`,
    };
  }

  return {
    shouldRun: true,
    isManual: false,
    minGapHours,
    reason: `Starting automatic comp refresh (${safeCycle}h cycle, ${input.targetTime} ${input.tz})`,
  };
}
