import { NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { getRequestUser } from '@/lib/services/auth';
import { readSettings } from '@/lib/services/settings';

export async function GET() {
  const user = await getRequestUser();
  if (!user) {
    return NextResponse.json({ user: null }, { status: 401 });
  }
  const db = getDb();
  const settings = readSettings(db);
  const properties =
    user.role === 'owner'
      ? db.prepare('SELECT id, code, name_en, name_ja, region FROM properties WHERE active = 1 ORDER BY region, code').all()
      : user.allowedPropertyIds.length
        ? db
            .prepare(
              `SELECT id, code, name_en, name_ja, region FROM properties
               WHERE active = 1 AND id IN (${user.allowedPropertyIds.map(() => '?').join(',')})
               ORDER BY region, code`
            )
            .all(...user.allowedPropertyIds)
        : [];

  return NextResponse.json({
    user,
    properties,
    sendMode: settings.write_on && settings.send_mode === 'LIVE_MANUAL' ? 'LIVE_MANUAL' : 'SHADOW_SAFE',
  });
}
