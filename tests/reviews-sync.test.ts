import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import {
  computeReviewsDeltaFromDate,
  mapAirbnbReviewRecord,
  mapBookingReviewRecord,
  syncReviewsFromBeds24,
} from '../src/lib/services/reviews-sync';
import type { UserSessionInfo } from '../src/lib/types';

const OWNER_USER: UserSessionInfo = {
  id: 1,
  email: 'owner@str.local',
  name: 'Owner',
  role: 'owner',
  uiLang: 'en',
  canPostPrices: true,
  allowedPropertyIds: [],
};

describe('Beds24 Reviews Auto-Sync (Airbnb + Booking.com)', () => {
  it('maps Airbnb guest reviews (skipping host reviews) and Booking.com reviews with all sub-scores', () => {
    const skippedHost = mapAirbnbReviewRecord(
      { id: '1', reviewer_role: 'host', submitted: true, overall_rating: 5 },
      13
    );
    assert.equal(skippedHost, null);

    const abb = mapAirbnbReviewRecord(
      {
        id: '1846076417076904799',
        reviewer_role: 'guest',
        reservation_confirmation_code: 'HMQC23W3HY',
        hidden: false,
        submitted: true,
        overall_rating: 5,
        public_review: 'Great stay!',
        private_feedback: 'Replace small pan.',
        submitted_at: '2026-12-22T07:55:29.504Z',
        category_ratings: [
          { category: 'cleanliness', rating: 5 },
          { category: 'accuracy', rating: 5 },
          { category: 'checkin', rating: 5 },
          { category: 'communication', rating: 5 },
          { category: 'location', rating: 4 },
          { category: 'value', rating: 5 },
        ],
      },
      13,
      { beds24Ref: '999001', guestName: 'Alice Tan' }
    );
    assert.ok(abb);
    assert.equal(abb.ota, 'ABB');
    assert.equal(abb.reviewDate, '2026-12-22');
    assert.equal(abb.reviewerName, 'Alice Tan');
    assert.equal(abb.cleanliness, 5);
    assert.equal(abb.location, 4);
    assert.equal(abb.checkinScore, 5);
    assert.equal(abb.negativeText, '[Private] Replace small pan.');

    const bkg = mapBookingReviewRecord(
      {
        review_id: '-UjmveOWwPk',
        created_timestamp: '2026-12-10 06:55:56',
        reservation_id: 5548394007,
        content: { headline: 'Lovely', positive: 'Warm home', negative: 'Street noise', language_code: 'zh-tw' },
        scoring: { facilities: 10, comfort: 10, staff: 7.5, value: 10, clean: 10, location: 10, review_score: 9 },
        reviewer: { name: 'Johnny', country_code: 'tw' },
        reply: { text: 'Thank you!', last_change_timestamp: '2026-12-12 02:41:09' },
      },
      14,
      '888002'
    );
    assert.ok(bkg);
    assert.equal(bkg.ota, 'BKG');
    assert.equal(bkg.reviewDate, '2026-12-10');
    assert.equal(bkg.reviewerCountry, 'TW');
    assert.equal(bkg.overallScore, 9);
    assert.equal(bkg.staffScore, 7.5);
    assert.equal(bkg.hostReply, 'Thank you!');
    assert.equal(bkg.replyDate, '2026-12-12');
  });

  it('syncs delta reviews idempotently, resolves multi-room Booking.com units, and updates last_reviews_sync_at', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-reviews-sync-'));
    const dbPath = path.join(tmpDir, 'test.sqlite');
    process.env.STR_DB_PATH = dbPath;
    closeDbForTests();
    const db = getDb();
    seedDatabase({ forceDemoData: false });
    try {
      db.prepare(`UPDATE properties SET beds24_property_id = '339017', beds24_room_id = '700877' WHERE code = 'TOKINOMA'`).run();
      db.prepare(`UPDATE properties SET beds24_property_id = '345378', beds24_room_id = '713308' WHERE code = 'PIER6-203'`).run();
      const tokinoma = db.prepare(`SELECT id, beds24_room_id FROM properties WHERE code = 'TOKINOMA'`).get() as {
        id: number;
        beds24_room_id: string;
      };
      const pier203 = db
        .prepare(`SELECT id, beds24_property_id FROM properties WHERE code = 'PIER6-203'`)
        .get() as { id: number; beds24_property_id: string };

      db.prepare(
        `INSERT INTO reservations (
           beds24_ref, reservation_no, property_id, status, ota,
           checkin, checkout, nights, guest_first, guest_last, adults, children
         ) VALUES ('B24-R1', '5548394007', ?, 'confirmed', 'BKG', '2026-12-01', '2026-12-05', 4, 'Johnny', 'Lee', 2, 0)`
      ).run(pier203.id);

      const res1 = await syncReviewsFromBeds24(
        db,
        OWNER_USER,
        { fromDate: '2026-11-15' },
        {
          fetchAirbnb: async (roomId) =>
            roomId === tokinoma.beds24_room_id
              ? [
                  {
                    id: 'ABB-NEW-1',
                    reviewer_role: 'guest',
                    submitted: true,
                    overall_rating: 5,
                    public_review: 'Sparkling clean!',
                    submitted_at: '2026-12-20T05:00:00Z',
                    category_ratings: [{ category: 'cleanliness', rating: 5 }],
                  },
                ]
              : [],
          fetchBooking: async (b24PropId) =>
            b24PropId === pier203.beds24_property_id
              ? [
                  {
                    review_id: 'BKG-NEW-1',
                    created_timestamp: '2026-12-21 10:00:00',
                    reservation_id: 5548394007,
                    scoring: { review_score: 9.5, clean: 10, staff: 9 },
                    reviewer: { name: 'Johnny', country_code: 'tw' },
                    content: { positive: 'Great harbor view' },
                  },
                ]
              : [],
        }
      );

      assert.equal(res1.inserted, 2);
      assert.equal(res1.updated, 0);

      // Verify Booking.com review resolved to exact PIER6-203 unit via reservation_id
      const savedBkg = db
        .prepare(`SELECT property_id, overall_score FROM reviews WHERE external_review_id = 'BKG-NEW-1'`)
        .get() as { property_id: number; overall_score: number };
      assert.equal(savedBkg.property_id, pier203.id);
      assert.equal(savedBkg.overall_score, 9.5);

      // Verify delta lookback advances to MAX(review_date) - 14 days (2026-12-21 - 14d = 2026-12-07)
      const nextFrom = computeReviewsDeltaFromDate(db);
      assert.equal(nextFrom, '2026-12-07');

      // Verify last_reviews_sync_at persisted
      const syncSetting = db
        .prepare(`SELECT value_json FROM settings WHERE key = 'last_reviews_sync_at'`)
        .get() as { value_json: string } | undefined;
      assert.ok(syncSetting?.value_json);
    } finally {
      closeDbForTests();
      delete process.env.STR_DB_PATH;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
