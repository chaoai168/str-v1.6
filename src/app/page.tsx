import { redirect } from 'next/navigation';
import { getDb } from '@/lib/db';
import { seedDatabase } from '@/lib/db/seed';
import { getRequestUser } from '@/lib/services/auth';
import { ensureBackgroundScheduler } from '@/lib/services/scheduler';
import { readSettings } from '@/lib/services/settings';
import { AppShell } from '@/components/AppShell';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const db = getDb();
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
  if (userCount.c === 0) {
    seedDatabase();
  }

  ensureBackgroundScheduler();

  const user = await getRequestUser();
  if (!user) {
    redirect('/login');
  }

  const settings = readSettings(db);
  const sendMode =
    settings.write_on && (settings.send_mode === 'LIVE_MANUAL' || settings.send_mode === 'LIVE_AUTO')
      ? settings.send_mode
      : 'SHADOW_SAFE';

  return <AppShell initialUser={user} initialSendMode={sendMode} />;
}
