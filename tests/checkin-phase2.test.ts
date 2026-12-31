import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CHECKIN_LOCALES,
  CHECKIN_STRINGS,
  detectInitialLocale,
  type CheckinLocale,
} from '../src/lib/checkin-i18n';
import {
  clientRequiresPassport,
  createEmptyGuestDraft,
  defaultResidencyForLocale,
  hydrateGuestDraftsFromStorage,
  isRestrictedInAppWebView,
  isValidClientContact,
  normalizePassportNo,
  validateGuestDraft,
} from '../src/lib/checkin-client-validation';

describe('Guest Pre-Arrival Check-In Phase 2 (5-Language UI, Validation & WebView Guard)', () => {
  it('maintains 100% key parity and non-empty translations across all 5 locales', () => {
    const enKeys = Object.keys(CHECKIN_STRINGS.en).sort();
    assert.equal(CHECKIN_LOCALES.length, 5);

    for (const loc of CHECKIN_LOCALES) {
      const dict = CHECKIN_STRINGS[loc.code as CheckinLocale];
      assert.ok(dict, `Missing dictionary for ${loc.code}`);
      assert.deepEqual(Object.keys(dict).sort(), enKeys, `Key mismatch in ${loc.code}`);
      for (const k of enKeys) {
        const val = dict[k as keyof typeof dict];
        assert.equal(typeof val, 'string', `${loc.code}.${k} must be string`);
        assert.ok(val.trim().length > 0, `${loc.code}.${k} must not be empty`);
      }
    }

    assert.equal(detectInitialLocale('ja-JP'), 'ja');
    assert.equal(detectInitialLocale('zh-TW'), 'zh-TW');
    assert.equal(detectInitialLocale('zh-HK'), 'zh-TW');
    assert.equal(detectInitialLocale('zh-CN'), 'zh-CN');
    assert.equal(detectInitialLocale('ko-KR'), 'ko');
    assert.equal(detectInitialLocale('en-AU'), 'en');
    assert.equal(defaultResidencyForLocale('ja'), 'jp_resident');
    assert.equal(defaultResidencyForLocale('en'), 'non_resident');
    assert.equal(defaultResidencyForLocale('zh-TW'), 'non_resident');
    assert.equal(defaultResidencyForLocale('zh-CN'), 'non_resident');
    assert.equal(defaultResidencyForLocale('ko'), 'non_resident');
    assert.equal(createEmptyGuestDraft(0, 'ja').residency, 'jp_resident');
    assert.equal(createEmptyGuestDraft(0, 'en').residency, 'non_resident');

    // Stale untouched sessionStorage draft from English must still default to jp_resident when opened in Japanese
    const staleEnglishDraft = [
      { ...createEmptyGuestDraft(0, 'en'), residencyTouched: undefined },
      { ...createEmptyGuestDraft(1, 'en'), residency: 'non_resident' as const, residencyTouched: true },
    ];
    const hydratedJa = hydrateGuestDraftsFromStorage(staleEnglishDraft, 2, 'ja');
    assert.equal(hydratedJa[0].residency, 'jp_resident');
    assert.equal(hydratedJa[1].residency, 'non_resident');
  });

  it('validates mixed-residency guests, international names, phones, and conditional passport rules', () => {
    const t = CHECKIN_STRINGS.en;

    // 1. Foreign resident in Japan -> passport NOT required
    assert.equal(clientRequiresPassport('jp_resident', 'Australia'), false);
    const foreignJpResident = {
      ...createEmptyGuestDraft(0),
      residency: 'jp_resident' as const,
      nationality: 'Australia',
      fullName: "Liam O'Connor",
      address: '1-2-3 Chuo-ku, Sapporo',
      contact: '+81 90-1234-5678',
    };
    assert.deepEqual(validateGuestDraft(foreignJpResident, t), {});

    // 2. non_resident ALWAYS requires passport (nationality ignored so removed field cannot bypass upload)
    assert.equal(clientRequiresPassport('non_resident', 'Japan'), true);
    assert.equal(clientRequiresPassport('non_resident', '日本'), true);
    const hydratedCleared = hydrateGuestDraftsFromStorage(
      [{ ...createEmptyGuestDraft(0, 'en'), residency: 'non_resident', nationality: 'Japan', residencyTouched: true }],
      1,
      'en'
    );
    assert.equal(hydratedCleared[0].nationality, '');

    // 3. Overseas foreign visitor -> passport number + upload required
    assert.equal(clientRequiresPassport('non_resident', 'Singapore'), true);
    const overseasMissingPass = {
      ...createEmptyGuestDraft(2),
      residency: 'non_resident' as const,
      nationality: 'Singapore',
      fullName: 'Suharto',
      address: '12 Orchard Rd, Singapore',
      contact: '+65 9123 4567',
    };
    const errs = validateGuestDraft(overseasMissingPass, t);
    assert.equal(errs.passportNo, undefined);
    assert.ok(errs.passportUploadId);

    const overseasValid = {
      ...overseasMissingPass,
      passportUploadId: 'upload-uuid-1',
    };
    assert.equal(normalizePassportNo('e1234-567a'), 'E1234567A');
    assert.deepEqual(validateGuestDraft(overseasValid, t), {});

    // 4. Rejects gibberish and invalid contacts
    assert.equal(isValidClientContact('abc'), false);
    assert.equal(isValidClientContact('+81 90-1234-5678'), true);
    assert.equal(isValidClientContact('guest@example.com'), true);

    const badGuest = {
      ...createEmptyGuestDraft(3),
      residency: 'jp_resident' as const,
      nationality: '12345',
      fullName: 'aaaa',
      address: '12345678',
      contact: 'bad',
    };
    const badErrs = validateGuestDraft(badGuest, t);
    assert.ok(badErrs.fullName);
    assert.ok(badErrs.address);
    assert.ok(badErrs.contact);
  });

  it('detects restricted OTA/social in-app WebViews while ignoring standard Safari and Chrome', () => {
    assert.equal(isRestrictedInAppWebView('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Airbnb/24.10'), true);
    assert.equal(isRestrictedInAppWebView('Mozilla/5.0 Booking.com/40.2 Mobile'), true);
    assert.equal(isRestrictedInAppWebView('Mozilla/5.0 Line/14.2.0 Mobile'), true);
    assert.equal(isRestrictedInAppWebView('Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36'), true);
    assert.equal(
      isRestrictedInAppWebView(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
      ),
      false
    );
    assert.equal(
      isRestrictedInAppWebView(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
      ),
      false
    );
  });

  it('accepts Japanese full-width phone/email while keeping 5-character address minimum', () => {
    assert.equal(isValidClientContact('０９０－１２３４－５６７８'), true);
    assert.equal(isValidClientContact('＋８１　９０ー１２３４ー５６７８'), true);
    assert.equal(isValidClientContact('ｔａｒｏ＠ｅｘａｍｐｌｅ．ｊｐ'), true);
    const shortAddr = validateGuestDraft(
      {
        ...createEmptyGuestDraft(0, 'ja'),
        fullName: '山田 太郎',
        address: '東京都',
        contact: '０９０－１２３４－５６７８',
      },
      CHECKIN_STRINGS.ja
    );
    assert.ok(shortAddr.address, 'Address under 5 characters must remain rejected');
    assert.equal(shortAddr.contact, undefined, 'Full-width Japanese phone must be accepted');
  });
});
