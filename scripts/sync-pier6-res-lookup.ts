import { getDb } from '../src/lib/db';
import { buildPier6ResLookupRows, syncPier6ResLookupSheet } from '../src/lib/services/pier6-lookup';

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const db = getDb();
  const rows = buildPier6ResLookupRows(db);
  if (dryRun) {
    console.log(JSON.stringify({ dryRun: true, rowCount: rows.length, rows }, null, 2));
    return;
  }
  const res = await syncPier6ResLookupSheet(db, { forceLocal: true });
  console.log(JSON.stringify(res));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
