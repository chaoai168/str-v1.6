/**
 * Verified Price Engine V1.2 configuration:
 * - 10 Property Groups (exact order & default: Tokinoma)
 * - Exact Furano (F), Otaru (O), and Sapporo (S) period calendars from Price Engine V1.2
 * - Deterministic Airbnb cleaning fee = cleanCost / (1 - 0.155)
 */

export type RegionKey = 'F' | 'O' | 'S';
export type SeasonTier = 'Peak' | 'High' | 'Mid' | 'Low';

export interface PropertyGroupConfig {
  id: string;
  label: string;
  region: RegionKey;
  propertyCodes: string[];
}

export interface V12PeriodDef {
  num: number;
  name: string;
  startMmDd: string; // MM-DD
  endMmDd: string;   // MM-DD
  rawCategory: string;
  tier: SeasonTier;
}

export interface ResolvedPeriod {
  num: number;
  name: string;
  tier: SeasonTier;
  rawCategory: string;
  startIdx: number;
  remainingNights: number;
  startDate: string; // YYYY-MM-DD (trimmed to window start)
  endDate: string;   // YYYY-MM-DD (trimmed to window end)
  mmddStart: string; // MM/DD
  mmddEnd: string;   // MM/DD
}

export const PROPERTY_GROUPS_V2: PropertyGroupConfig[] = [
  { id: 'tokinoma',      label: 'Tokinoma',         region: 'F', propertyCodes: ['TOKINOMA'] },
  { id: 'shirakaba',     label: 'Shirakaba',        region: 'O', propertyCodes: ['SHIRAKABA'] },
  { id: 'p103',          label: 'P103',             region: 'O', propertyCodes: ['PIER6-103'] },
  { id: 'p203_101_202',  label: 'P203, P101, P202', region: 'O', propertyCodes: ['PIER6-203', 'PIER6-101', 'PIER6-202'] },
  { id: 'lavender',      label: 'Lavender',         region: 'S', propertyCodes: ['LAVENDER'] },
  { id: 'lilac',         label: 'Lilac',            region: 'S', propertyCodes: ['LILAC'] },
  { id: 'odori_501_601', label: 'Odori 501, 601',   region: 'S', propertyCodes: ['ODORI501', 'ODORI601'] },
  { id: 'l203',          label: 'L203',             region: 'S', propertyCodes: ['LARC203'] },
  { id: 'l201_303',      label: 'L201, 303',        region: 'S', propertyCodes: ['LARC201', 'LARC303'] },
  { id: 'l202',          label: 'L202',             region: 'S', propertyCodes: ['LARC202'] },
];

function mapSeasonTier(raw: string): SeasonTier {
  const norm = raw.trim().toLowerCase();
  if (norm === 'peak') return 'Peak';
  if (norm === 'v. high' || norm === 'high' || norm === 'mid-high') return 'High';
  if (norm === 'low') return 'Low';
  return 'Mid';
}

function p(num: number, name: string, startMmDd: string, endMmDd: string, rawCategory: string): V12PeriodDef {
  return { num, name, startMmDd, endMmDd, rawCategory, tier: mapSeasonTier(rawCategory) };
}

/** Exact Furano (F) periods from Price Engine V1.2 tab `F` */
export const FURANO_PERIODS: V12PeriodDef[] = [
  p(1,  '春端境',             '04-01', '04-06', 'Mid'),
  p(2,  '春閑散',             '04-07', '04-27', 'Low'),
  p(3,  'GW',                '04-28', '05-09', 'High'),
  p(4,  'GW後',              '05-10', '05-31', 'Mid'),
  p(5,  '初夏',               '06-01', '06-17', 'Mid-High'),
  p(6,  'ラベンダー初',        '06-18', '06-30', 'High'),
  p(7,  'ラベンダー盛',        '07-01', '07-20', 'Peak'),
  p(8,  'ラベンダー後',        '07-21', '08-05', 'Peak'),
  p(9,  'お盆',               '08-06', '08-16', 'Peak'),
  p(10, '晩夏',               '08-17', '08-31', 'Mid-High'),
  p(11, '初秋',               '09-01', '09-09', 'Mid'),
  p(12, '中秋・秋夕',          '09-10', '09-16', 'Mid-High'),
  p(13, 'SW',                '09-17', '09-26', 'High'),
  p(14, '紅葉',               '09-27', '10-07', 'Mid'),
  p(15, 'スポーツ',            '10-08', '10-11', 'High'),
  p(16, '紅葉後半',            '10-12', '10-27', 'Mid'),
  p(17, '文化の日',            '10-28', '11-07', 'High'),
  p(18, '晩秋',               '11-08', '11-18', 'Low'),
  p(19, '勤労感謝',            '11-19', '11-23', 'High'),
  p(20, 'Ski前',             '11-24', '11-26', 'Low'),
  p(21, 'Ski開幕',            '11-27', '12-03', 'Mid'),
  p(22, 'Ski初期',            '12-04', '12-17', 'Mid-High'),
  p(23, 'Xmas前',            '12-18', '12-22', 'High'),
  p(24, 'Xmas/NY',           '12-23', '01-03', 'Peak'),
  p(25, '年始・成人',          '01-04', '01-11', 'Peak'),
  p(26, '1月深雪',            '01-12', '02-03', 'Peak'),
  p(27, '春節・建国・天皇誕',   '02-04', '02-23', 'Peak'),
  p(28, '2月末',              '02-24', '02-28', 'High'),
  p(29, 'Ski終盤',            '03-01', '03-18', 'Mid'),
  p(30, '春分',               '03-19', '03-22', 'High'),
  p(31, '3月下旬',            '03-23', '03-31', 'Mid'),
];

