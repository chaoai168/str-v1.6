export const FLOOR_LEVELS = ['B1', '1F', '2F', '3F', '4F', '5F', '6F', 'NA'] as const;
export type FloorLevel = (typeof FLOOR_LEVELS)[number];

export const UNIT_TYPES = ['House', 'Apartment', 'Suite', 'NA'] as const;
export type UnitType = (typeof UNIT_TYPES)[number];

export const ACCESS_TYPES = ['Ground', 'Stairs', 'Elevator', 'NA'] as const;
export type AccessType = (typeof ACCESS_TYPES)[number];

export const KITCHEN_TYPES = ['Full', 'Full (IH)', 'Full (Gas)', 'Kitchenette', 'None', 'NA'] as const;
export type KitchenType = (typeof KITCHEN_TYPES)[number];

export const LAUNDRY_TYPES = ['Washer + Dryer', 'Washer only', 'Coin nearby', 'None', 'NA'] as const;
export type LaundryType = (typeof LAUNDRY_TYPES)[number];

export const BATH_TYPES = ['Tub + Shower', 'Shower only', 'Bathtub', 'NA'] as const;
export type BathType = (typeof BATH_TYPES)[number];

export const YES_NO_NA = ['Yes', 'No', 'NA'] as const;
export type YesNoNa = (typeof YES_NO_NA)[number];

export const BABY_COT_OPTIONS = ['Yes', 'No', 'On request', 'NA'] as const;
export type BabyCotOption = (typeof BABY_COT_OPTIONS)[number];

export interface BedroomSpec {
  name: string;
  floor: FloorLevel;
  doubles: number;
  singles: number;
  sofaBeds: number;
  bunkBeds: number;
  note: string;
}

export interface ToiletSpec {
  label: string;
  floor: FloorLevel;
  washlet: YesNoNa;
}

export interface BathSpec {
  label: string;
  floor: FloorLevel;
  type: BathType;
  barrierFree: YesNoNa;
}

export interface PropertySpecs {
  unitType: UnitType;
  floors: number | null;
  unitFloor: FloorLevel;
  access: AccessType;
  areaSqm: number | null;
  maxGuests: number | null;
  permitNo: string;
  bedrooms: BedroomSpec[];
  toilets: ToiletSpec[];
  baths: BathSpec[];
  kitchen: KitchenType;
  laundry: LaundryType;
  ac: string;
  heating: string;
  tvCount: number | null;
  parkingSpaces: string;
  skiStorage: YesNoNa;
  barrierFree: YesNoNa;
  smoking: YesNoNa;
  pets: YesNoNa;
  babyCot: BabyCotOption;
  towels: string;
  condiments: YesNoNa;
}

export function emptyPropertySpecs(): PropertySpecs {
  return {
    unitType: 'NA',
    floors: null,
    unitFloor: 'NA',
    access: 'NA',
    areaSqm: null,
    maxGuests: null,
    permitNo: 'NA',
    bedrooms: [],
    toilets: [],
    baths: [],
    kitchen: 'NA',
    laundry: 'NA',
    ac: 'NA',
    heating: 'NA',
    tvCount: null,
    parkingSpaces: 'NA',
    skiStorage: 'NA',
    barrierFree: 'NA',
    smoking: 'No',
    pets: 'No',
    babyCot: 'NA',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  };
}

/**
 * Verified baseline structured specs per canonical property code.
 * STRICT REAL-DATA RULE: Only facts explicitly confirmed in existing unit KB records are populated;
 * any unconfirmed floor level, bed split, or count is left as 'NA' or null for owner verification.
 */
