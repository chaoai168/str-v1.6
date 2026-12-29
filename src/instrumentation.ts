/**
 * Next.js Server Instrumentation Hook — runs once when the Node.js server boots.
 * Ensures background Beds24 sync, scheduled auto-sends, and interrupted-operation recovery
 * start automatically after overnight restarts or deploys without waiting for a browser visit.
 */

export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    if (process.env.NEXT_PHASE === 'phase-production-build') return;
    if (process.env.NODE_ENV === 'test' || process.env.STR_DB_PATH?.includes('str-unified-test-')) return;

    try {
      const { getDb, recoverInterruptedOperations } = await import('@/lib/db');
      const { ensureBackgroundScheduler } = await import('@/lib/services/scheduler');
      const db = getDb();
      recoverInterruptedOperations(db);
      ensureBackgroundScheduler();
    } catch (err) {
      console.error('[instrumentation] failed to boot background scheduler:', err);
    }
  }
}