/** Exact Otaru (O) periods from Price Engine V1.2 tab `O` */
export const OTARU_PERIODS: V12PeriodDef[] = [
  p(1,  '春端境',             '04-01', '04-06', 'Mid'),
  p(2,  '春閑散',             '04-07', '04-15', 'Low'),
  p(3,  '桜',                '04-16', '04-27', 'Mid'),
  p(4,  'GW',                '04-28', '05-09', 'High'),
  p(5,  'GW後',              '05-10', '05-31', 'Mid'),
  p(6,  '初夏',               '06-01', '06-30', 'Mid-High'),
  p(7,  '7月前半',            '07-01', '07-15', 'High'),
  p(8,  '海の日',             '07-16', '07-19', 'V. High'),
  p(9,  '合間',               '07-20', '07-22', 'High'),
  p(10, '潮まつり',            '07-23', '07-26', 'Peak'),
  p(11, '盛夏',               '07-27', '08-05', 'Mid-High'),
  p(12, '山の日・盆・RSR',     '08-06', '08-16', 'High'),
  p(13, '晩夏',               '08-17', '09-02', 'Mid'),
  p(14, '祝津花火',            '09-03', '09-05', 'Mid-High'),
  p(15, '初秋',               '09-06', '09-09', 'Mid'),
  p(16, '中秋・秋夕',          '09-10', '09-16', 'Mid-High'),
  p(17, 'SW',                '09-17', '09-26', 'Mid-High'),
  p(18, '山紅葉',             '09-27', '10-07', 'Mid'),
  p(19, 'スポーツ',            '10-08', '10-11', 'Mid-High'),
  p(20, '紅葉・前',            '10-12', '10-28', 'Mid'),
  p(21, '文化の日',            '10-29', '11-07', 'Mid-High'),
  p(22, '紅葉・後',            '11-08', '11-18', 'Mid'),
  p(23, '勤労感謝',            '11-19', '11-23', 'Low'),
  p(24, 'Ski開始',            '11-24', '11-30', 'Mid'),
  p(25, '12月上旬',            '12-01', '12-10', 'Mid-High'),
  p(26, '12月中旬',            '12-11', '12-22', 'High'),
  p(27, 'Xmas/NY',           '12-23', '01-03', 'Peak'),
  p(28, '1月深雪',            '01-04', '01-27', 'High'),
  p(29, '雪祭前',             '01-28', '02-02', 'Peak'),
  p(30, '雪祭・灯路・春節',    '02-03', '02-14', 'Peak'),
  p(31, '2月後半',            '02-15', '02-28', 'High'),
  p(32, '3月前半',            '03-01', '03-18', 'Mid'),
  p(33, '春分',               '03-19', '03-22', 'Mid-High'),
  p(34, '3月下旬',            '03-23', '03-31', 'Mid'),
];

/** Exact Sapporo (S) periods from Price Engine V1.2 tab `S` */
export const SAPPORO_PERIODS: V12PeriodDef[] = [
  p(1,  '春端境',             '04-01', '04-06', 'Mid'),
  p(2,  '春閑散',             '04-07', '04-15', 'Low'),
  p(3,  '桜',                '04-16', '04-27', 'Mid'),
  p(4,  'GW',                '04-28', '05-09', 'High'),
  p(5,  'GW後',              '05-10', '05-17', 'Mid'),
  p(6,  'ライラック',          '05-18', '05-31', 'Mid-High'),
  p(7,  '初夏',               '06-01', '06-07', 'Mid-High'),
  p(8,  'よさこい＋神宮祭',    '06-08', '06-20', 'High'),
  p(9,  '6月下旬',            '06-21', '06-30', 'Mid-High'),
  p(10, '7月前半',            '07-01', '07-15', 'Mid-High'),
  p(11, '海の日',             '07-16', '07-19', 'High'),
  p(12, '盛夏',               '07-20', '08-05', 'High'),
  p(13, 'お盆',               '08-06', '08-16', 'Peak'),
  p(14, '晩夏',               '08-17', '08-26', 'Mid-High'),
  p(15, '道マラソン',          '08-27', '08-30', 'High'),
  p(16, '初秋',               '08-31', '09-09', 'Mid'),
  p(17, '中秋・秋夕',          '09-10', '09-16', 'Mid-High'),
  p(18, 'SW',                '09-17', '09-26', 'Mid-High'),
  p(19, '秋',                '09-27', '10-07', 'Mid'),
  p(20, 'スポーツ',            '10-08', '10-11', 'Mid'),
  p(21, '紅葉',               '10-12', '10-28', 'Mid-High'),
  p(22, '文化の日',            '10-29', '11-07', 'High'),
  p(23, '11月前半',            '11-08', '11-18', 'Low'),
  p(24, '勤労感謝',            '11-19', '11-23', 'Mid-High'),
  p(25, 'Ski開始',            '11-24', '11-30', 'Mid-High'),
  p(26, '12月上旬',            '12-01', '12-10', 'High'),
  p(27, '12月中旬',            '12-11', '12-22', 'V. High'),
  p(28, 'Xmas/NY',           '12-23', '01-03', 'Peak'),
  p(29, '1月深雪',            '01-04', '01-27', 'Mid-High'),
  p(30, '雪祭前',             '01-28', '02-02', 'V. High'),
  p(31, '雪祭・春節',          '02-03', '02-14', 'Peak'),
  p(32, '2月後半',            '02-15', '02-28', 'V. High'),
  p(33, '3月前半',            '03-01', '03-18', 'Mid'),
  p(34, '春分',               '03-19', '03-22', 'Mid-High'),
  p(35, '3月下旬',            '03-23', '03-31', 'Mid'),
];

