'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  Info,
  Loader2,
  Mail,
  Minus,
  Plus,
  Upload,
} from 'lucide-react';
import hsLogo from '@/assets/hs-logo.jpg';
import {
  CHECKIN_LOCALES,
  CHECKIN_STRINGS,
  detectInitialLocale,
  parseRequestedLocale,
  type CheckinLocale,
} from '@/lib/checkin-i18n';
import {
  clientRequiresPassport,
  createEmptyGuestDraft,
  defaultResidencyForLocale,
  isRestrictedInAppWebView,
  validateGuestDraft,
  type GuestFormDraft,
  type GuestValidationErrors,
} from '@/lib/checkin-client-validation';
import { preparePassportFile } from '@/lib/checkin-image';

interface SessionResponse {
  propertyName: string;
  propertyNameJa: string;
  region: string;
  checkinDate: string;
  checkoutDate: string;
  nights: number;
  expectedGuests: number;
  emergencyPhone: string;
  status: 'pending' | 'submitted' | 'verified' | 'reopened';
  submittedAt: string | null;
  canResubmit: boolean;
  guestSummary: Array<{
    guestIndex: number;
    initials: string;
    residency: 'jp_resident' | 'non_resident';
  }>;
}

type Screen = 'loading' | 'fallback' | 'expired' | 'status' | 'form' | 'review' | 'complete';

const SUPPORT_EMAIL = 'info@hokkaidoseasons.com';

const COMMON_NATIONALITIES = [
  'Japan',
  'Australia',
  'Singapore',
  'Taiwan',
  'Hong Kong',
  'South Korea',
  'China',
  'United States',
  'United Kingdom',
  'Canada',
  'Thailand',
  'Malaysia',
  'Indonesia',
  'New Zealand',
  'France',
  'Germany',
];

function getDraftStorageKey(session: SessionResponse): string {
  return `hs_checkin_draft_v1:${session.propertyName}:${session.checkinDate}`;
}