export const VERIFIED_DEFAULT_SPECS: Record<string, Partial<PropertySpecs>> = {
  TOKINOMA: {
    unitType: 'House',
    floors: 2,
    unitFloor: 'NA',
    access: 'Ground',
    areaSqm: 165,
    maxGuests: 16,
    permitNo: '上富生第53-35号指令',
    bedrooms: [
      { name: 'BR1', floor: '1F', doubles: 0, singles: 2, sofaBeds: 0, bunkBeds: 0, note: '' },
      { name: 'BR2', floor: '1F', doubles: 0, singles: 2, sofaBeds: 0, bunkBeds: 0, note: '' },
      { name: 'BR3', floor: '2F', doubles: 2, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
      { name: 'BR4', floor: '2F', doubles: 2, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
      { name: 'BR5', floor: '2F', doubles: 2, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
    ],
    toilets: [
      { label: 'Toilet 1', floor: '1F', washlet: 'Yes' },
      { label: 'Toilet 2', floor: '2F', washlet: 'Yes' },
      { label: 'Toilet 3', floor: '2F', washlet: 'Yes' },
    ],
    baths: [
      { label: 'Bath 1', floor: '1F', type: 'Tub + Shower', barrierFree: 'Yes' },
      { label: 'Shower 1', floor: '1F', type: 'Shower only', barrierFree: 'Yes' },
    ],
    kitchen: 'Full (IH)',
    laundry: 'Washer + Dryer',
    ac: 'Yes',
    heating: 'Yes',
    tvCount: 2,
    parkingSpaces: '3 summer / 2 winter',
    skiStorage: 'Yes',
    barrierFree: 'Yes',
    smoking: 'No',
    pets: 'No',
    babyCot: 'No',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  SHIRAKABA: {
    unitType: 'House',
    floors: 2,
    unitFloor: 'NA',
    access: 'Ground',
    areaSqm: 90,
    maxGuests: 12,
    permitNo: '樽衛指令第92号',
    bedrooms: [
      { name: 'BR1', floor: 'NA', doubles: 2, singles: 0, sofaBeds: 0, bunkBeds: 0, note: 'Verify floor' },
      { name: 'BR2', floor: 'NA', doubles: 3, singles: 0, sofaBeds: 0, bunkBeds: 0, note: 'Verify 2 vs 3 doubles' },
      { name: 'BR3', floor: 'NA', doubles: 0, singles: 2, sofaBeds: 0, bunkBeds: 0, note: 'Verify floor' },
    ],
    toilets: [
      { label: 'Toilet 1', floor: 'NA', washlet: 'Yes' },
      { label: 'Toilet 2', floor: 'NA', washlet: 'Yes' },
    ],
    baths: [
      { label: 'Bath 1', floor: 'NA', type: 'Tub + Shower', barrierFree: 'NA' },
      { label: 'Shower 1', floor: 'NA', type: 'Shower only', barrierFree: 'NA' },
    ],
    kitchen: 'Full',
    laundry: 'Washer only',
    ac: 'Yes',
    heating: 'Yes',
    tvCount: 1,
    parkingSpaces: '0 (paid nearby)',
    skiStorage: 'No',
    barrierFree: 'NA',
    smoking: 'No',
    pets: 'No',
    babyCot: 'On request',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  'PIER6-101': {
    unitType: 'Suite',
    floors: 2,
    unitFloor: '1F',
    access: 'Ground',
    areaSqm: 50,
    maxGuests: 8,
    permitNo: '衛指令第４０号',
    bedrooms: [
      { name: 'BR1', floor: '1F', doubles: 2, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
      { name: 'BR2', floor: '1F', doubles: 1, singles: 0, sofaBeds: 0, bunkBeds: 1, note: '' },
    ],
    toilets: [
      { label: 'Toilet 1', floor: '1F', washlet: 'Yes' },
      { label: 'Toilet 2', floor: '1F', washlet: 'No' },
    ],
    baths: [
      { label: 'Bath 1', floor: '1F', type: 'Tub + Shower', barrierFree: 'NA' },
      { label: 'Bath 2', floor: '1F', type: 'Tub + Shower', barrierFree: 'NA' },
    ],
    kitchen: 'Kitchenette',
    laundry: 'None',
    ac: 'Yes',
    heating: 'Yes',
    tvCount: 2,
    parkingSpaces: '2 (shared first-come)',
    skiStorage: 'No',
    barrierFree: 'NA',
    smoking: 'No',
    pets: 'No',
    babyCot: 'No',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  'PIER6-103': {
    unitType: 'Suite',
    floors: 2,
    unitFloor: '1F',
    access: 'Ground',
    areaSqm: 27,
    maxGuests: 2,
    permitNo: '衛指令第４０号',
    bedrooms: [{ name: 'BR1', floor: '1F', doubles: 0, singles: 2, sofaBeds: 0, bunkBeds: 0, note: '' }],
    toilets: [{ label: 'Toilet 1', floor: '1F', washlet: 'Yes' }],
    baths: [{ label: 'Bath 1', floor: '1F', type: 'Tub + Shower', barrierFree: 'NA' }],
    kitchen: 'Kitchenette',
    laundry: 'None',
    ac: 'Yes',
    heating: 'Yes',
    tvCount: 1,
    parkingSpaces: '2 (shared first-come)',
    skiStorage: 'No',
    barrierFree: 'NA',
    smoking: 'No',
    pets: 'No',
    babyCot: 'No',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  'PIER6-202': {
    unitType: 'Suite',
    floors: 2,
    unitFloor: '2F',
    access: 'Stairs',
    areaSqm: 56,
    maxGuests: 8,
    permitNo: '衛指令第４０号',
    bedrooms: [
      { name: 'BR1', floor: '2F', doubles: 2, singles: 0, sofaBeds: 0, bunkBeds: 1, note: '' },
      { name: 'BR2', floor: '2F', doubles: 1, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
    ],
    toilets: [
      { label: 'Toilet 1', floor: '2F', washlet: 'Yes' },
      { label: 'Toilet 2', floor: '2F', washlet: 'Yes' },
    ],
    baths: [
      { label: 'Bath 1', floor: '2F', type: 'Tub + Shower', barrierFree: 'No' },
      { label: 'Bath 2', floor: '2F', type: 'Tub + Shower', barrierFree: 'No' },
    ],
    kitchen: 'Kitchenette',
    laundry: 'None',
    ac: 'Yes',
    heating: 'Yes',
    tvCount: 1,
    parkingSpaces: '2 (shared first-come)',
    skiStorage: 'No',
    barrierFree: 'No',
    smoking: 'No',
    pets: 'No',
    babyCot: 'No',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  'PIER6-203': {
    unitType: 'Suite',
    floors: 2,
    unitFloor: '2F',
    access: 'Stairs',
    areaSqm: 38,
    maxGuests: 6,
    permitNo: '衛指令第４０号',
    bedrooms: [{ name: 'BR1', floor: '2F', doubles: 2, singles: 0, sofaBeds: 0, bunkBeds: 1, note: '' }],
    toilets: [{ label: 'Toilet 1', floor: '2F', washlet: 'Yes' }],
    baths: [{ label: 'Bath 1', floor: '2F', type: 'Shower only', barrierFree: 'No' }],
    kitchen: 'Kitchenette',
    laundry: 'None',
    ac: 'Yes',
    heating: 'Yes',
    tvCount: 1,
    parkingSpaces: '2 (shared first-come)',
    skiStorage: 'No',
    barrierFree: 'No',
    smoking: 'No',
    pets: 'No',
    babyCot: 'No',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  LARC201: {
    unitType: 'Apartment',
    floors: 1,
    unitFloor: '2F',
    access: 'Stairs',
    areaSqm: 25,
    maxGuests: 4,
    permitNo: 'Permit #84',
    bedrooms: [{ name: 'Sleeping Zone', floor: '2F', doubles: 1, singles: 1, sofaBeds: 1, bunkBeds: 0, note: 'Wide partition' }],
    toilets: [{ label: 'Toilet 1', floor: '2F', washlet: 'NA' }],
    baths: [{ label: 'Bath 1', floor: '2F', type: 'Tub + Shower', barrierFree: 'No' }],
    kitchen: 'Full (IH)',
    laundry: 'Washer only',
    ac: 'Yes',
    heating: 'Gas',
    tvCount: null,
    parkingSpaces: 'NA',
    skiStorage: 'NA',
    barrierFree: 'No',
    smoking: 'No',
    pets: 'No',
    babyCot: 'NA',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  LARC202: {
    unitType: 'Apartment',
    floors: 1,
    unitFloor: '2F',
    access: 'Stairs',
    areaSqm: 29.9,
    maxGuests: 6,
    permitNo: 'Permit #84',
    bedrooms: [{ name: 'Open Plan', floor: '2F', doubles: 2, singles: 0, sofaBeds: 1, bunkBeds: 0, note: 'Open studio' }],
    toilets: [{ label: 'Toilet 1', floor: '2F', washlet: 'NA' }],
    baths: [{ label: 'Bath 1', floor: '2F', type: 'Tub + Shower', barrierFree: 'No' }],
    kitchen: 'Full (IH)',
    laundry: 'Washer only',
    ac: 'Yes',
    heating: 'Gas',
    tvCount: null,
    parkingSpaces: 'NA',
    skiStorage: 'NA',
    barrierFree: 'No',
    smoking: 'No',
    pets: 'No',
    babyCot: 'NA',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  LARC203: {
    unitType: 'Apartment',
    floors: 1,
    unitFloor: '2F',
    access: 'Stairs',
    areaSqm: 29.9,
    maxGuests: 2,
    permitNo: 'Permit #84',
    bedrooms: [{ name: 'Sleeping Zone', floor: '2F', doubles: 1, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '14 narrow steps' }],
    toilets: [{ label: 'Toilet 1', floor: '2F', washlet: 'NA' }],
    baths: [{ label: 'Bath 1', floor: '2F', type: 'Tub + Shower', barrierFree: 'No' }],
    kitchen: 'Full (IH)',
    laundry: 'Washer only',
    ac: 'Yes',
    heating: 'Gas',
    tvCount: null,
    parkingSpaces: 'NA',
    skiStorage: 'NA',
    barrierFree: 'No',
    smoking: 'No',
    pets: 'No',
    babyCot: 'NA',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  LARC303: {
    unitType: 'Apartment',
    floors: 1,
    unitFloor: '3F',
    access: 'Stairs',
    areaSqm: 29.9,
    maxGuests: 4,
    permitNo: 'Permit #84',
    bedrooms: [{ name: 'Sleeping Zone', floor: '3F', doubles: 1, singles: 0, sofaBeds: 1, bunkBeds: 0, note: '28 narrow steps' }],
    toilets: [{ label: 'Toilet 1', floor: '3F', washlet: 'NA' }],
    baths: [{ label: 'Bath 1', floor: '3F', type: 'Tub + Shower', barrierFree: 'No' }],
    kitchen: 'Full (IH)',
    laundry: 'Washer only',
    ac: 'Yes',
    heating: 'Gas',
    tvCount: null,
    parkingSpaces: 'NA',
    skiStorage: 'NA',
    barrierFree: 'No',
    smoking: 'No',
    pets: 'No',
    babyCot: 'NA',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  LILAC: {
    unitType: 'House',
    floors: 2,
    unitFloor: 'NA',
    access: 'Stairs',
    areaSqm: 110,
    maxGuests: 12,
    permitNo: 'Permit #90',
    bedrooms: [
      { name: 'BR1', floor: '1F', doubles: 0, singles: 0, sofaBeds: 0, bunkBeds: 0, note: 'Total 5D+2S' },
      { name: 'BR2', floor: '2F', doubles: 0, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
      { name: 'BR3', floor: '2F', doubles: 0, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
      { name: 'BR4', floor: '2F', doubles: 0, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
    ],
    toilets: [
      { label: 'Toilet 1', floor: 'NA', washlet: 'NA' },
      { label: 'Toilet 2', floor: 'NA', washlet: 'NA' },
    ],
    baths: [{ label: 'Bath 1', floor: 'NA', type: 'Tub + Shower', barrierFree: 'NA' }],
    kitchen: 'Full (Gas)',
    laundry: 'Washer + Dryer',
    ac: 'All rooms',
    heating: 'NA',
    tvCount: null,
    parkingSpaces: 'NA',
    skiStorage: 'NA',
    barrierFree: 'NA',
    smoking: 'No',
    pets: 'No',
    babyCot: 'NA',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  LAVENDER: {
    unitType: 'House',
    floors: 2,
    unitFloor: 'NA',
    access: 'Stairs',
    areaSqm: 102,
    maxGuests: 10,
    permitNo: 'Permit #54',
    bedrooms: [
      { name: 'BR1', floor: '1F', doubles: 1, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
      { name: 'BR2', floor: '2F', doubles: 1, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
      { name: 'BR3', floor: '2F', doubles: 0, singles: 2, sofaBeds: 0, bunkBeds: 0, note: '' },
      { name: 'BR4', floor: '2F', doubles: 0, singles: 2, sofaBeds: 0, bunkBeds: 0, note: '' },
      { name: 'BR5', floor: '2F', doubles: 0, singles: 2, sofaBeds: 0, bunkBeds: 0, note: '' },
    ],
    toilets: [
      { label: 'Toilet 1', floor: 'NA', washlet: 'NA' },
      { label: 'Toilet 2', floor: 'NA', washlet: 'NA' },
    ],
    baths: [
      { label: 'Bath 1', floor: 'NA', type: 'Tub + Shower', barrierFree: 'NA' },
      { label: 'Shower 1', floor: 'NA', type: 'Shower only', barrierFree: 'NA' },
    ],
    kitchen: 'Full (IH)',
    laundry: 'Washer + Dryer',
    ac: 'Living + bedrooms',
    heating: 'NA',
    tvCount: null,
    parkingSpaces: 'NA',
    skiStorage: 'NA',
    barrierFree: 'No',
    smoking: 'No',
    pets: 'No',
    babyCot: 'No',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  ODORI501: {
    unitType: 'Apartment',
    floors: 1,
    unitFloor: '5F',
    access: 'Elevator',
    areaSqm: null,
    maxGuests: 8,
    permitNo: 'Permit #86',
    bedrooms: [
      { name: 'BR1', floor: '5F', doubles: 0, singles: 0, sofaBeds: 0, bunkBeds: 0, note: 'Total 2D+2S+1Sofa' },
      { name: 'BR2', floor: '5F', doubles: 0, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
    ],
    toilets: [{ label: 'Toilet 1', floor: '5F', washlet: 'NA' }],
    baths: [{ label: 'Bath 1', floor: '5F', type: 'Tub + Shower', barrierFree: 'NA' }],
    kitchen: 'Full (Gas)',
    laundry: 'Washer only',
    ac: 'Yes',
    heating: 'Gas',
    tvCount: null,
    parkingSpaces: 'NA',
    skiStorage: 'NA',
    barrierFree: 'NA',
    smoking: 'No',
    pets: 'No',
    babyCot: 'NA',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
  ODORI601: {
    unitType: 'Apartment',
    floors: 1,
    unitFloor: '6F',
    access: 'Elevator',
    areaSqm: null,
    maxGuests: 7,
    permitNo: 'Permit #86',
    bedrooms: [
      { name: 'BR1', floor: '6F', doubles: 0, singles: 0, sofaBeds: 0, bunkBeds: 0, note: 'Total 2D+2S+1Sofa' },
      { name: 'BR2', floor: '6F', doubles: 0, singles: 0, sofaBeds: 0, bunkBeds: 0, note: '' },
    ],
    toilets: [{ label: 'Toilet 1', floor: '6F', washlet: 'NA' }],
    baths: [{ label: 'Bath 1', floor: '6F', type: 'Tub + Shower', barrierFree: 'NA' }],
    kitchen: 'Full',
    laundry: 'Washer only',
    ac: '1 unit',
    heating: 'Gas',
    tvCount: null,
    parkingSpaces: 'NA',
    skiStorage: 'NA',
    barrierFree: 'NA',
    smoking: 'No',
    pets: 'No',
    babyCot: 'NA',
    towels: '1 bath + 1 face / guest',
    condiments: 'No',
  },
};

function clampInt(v: unknown, min: number, max: number): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function clampNullableNum(v: unknown, min: number, max: number): number | null {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, Math.round(n * 10) / 10));
}

function pickEnum<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  const s = String(v ?? '').trim();
  return (allowed as readonly string[]).includes(s) ? (s as T) : fallback;
}

function cleanShortStr(v: unknown, fallback = 'NA', maxLen = 60): string {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, maxLen) : fallback;
}

export function normalizePropertySpecs(raw: unknown, propertyCode?: string): PropertySpecs {
  const fallbackBase = emptyPropertySpecs();
  const codeDefaults = propertyCode ? VERIFIED_DEFAULT_SPECS[propertyCode.toUpperCase()] : undefined;
  const hasExplicitInput =
    raw !== null &&
    raw !== undefined &&
    typeof raw === 'object' &&
    Object.keys(raw as Record<string, unknown>).length > 0;

  const src = (hasExplicitInput ? raw : { ...fallbackBase, ...(codeDefaults || {}) }) as Record<string, unknown>;

  const bedroomsRaw = Array.isArray(src.bedrooms) ? src.bedrooms : [];
  const bedrooms: BedroomSpec[] = bedroomsRaw.slice(0, 20).map((b, i) => {
    const obj = (b && typeof b === 'object' ? b : {}) as Record<string, unknown>;
    return {
      name: cleanShortStr(obj.name, `BR${i + 1}`, 30),
      floor: pickEnum(obj.floor, FLOOR_LEVELS, 'NA'),
      doubles: clampInt(obj.doubles, 0, 12),
      singles: clampInt(obj.singles, 0, 12),
      sofaBeds: clampInt(obj.sofaBeds, 0, 8),
      bunkBeds: clampInt(obj.bunkBeds ?? obj.futons, 0, 12),
      note: cleanShortStr(obj.note, '', 50),
    };
  });

  const toiletsRaw = Array.isArray(src.toilets) ? src.toilets : [];
  const toilets: ToiletSpec[] = toiletsRaw.slice(0, 12).map((t, i) => {
    const obj = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
    return {
      label: cleanShortStr(obj.label, `Toilet ${i + 1}`, 24),
      floor: pickEnum(obj.floor, FLOOR_LEVELS, 'NA'),
      washlet: pickEnum(obj.washlet, YES_NO_NA, 'NA'),
    };
  });

  const bathsRaw = Array.isArray(src.baths) ? src.baths : [];
  const baths: BathSpec[] = bathsRaw.slice(0, 12).map((b, i) => {
    const obj = (b && typeof b === 'object' ? b : {}) as Record<string, unknown>;
    return {
      label: cleanShortStr(obj.label, `Bath ${i + 1}`, 24),
      floor: pickEnum(obj.floor, FLOOR_LEVELS, 'NA'),
      type: pickEnum(obj.type, BATH_TYPES, 'NA'),
      barrierFree: pickEnum(obj.barrierFree, YES_NO_NA, 'NA'),
    };
  });

  return {
    unitType: pickEnum(src.unitType, UNIT_TYPES, fallbackBase.unitType),
    floors: clampNullableNum(src.floors, 1, 20),
    unitFloor: pickEnum(src.unitFloor, FLOOR_LEVELS, fallbackBase.unitFloor),
    access: pickEnum(src.access, ACCESS_TYPES, fallbackBase.access),
    areaSqm: clampNullableNum(src.areaSqm, 5, 2000),
    maxGuests: clampNullableNum(src.maxGuests, 1, 40),
    permitNo: cleanShortStr(src.permitNo, 'NA', 40),
    bedrooms,
    toilets,
    baths,
    kitchen: pickEnum(src.kitchen, KITCHEN_TYPES, fallbackBase.kitchen),
    laundry: pickEnum(src.laundry, LAUNDRY_TYPES, fallbackBase.laundry),
    ac: cleanShortStr(src.ac, 'NA', 40),
    heating: cleanShortStr(src.heating, 'NA', 40),
    tvCount: clampNullableNum(src.tvCount, 0, 20),
    parkingSpaces: cleanShortStr(src.parkingSpaces, 'NA', 40),
    skiStorage: pickEnum(src.skiStorage, YES_NO_NA, 'NA'),
    barrierFree: pickEnum(src.barrierFree, YES_NO_NA, 'NA'),
    smoking: pickEnum(src.smoking, YES_NO_NA, 'No'),
    pets: pickEnum(src.pets, YES_NO_NA, 'No'),
    babyCot: pickEnum(src.babyCot, BABY_COT_OPTIONS, 'NA'),
    towels: cleanShortStr(src.towels, 'NA', 50),
    condiments: pickEnum(src.condiments, YES_NO_NA, 'No'),
  };
}

export function parsePropertySpecsJson(rawJson: string | null | undefined, propertyCode?: string): PropertySpecs {
  if (!rawJson || rawJson.trim() === '' || rawJson.trim() === '{}') {
    return normalizePropertySpecs(null, propertyCode);
  }
  try {
    return normalizePropertySpecs(JSON.parse(rawJson), propertyCode);
  } catch {
    return normalizePropertySpecs(null, propertyCode);
  }
}

export function formatBedroomBedsSummary(b: BedroomSpec): string {
  const parts: string[] = [];
  if (b.doubles > 0) parts.push(`${b.doubles}D`);
  if (b.singles > 0) parts.push(`${b.singles}S`);
  if (b.sofaBeds > 0) parts.push(`${b.sofaBeds} Sofa`);
  if (b.bunkBeds > 0) parts.push(`${b.bunkBeds} Bunk`);
  return parts.length ? parts.join(' + ') : 'NA';
}

export function countTotalBeds(specs: PropertySpecs): number {
  return specs.bedrooms.reduce((s, b) => s + b.doubles + b.singles + b.sofaBeds + b.bunkBeds, 0);
}

/** Concise deterministic spec block injected into AI reply drafts so AI never guesses room/floor counts. */
export function formatPropertySpecsForAi(specs: PropertySpecs): string {
  const lines: string[] = [];
  const head: string[] = [];
  if (specs.unitType !== 'NA') head.push(`Type: ${specs.unitType}`);
  if (specs.floors !== null) head.push(`Floors: ${specs.floors}`);
  if (specs.unitFloor !== 'NA') head.push(`Unit floor: ${specs.unitFloor}`);
  if (specs.access !== 'NA') head.push(`Access: ${specs.access}`);
  if (specs.areaSqm !== null) head.push(`Area: ${specs.areaSqm} m²`);
  if (specs.maxGuests !== null) head.push(`Max guests: ${specs.maxGuests}`);
  if (head.length) lines.push(head.join(' · '));

  if (specs.bedrooms.length) {
    const brs = specs.bedrooms
      .map((b) => `${b.name} (${b.floor}): ${formatBedroomBedsSummary(b)}${b.note ? ` [${b.note}]` : ''}`)
      .join('; ');
    lines.push(`Bedrooms (${specs.bedrooms.length}): ${brs}`);
  }
  if (specs.toilets.length) {
    lines.push(
      `Toilets (${specs.toilets.length}): ${specs.toilets
        .map((t) => `${t.label} (${t.floor}${t.washlet === 'Yes' ? ', washlet' : ''})`)
        .join('; ')}`
    );
  }
  if (specs.baths.length) {
    lines.push(
      `Baths (${specs.baths.length}): ${specs.baths
        .map((b) => `${b.label} (${b.floor}, ${b.type})`)
        .join('; ')}`
    );
  }
  const equip = [
    specs.kitchen !== 'NA' ? `Kitchen: ${specs.kitchen}` : null,
    specs.laundry !== 'NA' ? `Laundry: ${specs.laundry}` : null,
    specs.ac !== 'NA' ? `AC: ${specs.ac}` : null,
    specs.heating !== 'NA' ? `Heating: ${specs.heating}` : null,
    specs.tvCount !== null ? `TVs: ${specs.tvCount}` : null,
    specs.parkingSpaces !== 'NA' ? `Parking: ${specs.parkingSpaces}` : null,
    specs.skiStorage !== 'NA' ? `Ski storage: ${specs.skiStorage}` : null,
    `Smoking: ${specs.smoking}`,
    `Pets: ${specs.pets}`,
    specs.babyCot !== 'NA' ? `Baby cot: ${specs.babyCot}` : null,
  ].filter(Boolean);
  if (equip.length) lines.push(equip.join(' · '));
  return lines.join('\n');
}