export function getRegionPeriods(region: RegionKey): V12PeriodDef[] {
  if (region === 'F') return FURANO_PERIODS;
  if (region === 'O') return OTARU_PERIODS;
  return SAPPORO_PERIODS;
}

function isoToUtcMs(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`);
}

function utcMsToIso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Resolves exact Price Engine V1.2 periods across [startIso, startIso + totalDays - 1].
 * Trims any partially elapsed period to remaining days left inside the window (exact V1.2 Heatmap logic).
 */
export function resolvePeriodsForWindow(
  region: RegionKey,
  startIso: string,
  totalDays = 365
): ResolvedPeriod[] {
  const defs = getRegionPeriods(region);
  const winStartMs = isoToUtcMs(startIso);
  const winEndMs = winStartMs + (totalDays - 1) * 86_400_000;
  const startYear = Number(startIso.slice(0, 4));
  const years = [startYear - 1, startYear, startYear + 1, startYear + 2];

  const resolved: ResolvedPeriod[] = [];
  for (const y of years) {
    for (const def of defs) {
      const startDateFull = `${y}-${def.startMmDd}`;
      const wrapsYear = def.endMmDd < def.startMmDd;
      const endYear = wrapsYear ? y + 1 : y;
      // Handle leap-year Feb 28/29 gracefully if endMmDd === '02-28' and leap year
      let endDateFull = `${endYear}-${def.endMmDd}`;
      if (def.endMmDd === '02-28' && ((endYear % 4 === 0 && endYear % 100 !== 0) || endYear % 400 === 0)) {
        endDateFull = `${endYear}-02-29`;
      }
      const pStartMs = isoToUtcMs(startDateFull);
      const pEndMs = isoToUtcMs(endDateFull);
      if (pEndMs < winStartMs || pStartMs > winEndMs) continue;

      const clippedStartMs = Math.max(pStartMs, winStartMs);
      const clippedEndMs = Math.min(pEndMs, winEndMs);
      const startIdx = Math.round((clippedStartMs - winStartMs) / 86_400_000);
      const remainingNights = Math.round((clippedEndMs - clippedStartMs) / 86_400_000) + 1;
      const sIso = utcMsToIso(clippedStartMs);
      const eIso = utcMsToIso(clippedEndMs);

      resolved.push({
        num: def.num,
        name: def.name,
        tier: def.tier,
        rawCategory: def.rawCategory,
        startIdx,
        remainingNights,
        startDate: sIso,
        endDate: eIso,
        mmddStart: sIso.slice(5).replace('-', '/'),
        mmddEnd: eIso.slice(5).replace('-', '/'),
      });
    }
  }

  resolved.sort((a, b) => a.startIdx - b.startIdx);
  return resolved;
}

/** Deterministic Airbnb cleaning fee = cleaning_cost / (1 - 0.155) */
export function calcAirbnbCleaningFee(cleanCost: number | null | undefined): number {
  if (!cleanCost || cleanCost <= 0) return 0;
  return Math.round(cleanCost / (1 - 0.155));
}

export function parseCompetitorMeta(rawName: string): {
  shortName: string;
  bedrooms: string | null;
  maxGuests: number | null;
} {
  const bracketIdx = rawName.indexOf('[');
  const shortName = (bracketIdx > 0 ? rawName.slice(0, bracketIdx) : rawName).trim();
  const brMatch = rawName.match(/(\d+(?:[-–]\d+)?\s*(?:BR|LDK|L|R|units?))/i);
  const gMatch = rawName.match(/(\d+)\s*(?:g(?:uests?)?)\b/i);
  return {
    shortName: shortName || rawName,
    bedrooms: brMatch ? brMatch[1].replace(/\s+/g, '') : null,
    maxGuests: gMatch ? Number(gMatch[1]) : null,
  };
}
