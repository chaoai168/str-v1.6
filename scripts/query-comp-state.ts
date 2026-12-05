/**
 * Single-process-safe state reader executed on `str-v15-vm` over gcloud SSH by `refresh-comps-macmini.ts --push-cloud`.
 * Queries the running local `str-v15` HTTP API (127.0.0.1:3140/api/pricing?mode=comp_runner_state)
 * so external scripts NEVER invoke `sqlite3` directly on the live WAL database.
 */

import fs from 'node:fs';
import path from 'node:path';

function readEnvToken(): string {
  if (process.env.STR_SESSION_SECRET) return process.env.STR_SESSION_SECRET;
  if (process.env.BEDS24_REFRESH_TOKEN) return process.env.BEDS24_REFRESH_TOKEN;
  const envPath = path.resolve(process.cwd(), '.env.local');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    let fallback = '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx < 0) continue;
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (k === 'STR_SESSION_SECRET' && v) return v;
      if (k === 'BEDS24_REFRESH_TOKEN' && v) fallback = v;
    }
    if (fallback) return fallback;
  }
  return '';
}

async function main() {
  const token = readEnvToken();
  if (!token) {
    throw new Error('Missing STR_SESSION_SECRET / BEDS24_REFRESH_TOKEN for local API query');
  }

  const port = process.env.PORT || '3140';
  const url = `http://127.0.0.1:${port}/api/pricing?mode=comp_runner_state`;

  const res = await fetch(url, {
    method: 'GET',
    headers: {
      'x-internal-comp-token': token,
    },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Local pricing API state query failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  const text = await res.text();
  process.stdout.write(text);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