export function GuestCheckinApp({
  initialToken,
  initialLang,
}: {
  initialToken?: string;
  initialLang?: string;
}) {
  const [locale, setLocale] = useState<CheckinLocale>(() => parseRequestedLocale(initialLang) || 'en');
  const localeRef = useRef<CheckinLocale>(locale);
  localeRef.current = locale;
  const touchedResidencyRef = useRef<Set<string>>(new Set());

  const [isWebView, setIsWebView] = useState(false);
  const [screen, setScreen] = useState<Screen>('loading');
  const [session, setSession] = useState<SessionResponse | null>(null);

  // General reservation lookup form
  const [reservationNoInput, setReservationNoInput] = useState('');
  const [checkinDateInput, setCheckinDateInput] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  // Guest form state
  const [guests, setGuests] = useState<GuestFormDraft[]>([]);
  const [collapsedGuests, setCollapsedGuests] = useState<Record<string, boolean>>({});
  const [errorsByGuest, setErrorsByGuest] = useState<Record<string, GuestValidationErrors>>({});
  const [uploadingGuestId, setUploadingGuestId] = useState<string | null>(null);
  const [uploadErrorByGuest, setUploadErrorByGuest] = useState<Record<string, string>>({});

  // Review & submit state
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [submitBusy, setSubmitBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const idempotencyKeyRef = useRef<string>('');

  const t = CHECKIN_STRINGS[locale];

  const applyLocale = useCallback((nextLocale: CheckinLocale) => {
    localeRef.current = nextLocale;
    setLocale(nextLocale);
    const defaultRes = defaultResidencyForLocale(nextLocale);
    setGuests((prev) =>
      prev.map((g) => (touchedResidencyRef.current.has(g.id) ? g : { ...g, residency: defaultRes }))
    );
  }, []);

  // Respect explicit ?lang= first; otherwise detect browser locale on mount
  useEffect(() => {
    const requested = parseRequestedLocale(initialLang);
    if (requested) {
      applyLocale(requested);
    } else {
      const urlParam = new URLSearchParams(window.location.search).get('lang');
      applyLocale(parseRequestedLocale(urlParam) || detectInitialLocale(navigator.language));
    }
    setIsWebView(isRestrictedInAppWebView(navigator.userAgent));
  }, [initialLang, applyLocale]);

  const hydrateGuestsForSession = useCallback((sess: SessionResponse) => {
    const storageKey = getDraftStorageKey(sess);
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as { guests?: GuestFormDraft[] };
        if (Array.isArray(parsed.guests) && parsed.guests.length > 0) {
          setGuests(
            parsed.guests.map((g, idx) => ({
              ...createEmptyGuestDraft(idx, localeRef.current),
              ...g,
              passportPreviewUrl: null,
            }))
          );
          return;
        }
      }
    } catch {
      // Ignore storage errors
    }
    const count = Math.max(1, Math.min(20, sess.expectedGuests || 1));
    setGuests(Array.from({ length: count }, (_, idx) => createEmptyGuestDraft(idx, localeRef.current)));
  }, []);

  const loadSession = useCallback(async (): Promise<'ok' | 'unauth' | 'expired'> => {
    const res = await fetch('/api/public/checkin/session', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (res.status === 410) {
      setScreen('expired');
      return 'expired';
    }
    if (!res.ok) {
      return 'unauth';
    }
    const data = (await res.json()) as SessionResponse;
    setSession(data);
    hydrateGuestsForSession(data);
    if (data.status === 'submitted' || data.status === 'verified') {
      setScreen('status');
    } else {
      setScreen('form');
    }
    return 'ok';
  }, [hydrateGuestsForSession]);

  // Initial load: exchange token if present (and immediately strip from URL), else try existing session cookie
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (initialToken) {
          try {
            const requested = parseRequestedLocale(initialLang);
            const cleanUrl = requested ? `/c?lang=${encodeURIComponent(requested)}` : '/c';
            window.history.replaceState(null, '', cleanUrl);
          } catch {
            // Ignore history restrictions
          }
          const exRes = await fetch('/api/public/checkin/exchange', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: initialToken }),
          });
          if (cancelled) return;
          if (exRes.status === 410) {
            setScreen('expired');
            return;
          }
          if (!exRes.ok) {
            setScreen('fallback');
            return;
          }
          const status = await loadSession();
          if (!cancelled && status === 'unauth') {
            setScreen('fallback');
          }
          return;
        }

        const status = await loadSession();
        if (!cancelled && status === 'unauth') {
          setScreen('fallback');
        }
      } catch {
        if (!cancelled) setScreen('fallback');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialToken, initialLang, loadSession]);

  // Persist text draft to sessionStorage so Android WebView camera reloads don't wipe form
  useEffect(() => {
    if (!session || screen !== 'form' || guests.length === 0) return;
    try {
      const serializable = guests.map((g) => ({
        ...g,
        passportPreviewUrl: null,
      }));
      sessionStorage.setItem(getDraftStorageKey(session), JSON.stringify({ guests: serializable }));
    } catch {
      // Ignore quota/private-mode errors
    }
  }, [guests, screen, session]);

  const handleFallbackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError(null);
    setLookupBusy(true);
    try {
      const res = await fetch('/api/public/checkin/exchange', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reservationNo: reservationNoInput.trim(),
          checkinDate: checkinDateInput.trim(),
        }),
      });
      if (res.status === 410) {
        setScreen('expired');
        return;
      }
      if (!res.ok) {
        const errData = (await res.json().catch(() => null)) as { error?: string } | null;
        setLookupError(errData?.error || t.lookupError);
        return;
      }
      const status = await loadSession();
      if (status === 'unauth') {
        setLookupError(t.lookupError);
      }
    } catch {
      setLookupError(t.lookupError);
    } finally {
      setLookupBusy(false);
    }
  };

  const updateGuest = (guestId: string, patch: Partial<GuestFormDraft>) => {
    if (patch.residency !== undefined) {
      touchedResidencyRef.current.add(guestId);
    }
    setGuests((prev) => prev.map((g) => (g.id === guestId ? { ...g, ...patch } : g)));
    setErrorsByGuest((prev) => {
      if (!prev[guestId]) return prev;
      const next = { ...prev };
      delete next[guestId];
      return next;
    });
  };

  const toggleGuestCollapsed = (guestId: string) => {
    setCollapsedGuests((prev) => ({ ...prev, [guestId]: !prev[guestId] }));
  };

  const setGuestCount = (nextCount: number) => {
    const clamped = Math.max(1, Math.min(20, nextCount));
    setGuests((prev) => {
      if (clamped === prev.length) return prev;
      if (clamped > prev.length) {
        const extra = Array.from({ length: clamped - prev.length }, (_, i) =>
          createEmptyGuestDraft(prev.length + i, localeRef.current)
        );
        return [...prev, ...extra];
      }
      return prev.slice(0, clamped);
    });
  };

  const handlePassportFileChange = async (guestId: string, file: File | null) => {
    if (!file) return;
    setUploadErrorByGuest((prev) => {
      const next = { ...prev };
      delete next[guestId];
      return next;
    });
    setUploadingGuestId(guestId);

    try {
      const prepared = await preparePassportFile(file, t);

      const urlRes = await fetch('/api/public/checkin/upload-url', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contentType: prepared.contentType,
          sizeBytes: prepared.sizeBytes,
        }),
      });
      if (!urlRes.ok) {
        const errData = (await urlRes.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errData?.error || t.errUploadFailed);
      }
      const { uploadId, putUrl } = (await urlRes.json()) as {
        uploadId: string;
        putUrl: string;
      };

      const putRes = await fetch(putUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': prepared.contentType,
        },
        body: prepared.blob,
      });
      if (!putRes.ok) {
        throw new Error(t.errUploadFailed);
      }

      updateGuest(guestId, {
        passportUploadId: uploadId,
        passportFileName: prepared.fileName,
        passportPreviewUrl: prepared.previewUrl,
        passportMime: prepared.contentType,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : t.errUploadFailed;
      setUploadErrorByGuest((prev) => ({ ...prev, [guestId]: msg }));
    } finally {
      setUploadingGuestId(null);
    }
  };

  const handleProceedToReview = () => {
    const allErrors: Record<string, GuestValidationErrors> = {};
    const expandIds: Record<string, boolean> = {};
    let hasError = false;
    for (const g of guests) {
      const errs = validateGuestDraft(g, t);
      if (Object.keys(errs).length > 0) {
        allErrors[g.id] = errs;
        expandIds[g.id] = false;
        hasError = true;
      }
    }
    setErrorsByGuest(allErrors);
    if (hasError) {
      // Auto-expand any guest card that has validation errors
      setCollapsedGuests((prev) => ({ ...prev, ...expandIds }));
      return;
    }

    idempotencyKeyRef.current =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `ck-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setSubmitError(null);
    setConsentError(null);
    setScreen('review');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleFinalSubmit = async () => {
    if (!consentAccepted) {
      setConsentError(t.consentRequiredError);
      return;
    }
    setConsentError(null);
    setSubmitError(null);
    setSubmitBusy(true);

    try {
      const res = await fetch('/api/public/checkin/submit', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          locale,
          consentAccepted: true,
          consentVersion: 'v1',
          idempotencyKey: idempotencyKeyRef.current || undefined,
          guests: guests.map((g) => {
            const needsPass = clientRequiresPassport(g.residency, g.nationality);
            return {
              residency: g.residency,
              nationality: g.nationality.trim(),
              fullName: g.fullName.trim(),
              address: g.address.trim(),
              contact: g.contact.trim(),
              passportNo: null,
              passportUploadId: needsPass ? g.passportUploadId : null,
            };
          }),
        }),
      });

      if (!res.ok) {
        const errData = (await res.json().catch(() => null)) as { error?: string } | null;
        setSubmitError(errData?.error || t.errSubmitFailed);
        return;
      }

      if (session) {
        try {
          sessionStorage.removeItem(getDraftStorageKey(session));
        } catch {
          // Ignore
        }
      }
      setScreen('complete');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      setSubmitError(t.errSubmitFailed);
    } finally {
      setSubmitBusy(false);
    }
  };

  const displayPropertyName = useMemo(() => {
    if (!session) return '';
    return locale === 'ja' && session.propertyNameJa ? session.propertyNameJa : session.propertyName;
  }, [locale, session]);

  const nightsLabel = (n: number) => `${n} ${n === 1 ? t.nightSingular : t.nightsSuffix}`;

  return (
    <div className="min-h-dvh bg-[#F7F5F0] text-[#14191F]">
      {/* Sticky Top Header: Row 1 (Logo + Title), Row 2 (Full-width 5-Language Bar) */}
      <header className="sticky top-0 z-20 border-b border-[#E2DCD1] bg-[#F7F5F0]/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-lg flex-col gap-2.5 px-4 py-3">
          {/* Row 1: Logo + Brand Title */}
          <div className="flex items-center gap-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={hsLogo.src}
              alt="Hokkaido Seasons"
              className="h-9 w-9 shrink-0 rounded-lg border border-[#E2DCD1] bg-white object-contain p-0.5"
            />
            <h1 className="text-lg font-semibold leading-tight tracking-tight text-[#14191F]">
              {t.pageTitle}
            </h1>
          </div>

          {/* Row 2: Full-Width 5-Language Bar Matching Row 1 */}
          <div className="grid w-full grid-cols-5 gap-1 rounded-xl border border-[#E2DCD1] bg-white p-1">
            {CHECKIN_LOCALES.map((loc) => (
              <button
                key={loc.code}
                type="button"
                onClick={() => applyLocale(loc.code)}
                className={`rounded-lg py-1.5 text-center text-xs font-medium transition-colors ${
                  locale === loc.code
                    ? 'bg-[#1B365D] text-white'
                    : 'text-[#4E5968] hover:bg-[#EFEAE0]'
                }`}
              >
                {loc.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-lg px-4 py-5 pb-12">
        {/* In-App WebView Warning Banner */}
        {isWebView && (
          <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <span>{t.webviewTip}</span>
          </div>
        )}

        {/* Loading */}
        {screen === 'loading' && (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-[#E2DCD1] bg-white px-6 py-14 text-center">
            <Loader2 className="h-7 w-7 animate-spin text-[#1B365D]" />
            <p className="mt-3 text-sm text-[#4E5968]">{t.loadingSession}</p>
          </div>
        )}

        {/* General Entry Page: Enter Reservation Detail */}
        {screen === 'fallback' && (
          <form
            onSubmit={handleFallbackSubmit}
            className="rounded-2xl border border-[#E2DCD1] bg-white p-5 shadow-xs"
          >
            <h2 className="text-lg font-semibold text-[#14191F]">{t.fallbackTitle}</h2>
            <p className="mt-1 text-sm text-[#4E5968]">{t.fallbackSubtitle}</p>

            <div className="mt-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wide text-[#4E5968]">
                  {t.reservationNoLabel}
                </label>
                <input
                  type="text"
                  value={reservationNoInput}
                  onChange={(e) => setReservationNoInput(e.target.value)}
                  placeholder={t.reservationNoPlaceholder}
                  autoCapitalize="characters"
                  autoComplete="off"
                  required
                  className="mt-1.5 w-full rounded-xl border border-[#E2DCD1] bg-[#FAF9F6] px-3.5 py-3 font-mono text-base tracking-wide text-[#14191F] focus:border-[#1B365D] focus:bg-white focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wide text-[#4E5968]">
                  {t.checkinDateLabel}
                </label>
                <input
                  type="date"
                  value={checkinDateInput}
                  onChange={(e) => setCheckinDateInput(e.target.value)}
                  required
                  className="mt-1.5 w-full rounded-xl border border-[#E2DCD1] bg-[#FAF9F6] px-3.5 py-3 text-base text-[#14191F] focus:border-[#1B365D] focus:bg-white focus:outline-hidden"
                />
              </div>

              {lookupError && (
                <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{lookupError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={lookupBusy}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#1B365D] px-4 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-[#11243F] disabled:opacity-60"
              >
                {lookupBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                {t.continueBtn}
              </button>
            </div>

            <p className="mt-4 text-xs text-[#4E5968]">{t.noPaymentNote}</p>
          </form>
        )}

        {/* Expired / Invalid */}
        {screen === 'expired' && (
          <div className="rounded-2xl border border-[#E2DCD1] bg-white p-6 text-center">
            <AlertCircle className="mx-auto h-9 w-9 text-[#A97142]" />
            <h2 className="mt-3 text-lg font-semibold text-[#14191F]">{t.expiredTitle}</h2>
            <p className="mt-1.5 text-sm text-[#4E5968]">{t.expiredSubtitle}</p>
          </div>
        )}

        {/* Already Submitted / Verified Status */}
        {screen === 'status' && session && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[#E2DCD1] bg-white p-5">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-5 w-5 text-emerald-700" />
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                  {session.status === 'verified' ? t.verifiedBadge : t.alreadySubmittedBadge}
                </span>
              </div>

              <h2 className="mt-3 text-lg font-semibold text-[#14191F]">{displayPropertyName}</h2>
              <p className="mt-1 text-sm text-[#4E5968]">
                {session.checkinDate} → {session.checkoutDate} ({nightsLabel(session.nights)})
              </p>

              {session.guestSummary.length > 0 && (
                <div className="mt-4 rounded-xl bg-[#F7F5F0] p-3.5">
                  <p className="text-xs font-semibold uppercase tracking-wide text-[#4E5968]">
                    {t.submittedGuestsLabel}
                  </p>
                  <ul className="mt-2 space-y-1.5">
                    {session.guestSummary.map((g) => (
                      <li key={g.guestIndex} className="flex items-center justify-between text-sm">
                        <span className="font-medium text-[#14191F]">
                          {t.guestCardTitle} {g.guestIndex}: {g.initials}
                        </span>
                        <span className="text-xs text-[#4E5968]">
                          {g.residency === 'jp_resident' ? t.residencyJp : t.residencyOverseas}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {session.canResubmit ? (
                <button
                  type="button"
                  onClick={() => setScreen('form')}
                  className="mt-5 w-full rounded-xl bg-[#1B365D] px-4 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-[#11243F]"
                >
                  {t.resubmitBtn}
                </button>
              ) : (
                <p className="mt-4 rounded-xl bg-[#EFEAE0] px-3.5 py-2.5 text-xs text-[#4E5968]">
                  {t.verifiedLockNote}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Guest Registration Form */}
        {screen === 'form' && session && (
          <div className="space-y-4">
            {/* Stay Summary Card */}
            <section className="rounded-2xl border border-[#E2DCD1] bg-white p-4">
              <h2 className="text-lg font-semibold text-[#14191F]">{displayPropertyName}</h2>
              <p className="mt-0.5 text-sm text-[#4E5968]">
                {t.stayLabel}: <span className="font-medium text-[#14191F]">{session.checkinDate}</span> →{' '}
                <span className="font-medium text-[#14191F]">{session.checkoutDate}</span> (
                {nightsLabel(session.nights)})
              </p>

              {/* Guest Count Stepper */}
              <div className="mt-3.5 flex items-center justify-between border-t border-[#EFEAE0] pt-3">
                <span className="text-xs font-medium text-[#4E5968]">{t.guestsLabel}</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setGuestCount(guests.length - 1)}
                    disabled={guests.length <= 1}
                    aria-label="Decrease guests"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#E2DCD1] bg-[#FAF9F6] text-[#14191F] disabled:opacity-40"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <span className="w-7 text-center text-base font-semibold">{guests.length}</span>
                  <button
                    type="button"
                    onClick={() => setGuestCount(guests.length + 1)}
                    disabled={guests.length >= 20}
                    aria-label="Increase guests"
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#E2DCD1] bg-[#FAF9F6] text-[#14191F] disabled:opacity-40"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <p className="mt-2.5 text-[11px] text-[#4E5968]">{t.legalBasisShort}</p>
            </section>

            {/* Nationality Datalist */}
            <datalist id="hs-nationalities">
              {COMMON_NATIONALITIES.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>

            {/* Per-Guest Collapsible Cards */}
            {guests.map((guest, idx) => {
              const errs = errorsByGuest[guest.id] || {};
              const needsPassport = clientRequiresPassport(guest.residency, guest.nationality);
              const isUploading = uploadingGuestId === guest.id;
              const uploadErr = uploadErrorByGuest[guest.id];
              const isCollapsed = Boolean(collapsedGuests[guest.id]);

              return (
                <section
                  key={guest.id}
                  className="rounded-2xl border border-[#E2DCD1] bg-white p-4 shadow-xs"
                >
                  {/* Card Header with Expand / Shrink Chevron */}
                  <button
                    type="button"
                    onClick={() => toggleGuestCollapsed(guest.id)}
                    aria-expanded={!isCollapsed}
                    className={`flex w-full items-center justify-between gap-2 text-left ${
                      isCollapsed ? '' : 'border-b border-[#EFEAE0] pb-2.5'
                    }`}
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-[#1B365D] shrink-0">
                        {t.guestCardTitle} {idx + 1}
                      </h3>
                      {isCollapsed && guest.fullName.trim() && (
                        <span className="truncate text-xs text-[#4E5968]">
                          · {guest.fullName.trim()}
                        </span>
                      )}
                    </div>
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg text-[#4E5968] hover:bg-[#EFEAE0] shrink-0">
                      {isCollapsed ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronUp className="h-4 w-4" />
                      )}
                    </span>
                  </button>

                  {!isCollapsed && (
                    <div className="mt-3.5 space-y-3.5">
                      {/* Residency Toggle (no "Residency Status" heading) */}
                      <div>
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            onClick={() => updateGuest(guest.id, { residency: 'jp_resident' })}
                            className={`rounded-xl border px-3 py-2.5 text-center text-xs font-semibold transition-colors ${
                              guest.residency === 'jp_resident'
                                ? 'border-[#1B365D] bg-[#1B365D] text-white'
                                : 'border-[#E2DCD1] bg-[#FAF9F6] text-[#14191F]'
                            }`}
                          >
                            {t.residencyJp}
                          </button>
                          <button
                            type="button"
                            onClick={() => updateGuest(guest.id, { residency: 'non_resident' })}
                            className={`rounded-xl border px-3 py-2.5 text-center text-xs font-semibold transition-colors ${
                              guest.residency === 'non_resident'
                                ? 'border-[#A97142] bg-[#A97142] text-white'
                                : 'border-[#E2DCD1] bg-[#FAF9F6] text-[#14191F]'
                            }`}
                          >
                            {t.residencyOverseas}
                          </button>
                        </div>
                        <p className="mt-1 text-[11px] text-[#4E5968]">
                          {guest.residency === 'jp_resident'
                            ? t.residencyJpHint
                            : t.residencyOverseasHint}
                        </p>
                      </div>

                      {/* 1. Full Name */}
                      <div>
                        <label className="block text-xs font-semibold text-[#4E5968]">
                          {t.fullNameLabel}
                        </label>
                        <input
                          type="text"
                          value={guest.fullName}
                          onChange={(e) => updateGuest(guest.id, { fullName: e.target.value })}
                          placeholder={t.fullNamePlaceholder}
                          className="mt-1 w-full rounded-xl border border-[#E2DCD1] bg-[#FAF9F6] px-3 py-2.5 text-sm text-[#14191F] focus:border-[#1B365D] focus:bg-white focus:outline-hidden"
                        />
                        {errs.fullName && (
                          <p className="mt-1 text-xs text-red-700">{errs.fullName}</p>
                        )}
                      </div>

                      {/* 2. Residential Address */}
                      <div>
                        <label className="block text-xs font-semibold text-[#4E5968]">
                          {t.addressLabel}
                        </label>
                        <input
                          type="text"
                          value={guest.address}
                          onChange={(e) => updateGuest(guest.id, { address: e.target.value })}
                          placeholder={t.addressPlaceholder}
                          className="mt-1 w-full rounded-xl border border-[#E2DCD1] bg-[#FAF9F6] px-3 py-2.5 text-sm text-[#14191F] focus:border-[#1B365D] focus:bg-white focus:outline-hidden"
                        />
                        {errs.address && (
                          <p className="mt-1 text-xs text-red-700">{errs.address}</p>
                        )}
                      </div>

                      {/* 3. Same Row Half / Half: Phone or Email | Nationality */}
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-xs font-semibold text-[#4E5968]">
                            {t.contactLabel}
                          </label>
                          <input
                            type="text"
                            value={guest.contact}
                            onChange={(e) => updateGuest(guest.id, { contact: e.target.value })}
                            placeholder={t.contactPlaceholder}
                            className="mt-1 w-full rounded-xl border border-[#E2DCD1] bg-[#FAF9F6] px-3 py-2.5 text-sm text-[#14191F] focus:border-[#1B365D] focus:bg-white focus:outline-hidden"
                          />
                          {errs.contact && (
                            <p className="mt-1 text-xs text-red-700">{errs.contact}</p>
                          )}
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-[#4E5968]">
                            {t.nationalityLabel}
                          </label>
                          <input
                            type="text"
                            list="hs-nationalities"
                            value={guest.nationality}
                            onChange={(e) => updateGuest(guest.id, { nationality: e.target.value })}
                            placeholder={t.nationalityPlaceholder}
                            className="mt-1 w-full rounded-xl border border-[#E2DCD1] bg-[#FAF9F6] px-3 py-2.5 text-sm text-[#14191F] focus:border-[#1B365D] focus:bg-white focus:outline-hidden"
                          />
                          {errs.nationality && (
                            <p className="mt-1 text-xs text-red-700">{errs.nationality}</p>
                          )}
                        </div>
                      </div>

                      {/* 4. Passport Photo Page (only for overseas non-Japanese visitors; no Passport Number) */}
                      {needsPassport ? (
                        <div className="rounded-xl border border-[#E2DCD1] bg-[#FAF9F6] p-3.5">
                          <label className="block text-xs font-semibold text-[#4E5968]">
                            {t.passportPhotoLabel}
                          </label>
                          <p className="mt-0.5 text-[11px] text-[#4E5968]">
                            {t.passportFramingHint}
                          </p>

                          <label className="mt-2 flex cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[#A97142]/60 bg-white px-4 py-3 text-sm font-semibold text-[#8E5D34] transition-colors hover:bg-[#F7F5F0]">
                            {isUploading ? (
                              <>
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>{t.passportUploading}</span>
                              </>
                            ) : (
                              <>
                                <Upload className="h-4 w-4" />
                                <span>
                                  {guest.passportUploadId
                                    ? t.passportReplaceBtn
                                    : t.passportUploadBtn}
                                </span>
                              </>
                            )}
                            <input
                              type="file"
                              accept="image/*,application/pdf"
                              disabled={isUploading}
                              onChange={(e) => {
                                const file = e.target.files?.[0] ?? null;
                                e.target.value = '';
                                void handlePassportFileChange(guest.id, file);
                              }}
                              className="sr-only"
                            />
                          </label>

                          {guest.passportUploadId && (
                            <div className="mt-2.5 flex items-center gap-3 rounded-lg border border-emerald-200 bg-emerald-50/70 p-2">
                              {guest.passportPreviewUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={guest.passportPreviewUrl}
                                  alt="Passport preview"
                                  className="h-12 w-16 rounded-md border border-emerald-200 object-cover"
                                />
                              ) : (
                                <div className="flex h-12 w-16 items-center justify-center rounded-md border border-emerald-200 bg-white">
                                  <FileText className="h-5 w-5 text-emerald-700" />
                                </div>
                              )}
                              <div className="min-w-0 flex-1">
                                <p className="text-xs font-semibold text-emerald-900">
                                  {t.passportUploaded}
                                </p>
                                <p className="truncate text-[11px] text-emerald-800">
                                  {guest.passportFileName || 'passport'}
                                </p>
                              </div>
                            </div>
                          )}

                          {uploadErr && <p className="mt-1.5 text-xs text-red-700">{uploadErr}</p>}
                          {errs.passportUploadId && (
                            <p className="mt-1.5 text-xs text-red-700">{errs.passportUploadId}</p>
                          )}
                        </div>
                      ) : (
                        <p className="rounded-lg bg-[#F7F5F0] px-3 py-2 text-xs text-[#4E5968]">
                          {t.passportNotRequired}
                        </p>
                      )}
                    </div>
                  )}
                </section>
              );
            })}

            {/* Add Guest + Continue */}
            <div className="flex flex-col gap-3 pt-1">
              {guests.length < 20 && (
                <button
                  type="button"
                  onClick={() => setGuestCount(guests.length + 1)}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#E2DCD1] bg-white px-4 py-3 text-sm font-semibold text-[#1B365D] hover:bg-[#EFEAE0]"
                >
                  <Plus className="h-4 w-4" />
                  {t.addGuestBtn}
                </button>
              )}

              <button
                type="button"
                disabled={Boolean(uploadingGuestId)}
                onClick={handleProceedToReview}
                className="w-full rounded-xl bg-[#1B365D] px-4 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-[#11243F] disabled:opacity-60"
              >
                {t.reviewBtn}
              </button>
            </div>
          </div>
        )}

        {/* Review & Consent Screen */}
        {screen === 'review' && session && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[#E2DCD1] bg-white p-5">
              <h2 className="text-lg font-semibold text-[#14191F]">{t.reviewTitle}</h2>
              <p className="mt-1 text-sm text-[#4E5968]">{t.reviewSubtitle}</p>

              <div className="mt-4 space-y-3">
                {guests.map((g, idx) => {
                  const needsPass = clientRequiresPassport(g.residency, g.nationality);
                  return (
                    <div
                      key={g.id}
                      className="rounded-xl border border-[#EFEAE0] bg-[#FAF9F6] p-3.5 text-sm"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[#1B365D]">
                          {t.guestCardTitle} {idx + 1} · {g.fullName}
                        </span>
                        <span className="rounded-md border border-[#E2DCD1] bg-white px-2 py-0.5 text-[11px] font-medium text-[#4E5968]">
                          {g.residency === 'jp_resident' ? t.residencyJp : t.residencyOverseas}
                        </span>
                      </div>
                      <dl className="mt-2 space-y-1 text-xs text-[#4E5968]">
                        <div>
                          <span className="font-medium text-[#14191F]">{t.addressLabel}:</span>{' '}
                          {g.address}
                        </div>
                        <div>
                          <span className="font-medium text-[#14191F]">{t.contactLabel}:</span>{' '}
                          {g.contact}
                        </div>
                        <div>
                          <span className="font-medium text-[#14191F]">{t.nationalityLabel}:</span>{' '}
                          {g.nationality}
                        </div>
                        {needsPass && (
                          <div className="pt-1 text-emerald-700 font-semibold">
                            ✓ {t.passportPhotoLabel}: {t.passportUploaded}
                          </div>
                        )}
                      </dl>
                    </div>
                  );
                })}
              </div>

              {/* Statutory Consent */}
              <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#E2DCD1] bg-[#F7F5F0] p-3.5 text-xs text-[#14191F]">
                <input
                  type="checkbox"
                  checked={consentAccepted}
                  onChange={(e) => {
                    setConsentAccepted(e.target.checked);
                    if (e.target.checked) setConsentError(null);
                  }}
                  className="mt-0.5 h-4 w-4 rounded border-[#4E5968] accent-[#1B365D]"
                />
                <span className="leading-relaxed">{t.consentText}</span>
              </label>

              {consentError && <p className="mt-2 text-xs text-red-700">{consentError}</p>}
              {submitError && (
                <div className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{submitError}</span>
                </div>
              )}

              <div className="mt-5 grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={submitBusy}
                  onClick={() => setScreen('form')}
                  className="rounded-xl border border-[#E2DCD1] bg-white px-4 py-3.5 text-sm font-semibold text-[#14191F] hover:bg-[#EFEAE0]"
                >
                  {t.backToEditBtn}
                </button>
                <button
                  type="button"
                  disabled={submitBusy}
                  onClick={handleFinalSubmit}
                  className="flex items-center justify-center gap-2 rounded-xl bg-[#1B365D] px-4 py-3.5 text-sm font-semibold text-white transition-colors hover:bg-[#11243F] disabled:opacity-60"
                >
                  {submitBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                  {submitBusy ? t.submittingBtn : t.submitBtn}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Complete Screen */}
        {screen === 'complete' && (
          <div className="rounded-2xl border border-[#E2DCD1] bg-white p-6 text-center">
            <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-700" />
            <h2 className="mt-3 text-xl font-semibold text-[#14191F]">{t.completeTitle}</h2>
            <p className="mt-2 text-sm text-[#14191F]">{t.completeBody}</p>
            <p className="mt-2 text-xs text-[#4E5968]">{t.completeSubnote}</p>
          </div>
        )}

        {/* Footer Email Help Row (same on Home & Form) */}
        <footer className="mt-6 flex items-center justify-center gap-2 text-xs text-[#4E5968]">
          <Mail className="h-3.5 w-3.5 text-[#1B365D]" />
          <span>
            {t.emergencyLabel}{' '}
            <a
              href={`mailto:${SUPPORT_EMAIL}`}
              className="font-medium text-[#1B365D] underline"
            >
              {SUPPORT_EMAIL}
            </a>
          </span>
        </footer>
      </main>
    </div>
  );
}
