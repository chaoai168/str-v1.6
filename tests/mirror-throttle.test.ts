import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { closeDbForTests, getDb } from '../src/lib/db';
import { seedDatabase } from '../src/lib/db/seed';
import {
  maybeRunScheduledLocalBackup,
  resetMirrorStateForTest,
  scheduleInstantMirrorUpdate,
} from '../src/lib/services/mirror';

function makeTempDb(): { cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'str-v15-mirror-'));
  const dbPath = path.join(dir, 'str-unified-test-mirror.sqlite');
  process.env.STR_DB_PATH = dbPath;
  closeDbForTests();
  getDb();
  seedDatabase({ forceDemoData: false });
  return {
    cleanup: () => {
      resetMirrorStateForTest();
      closeDbForTests();
      delete process.env.STR_DB_PATH;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Decoupled Sheet Mirror & Scheduled Local Backups', () => {
  it('coalesces rapid edits, prevents overlapping Sheet uploads, and never writes a SQLite backup on edit', async () => {
    const env = makeTempDb();
    try {
      const db = getDb();
      resetMirrorStateForTest();

      const backupDir = path.join(process.cwd(), 'data', 'backups');
      const backupsBefore = fs.existsSync(backupDir)
        ? fs.readdirSync(backupDir).filter((f) => f.endsWith('.sqlite.gz')).length
        : 0;

      let uploadCalls = 0;
      let activeUploads = 0;
      let maxConcurrentUploads = 0;
      let releaseFirstUpload!: () => void;
      const firstUploadGate = new Promise<void>((resolve) => {
        releaseFirstUpload = resolve;
      });

      const opts = {
        allowInTest: true,
        debounceMs: 20,
        minIntervalMs: 80,
        uploader: async () => {
          uploadCalls++;
          activeUploads++;
          maxConcurrentUploads = Math.max(maxConcurrentUploads, activeUploads);
          if (uploadCalls === 1) {
            await firstUploadGate;
          } else {
            await wait(10);
          }
          activeUploads--;
        },
        onAfterUpload: async () => {},
      };

      // Burst of 5 rapid edits should coalesce into 1 upload
      for (let i = 0; i < 5; i++) {
        scheduleInstantMirrorUpdate(db, opts);
      }

      await wait(45);
      assert.equal(uploadCalls, 1, 'rapid edits must coalesce into a single Sheet upload');
      assert.equal(activeUploads, 1, 'first upload should be in-flight');

      // Another edit arrives while upload #1 is still in-flight
      scheduleInstantMirrorUpdate(db, opts);
      assert.equal(uploadCalls, 1, 'must never start an overlapping upload while one is in-flight');

      // Release upload #1; pending follow-up should run after throttle window
      releaseFirstUpload();
      await wait(140);
      assert.equal(uploadCalls, 2, 'pending edit during upload should trigger 1 throttled follow-up');
      assert.equal(maxConcurrentUploads, 1, 'uploads must never overlap');

      // Verify zero local .sqlite.gz backups were created by edit triggers
      const backupsAfter = fs.existsSync(backupDir)
        ? fs.readdirSync(backupDir).filter((f) => f.endsWith('.sqlite.gz')).length
        : 0;
      assert.equal(backupsAfter, backupsBefore, 'edit-triggered mirror must NOT create SQLite backups');
    } finally {
      env.cleanup();
    }
  });

  it('maybeRunScheduledLocalBackup enforces hourly cadence and skips when recent backup exists', () => {
    const env = makeTempDb();
    const createdFiles: string[] = [];
    try {
      const db = getDb();
      resetMirrorStateForTest();

      const futureBase = Date.now() + 2 * 60 * 60_000;
      const first = maybeRunScheduledLocalBackup(db, 60 * 60_000, futureBase);
      assert.equal(first.ran, true);
      if (first.backupFile) createdFiles.push(first.backupFile);

      // 10 minutes later -> skipped
      const second = maybeRunScheduledLocalBackup(db, 60 * 60_000, futureBase + 10 * 60_000);
      assert.equal(second.ran, false);
      assert.equal(second.backupFile, null);

      // 61 minutes later -> runs again
      const third = maybeRunScheduledLocalBackup(db, 60 * 60_000, futureBase + 61 * 60_000);
      assert.equal(third.ran, true);
      if (third.backupFile) createdFiles.push(third.backupFile);
    } finally {
      for (const f of createdFiles) {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      }
      env.cleanup();
    }
  });
});
