import type { CheckinStrings } from './checkin-i18n';

export type ClientResidency = 'jp_resident' | 'non_resident';

export interface GuestFormDraft {
  id: string;
  residency: ClientResidency;
  residencyTouched?: boolean;
  nationality: string;
  fullName: string;
  address: string;
  contact: string;
  passportNo: string;
  passportUploadId: string | null;
  passportFileName: string | null;
  passportPreviewUrl: string | null; // blob: or data: thumbnail (not persisted to sessionStorage)
  passportMime: string | null;
}

export interface GuestValidationErrors {
  nationality?: string;
  fullName?: string;
  address?: string;
  contact?: string;
  passportNo?: string;
  passportUploadId?: string;
}

export function isClientJapaneseNationality(nationality: string): boolean {
  const norm = String(nationality || '').trim().toLowerCase();
  return (
    norm === 'japan' ||
    norm === 'japanese' ||
    norm === 'jp' ||
    norm === 'jpn' ||
    norm === '日本' ||
    norm === '日本国'
  );
}

export function clientRequiresPassport(residency: ClientResidency, _nationality?: string): boolean {
  return residency === 'non_resident';
}

function isGibberishRepeated(value: string): boolean {
  const compact = value.replace(/\s+/g, '');
  return compact.length >= 3 && /^(.)\1+$/.test(compact);
}

function isDigitsOrPunctOnly(value: string): boolean {
  return /^[\d\s\-_.,/+()]+$/.test(value);
}

export function normalizeContactInput(raw: string): string {
  return String(raw || '')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\u3000]/g, ' ')
    .replace(/[ー―‐−]/g, '-')
    .trim();
}

export function isValidClientContact(contact: string): boolean {
  const trimmed = normalizeContactInput(contact);
  if (!trimmed || trimmed.length > 120) return false;
  if (trimmed.includes('@')) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
  }
  const digits = trimmed.replace(/[\s\-().+]/g, '');
  return /^\d{7,15}$/.test(digits);
}

export function normalizePassportNo(raw: string): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[\s\-]/g, '');
}

export function validateGuestDraft(guest: GuestFormDraft, t: CheckinStrings): GuestValidationErrors {
  const errors: GuestValidationErrors = {};

  const fullName = guest.fullName.trim();
  if (fullName.length < 1 || fullName.length > 120 || isDigitsOrPunctOnly(fullName) || isGibberishRepeated(fullName)) {
    errors.fullName = t.errFullName;
  }

  const address = guest.address.trim();
  if (address.length < 5 || address.length > 300 || isDigitsOrPunctOnly(address) || isGibberishRepeated(address)) {
    errors.address = t.errAddress;
  }

  if (!isValidClientContact(guest.contact)) {
    errors.contact = t.errContact;
  }

  if (clientRequiresPassport(guest.residency, guest.nationality)) {
    if (!guest.passportUploadId) {
      errors.passportUploadId = t.errPassportFile;
    }
  }

  return errors;
}

/**
 * Detects restricted OTA / social in-app WebViews (Airbnb, Booking.com, LINE, Instagram, FB, WeChat)
 * where camera switching can reload the tab or stall file inputs.
 */
export function isRestrictedInAppWebView(userAgent: string): boolean {
  const ua = String(userAgent || '');
  if (!ua) return false;
  if (/\b(Airbnb|Booking\.com|BookingApp|Line\/|Instagram|FBAN|FBAV|MicroMessenger)\b/i.test(ua)) {
    return true;
  }
  // Android generic WebView marker (; wv)
  if (/;\s*wv\)/i.test(ua)) {
    return true;
  }
  return false;
}

export function defaultResidencyForLocale(locale: string): ClientResidency {
  return locale === 'ja' ? 'jp_resident' : 'non_resident';
}

export function createEmptyGuestDraft(index: number, locale: string = 'en'): GuestFormDraft {
  return {
    id: `guest-${index}-${Math.random().toString(36).slice(2, 8)}`,
    residency: defaultResidencyForLocale(locale),
    residencyTouched: false,
    nationality: '',
    fullName: '',
    address: '',
    contact: '',
    passportNo: '',
    passportUploadId: null,
    passportFileName: null,
    passportPreviewUrl: null,
    passportMime: null,
  };
}

/**
 * Restores guests from sessionStorage while guaranteeing that any guest whose residency
 * was not explicitly clicked by the user follows the active language default
 * (ja -> jp_resident, all others -> non_resident).
 */
export function hydrateGuestDraftsFromStorage(
  savedGuests: GuestFormDraft[] | null | undefined,
  expectedCount: number,
  locale: string
): GuestFormDraft[] {
  const defaultRes = defaultResidencyForLocale(locale);
  if (Array.isArray(savedGuests) && savedGuests.length > 0) {
    return savedGuests.map((g, idx) => ({
      ...createEmptyGuestDraft(idx, locale),
      ...g,
      residency: g.residencyTouched ? g.residency : defaultRes,
      residencyTouched: Boolean(g.residencyTouched),
      nationality: '',
      passportPreviewUrl: null,
    }));
  }
  const count = Math.max(1, Math.min(20, expectedCount || 1));
  return Array.from({ length: count }, (_, idx) => createEmptyGuestDraft(idx, locale));
}
