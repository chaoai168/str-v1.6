/**
 * Builds and uploads the updated STR V1.5 Mirror spreadsheet:
 * - Res_Cur, Res_Archive, Res_xxl (columns A..S + AD..AK only)
 * - Optional `--tax=YYYY-MM` flag to also upload the 宿泊税 <M>月 tab
 */
import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../src/lib/db';
import { buildMonthlyTaxSheetTab } from '../src/lib/services/reports';
import { readSettings } from '../src/lib/services/settings';
import { buildMirrorTabPayloads, DEFAULT_MIRROR_SHEET_ID, uploadSheetsTabs } from '../src/lib/services/sheets-client';

async function main() {
  const argv = process.argv.slice(2);
  const push = argv.includes('--push');
  const taxArg = argv.find((a) => a.startsWith('--tax='))?.slice('--tax='.length);

  const db = getDb();
  const settings = readSettings(db);
  const sheetId = settings.sheet_mirror_spreadsheet_id || DEFAULT_MIRROR_SHEET_ID;

  const tabs = buildMirrorTabPayloads(db);
  if (taxArg && /^\d{4}-\d{2}$/.test(taxArg)) {
    const owner = {
      id: 0,
      email: 'system@str.local',
      name: 'System',
      role: 'owner' as const,
      uiLang: 'en' as const,
      canPostPrices: true,
      allowedPropertyIds: [],
    };
    tabs.push(buildMonthlyTaxSheetTab(db, owner, taxArg));
  }

  const outPath = path.resolve(process.cwd(), 'data/exports/mirror-batch.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        valueInputOption: 'USER_ENTERED',
        data: tabs.map((t) => ({ range: `'${t.title}'!A1`, values: t.values })),
      },
      null,
      2
    )
  );
  console.log(
    `Built mirror-batch.json (${tabs.map((t) => `${t.title}:${t.values.length - 1}r`).join(', ')})`
  );

  if (push) {
    const res = await uploadSheetsTabs(sheetId, tabs);
    console.log(`Upload result [${res.method}]: ${res.detail}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
