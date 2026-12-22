import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { closeDbForTests, getDb, recoverInterruptedOperations } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import { enqueueReservationAiDraft } from '../src/lib/services/ai-draft-jobs';
import { getReservationDetail, listReservationsForUser } from '../src/lib/services/reservations';
import type { UserSessionInfo } from '../src/lib/types';

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-bg-ai-draft-'));
  const dbPath = path.join(dir, 'str-unified-test-bg-ai.sqlite');
  process.env.STR_DB_PATH = dbPath;
  closeDbForTests();
  const db = getDb();
  seedDatabase({ forceDemoData: false });
  db.prepare(`DELETE FROM reservations WHERE beds24_ref LIKE 'DEMO-%'`).run();

  const prop = db.prepare('SELECT id, code FROM properties WHERE active = 1 ORDER BY id ASC LIMIT 1').get() as {
    id: number;
    code: string;
  };

  const owner: UserSessionInfo = {
    id: 1,
    email: 'owner@str.local',
    name: 'Owner',
    role: 'owner',
    uiLang: 'en',
    canPostPrices: true,
    allowedPropertyIds: [prop.id],
  };

  const insertStay = (ref: string, guestFirst: string) => {
    const ins = db
      .prepare(
        `INSERT INTO reservations (
           beds24_ref, reservation_no, property_id, status, ota, checkin, checkout, nights,
           guest_first, guest_last, guest_lang, needs_reply, received_at
         ) VALUES (?, ?, ?, 'confirmed', 'ABB', '2027-02-10', '2027-02-13', 3, ?, 'Guest', 'en', 1, ?)`
      )
      .run(ref, `OTA-${ref}`, prop.id, guestFirst, new Date().toISOString());
    return Number(ins.lastInsertRowid);
  };

  return {
    db,
    prop,
    owner,
    insertStay,
    cleanup: () => {
      closeDbForTests();
      delete process.env.STR_DB_PATH;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('Background AI Draft Queue & Status Recovery', () => {
  it('queues immediately, deduplicates concurrent clicks, persists instruction & finished draft, and exposes status on list/detail', async () => {
    const env = makeTempEnv();
    try {
      const stayId = env.insertStay('B24-AI-1', 'Nurul');
      let releaseWorker!: () => void;
      const workerGate = new Promise<void>((resolve) => {
        releaseWorker = resolve;
      });
      let generatorCalls = 0;

      const first = enqueueReservationAiDraft(
        env.db,
        env.owner,
        stayId,
        { language: 'en', instruction: 'Politely explain parking is first-come first-served' },
        {
          generator: async () => {
            generatorCalls += 1;
            await workerGate;
            return {
              draft: 'Dear Nurul, parking is complimentary on a first-come, first-served basis.',
              draftJa: '',
              durationMs: 25,
              usedKbIds: [1],
              provider: 'gemini-cli',
              model: 'gemini-4-neon',
              effort: 'medium',
            };
          },
        }
      );

      assert.ok(first);
      assert.equal(first.deduplicated, false);
      assert.equal(first.job.status, 'queued');

      // Second simultaneous click deduplicates without spawning another AI worker
      const dup = enqueueReservationAiDraft(env.db, env.owner, stayId, {
        language: 'en',
        instruction: 'Politely explain parking is first-come first-served',
      });
      assert.ok(dup);
      assert.equal(dup.deduplicated, true);
      assert.equal(dup.job.id, first.job.id);

      // While running in background, list and detail expose active AI status & persisted instruction
      const listWhileActive = listReservationsForUser(env.db, env.owner);
      const rowWhileActive = listWhileActive.find((r) => r.id === stayId);
      assert.ok(rowWhileActive);
      assert.ok(rowWhileActive.ai_draft_status === 'queued' || rowWhileActive.ai_draft_status === 'running');

      const detailWhileActive = getReservationDetail(env.db, env.owner, stayId)!;
      assert.equal(detailWhileActive.lastAiInstruction, 'Politely explain parking is first-come first-served');
      assert.ok(detailWhileActive.activeAiJob);
      assert.ok(['queued', 'running'].includes(detailWhileActive.activeAiJob.status));

      // Release worker and wait for deterministic completion
      releaseWorker();
      const result = await first.completionPromise;
      assert.ok(result);
      assert.equal(generatorCalls, 1);

      const detailAfter = getReservationDetail(env.db, env.owner, stayId)!;
      assert.equal(detailAfter.activeAiJob, null);
      assert.equal(detailAfter.activeDraft?.template_key, 'AI_Draft');
      assert.match(detailAfter.activeDraft?.body || '', /first-come, first-served/);

      const listAfter = listReservationsForUser(env.db, env.owner);
      assert.equal(listAfter.find((r) => r.id === stayId)?.ai_draft_status, null);
    } finally {
      env.cleanup();
    }
  });

  it('caps concurrent AI workers to 2 and drains queued reservations cleanly', async () => {
    const env = makeTempEnv();
    try {
      const ids = [
        env.insertStay('B24-CAP-1', 'Alice'),
        env.insertStay('B24-CAP-2', 'Bob'),
        env.insertStay('B24-CAP-3', 'Cara'),
      ];

      let active = 0;
      let maxObserved = 0;
      const completions: Array<Promise<unknown>> = [];

      for (const id of ids) {
        const res = enqueueReservationAiDraft(
          env.db,
          env.owner,
          id,
          { language: 'en', instruction: `Reply to ${id}` },
          {
            generator: async () => {
              active += 1;
              maxObserved = Math.max(maxObserved, active);
              await new Promise((r) => setTimeout(r, 35));
              active -= 1;
              return {
                draft: `Draft for ${id}`,
                draftJa: '',
              durationMs: 25,
                usedKbIds: [],
                provider: 'gemini-cli',
                model: 'gemini-4-neon',
                effort: 'medium',
              };
            },
          }
        );
        assert.ok(res);
        completions.push(res.completionPromise);
      }

      await Promise.all(completions);
      assert.equal(maxObserved, 2);

      for (const id of ids) {
        const detail = getReservationDetail(env.db, env.owner, id)!;
        assert.equal(detail.activeDraft?.body, `Draft for ${id}`);
      }
    } finally {
      env.cleanup();
    }
  });

  it('surfaces failed background AI drafts until a retry succeeds and recovers queued jobs on restart', async () => {
    const env = makeTempEnv();
    try {
      const stayId = env.insertStay('B24-FAIL-1', 'Ken');

      const failedRun = enqueueReservationAiDraft(
        env.db,
        env.owner,
        stayId,
        { language: 'en', instruction: 'Test failure path' },
        {
          generator: async () => {
            throw new Error('Gemini CLI timeout');
          },
        }
      );
      assert.ok(failedRun);
      await failedRun.completionPromise;

      const detailFailed = getReservationDetail(env.db, env.owner, stayId)!;
      assert.equal(detailFailed.activeAiJob?.status, 'failed');
      assert.match(detailFailed.activeAiJob?.errorMessage || '', /Gemini CLI timeout/);
      assert.equal(listReservationsForUser(env.db, env.owner).find((r) => r.id === stayId)?.ai_draft_status, 'failed');

      // Retry succeeds -> clears failure badge
      const retryRun = enqueueReservationAiDraft(
        env.db,
        env.owner,
        stayId,
        { language: 'en', instruction: 'Retry nicely' },
        {
          generator: async () => ({
            draft: 'Dear Ken, all set!',
            draftJa: '',
              durationMs: 25,
            usedKbIds: [],
            provider: 'gemini-cli',
            model: 'gemini-4-neon',
            effort: 'medium',
          }),
        }
      );
      assert.ok(retryRun);
      await retryRun.completionPromise;

      const detailOk = getReservationDetail(env.db, env.owner, stayId)!;
      assert.equal(detailOk.activeAiJob, null);
      assert.equal(detailOk.activeDraft?.body, 'Dear Ken, all set!');

      // Startup recovery also transitions leftover 'queued' ai_draft jobs to 'failed'
      env.db
        .prepare(
          `INSERT INTO jobs (id, lane, action, target_label, reservation_id, property_id, status, created_by, created_at)
           VALUES ('job-queued-restart', 'fast', 'ai_draft', 'Test', ?, ?, 'queued', 'owner@str.local', ?)`
        )
        .run(stayId, env.prop.id, new Date().toISOString());

      const rec = recoverInterruptedOperations(env.db);
      assert.equal(rec.recoveredJobs, 1);
      const recoveredRow = env.db.prepare(`SELECT status FROM jobs WHERE id = 'job-queued-restart'`).get() as {
        status: string;
      };
      assert.equal(recoveredRow.status, 'failed');
    } finally {
      env.cleanup();
    }
  });
});
