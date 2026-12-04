/**
 * Single-process-safe stdin receiver executed on `str-v15-vm` over gcloud SSH by `refresh-comps-macmini.ts --push-cloud`.
 * Routes all writes through the running local `str-v15` HTTP API (127.0.0.1:3140/api/pricing)
 * so ONLY ONE process ever opens or writes to `str-unified.sqlite` — eliminating dual-process WAL corruption permanently.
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
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) process.exit(0);

  const payload = JSON.parse(raw) as {
    type: 'progress' | 'comp_data';
    progress?: Record<string, unknown>;
    propertyCode?: string;
    slot?: number;
    cleaningFee?: number | null;
    availability?: Array<{ date: string; available: boolean }>;
    quotes?: Array<{ date: string; nightRate: number | null; cleaningFee?: number | null }>;
  };

  const token = readEnvToken();
  if (!token) {
    throw new Error('Missing STR_SESSION_SECRET / BEDS24_REFRESH_TOKEN for local API ingest');
  }

  const port = process.env.PORT || '3140';
  const url = `http://127.0.0.1:${port}/api/pricing`;

  const body =
    payload.type === 'progress'
      ? { action: 'report_comp_progress', progress: payload.progress || {} }
      : {
          action: 'ingest_comps',
          propertyCode: payload.propertyCode,
          slot: payload.slot,
          cleaningFee: payload.cleaningFee ?? null,
          availability: payload.availability || [],
          quotes: payload.quotes || [],
        };

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-internal-comp-token': token,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Local pricing API ingest failed (${res.status}): ${errText.slice(0, 200)}`);
  }

  console.log(
    payload.type === 'progress'
      ? 'OK progress (via local API)'
      : `OK comp_data ${payload.propertyCode}#${payload.slot} (via local API)`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
