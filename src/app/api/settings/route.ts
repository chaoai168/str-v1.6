import { NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/api-helpers';
import { getDb, recordAudit } from '@/lib/db';
import { benchmarkGeminiCli, isAgyCliInstalled, isGeminiCliInstalled } from '@/lib/services/ai';
import { assertOwner, hashPassword, requireRequestUser } from '@/lib/services/auth';
import { isBeds24Configured } from '@/lib/services/beds24';
import { completeJob, createJob, markJobRunning } from '@/lib/services/jobs';
import { getSystemDiskStatus, runReadOnlyMirrorAndBackup, scheduleInstantMirrorUpdate } from '@/lib/services/mirror';
import { ensureBackgroundScheduler, rescheduleBackgroundTasks } from '@/lib/services/scheduler';
import { applyAvailabilityWindowForProperty } from '@/lib/services/availability-window';
import {
  ALLOWED_AI_EFFORTS,
  ALLOWED_AI_MODELS,
  readSettings,
  updatePropertyAvailabilityRules,
  updatePropertyMessageDefaults,
  updateSettings,
  type AppSettings,
} from '@/lib/services/settings';
import type { PropertyAvailabilityRule, TemplateKey, UiLang, UserRole } from '@/lib/types';

const USERNAME_RE = /^[a-z0-9._@-]{3,32}$/;

function validatePasswordRule(password: string): string | null {
  if (password.length < 8) return 'Password must be at least 8 characters.';
  if (/\s/.test(password)) return 'Password cannot contain spaces.';
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Password must contain at least 1 letter and 1 number.';
  }
  return null;
}

export async function GET() {
  try {
    const user = await requireRequestUser();
    assertOwner(user);
    const db = getDb();
    const settings = readSettings(db);
    const disk = getSystemDiskStatus(db, settings.disk_alert_gb);
    const scheduler = ensureBackgroundScheduler();

    const rawProperties = db
      .prepare(
        'SELECT id, code, name_en, name_ja, region, checkin_time, checkout_time, variables_json, active FROM properties WHERE active = 1 ORDER BY region, name_en'
      )
      .all() as Array<{
      id: number;
      code: string;
      name_en: string;
      name_ja: string;
      region: string;
      checkin_time: string;
      checkout_time: string;
      variables_json: string;
      active: number;
    }>;

    const properties = rawProperties.map((p) => {
      let variables: Record<string, string> = {};
      try {
        variables = JSON.parse(p.variables_json || '{}');
      } catch {
        variables = {};
      }
      return {
        id: p.id,
        code: p.code,
        name_en: p.name_en,
        name_ja: p.name_ja,
        region: p.region,
        checkin_time: p.checkin_time,
        checkout_time: p.checkout_time,
        variables,
        active: p.active,
      };
    });

    const rawUsers = db
      .prepare('SELECT id, email, name, role, ui_lang, can_post_prices, active, created_at FROM users ORDER BY id')
      .all() as Array<Record<string, unknown>>;

    const links = db.prepare('SELECT user_id, property_id FROM user_properties').all() as Array<{
      user_id: number;
      property_id: number;
    }>;
    const byUser = new Map<number, number[]>();
    for (const l of links) {
      const arr = byUser.get(l.user_id) || [];
      arr.push(l.property_id);
      byUser.set(l.user_id, arr);
    }
    const users = rawUsers.map((u) => ({
      ...u,
      propertyIds: byUser.get(Number(u.id)) || [],
    }));

    return NextResponse.json({
      settings,
      disk,
      scheduler,
      allowedModels: ALLOWED_AI_MODELS,
      allowedEfforts: ALLOWED_AI_EFFORTS,
      agyInstalled: isAgyCliInstalled(),
      geminiInstalled: isGeminiCliInstalled(),
      beds24Configured: isBeds24Configured(),
      properties,
      users,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const user = await requireRequestUser();
    assertOwner(user);
    const db = getDb();
    const body = (await request.json()) as {
      uiLang?: UiLang;
      settings?: Partial<AppSettings>;
    };

    if (body.uiLang && (body.uiLang === 'en' || body.uiLang === 'ja')) {
      db.prepare('UPDATE users SET ui_lang = ? WHERE id = ?').run(body.uiLang, user.id);
    }

    let updatedSettings = readSettings(db);
    let scheduler = ensureBackgroundScheduler();
    if (body.settings) {
      updatedSettings = updateSettings(db, body.settings, user.email);
      if (body.settings.sync_min !== undefined || body.settings.poll_min !== undefined) {
        scheduler = rescheduleBackgroundTasks();
      }
      scheduleInstantMirrorUpdate(db);
    }

    const disk = getSystemDiskStatus(db, updatedSettings.disk_alert_gb);
    return NextResponse.json({ settings: updatedSettings, disk, scheduler, uiLang: body.uiLang || user.uiLang });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireRequestUser();
    assertOwner(user);
    const db = getDb();
    const body = (await request.json()) as {
      action?:
        | 'test_gemini'
        | 'mirror_backup'
        | 'create_user'
        | 'update_user_access'
        | 'reset_password'
        | 'delete_user'
        | 'update_property_message_defaults'
        | 'update_property_availability_rules'
        | 'apply_availability_window';
      username?: string;
      email?: string;
      name?: string;
      password?: string;
      role?: UserRole;
      uiLang?: UiLang;
      userId?: number;
      propertyIds?: number[];
      active?: boolean;
      propertyCode?: string;
      propertyDefaults?: Record<string, { skipStages?: Partial<Record<TemplateKey, boolean>>; defaultRnr?: boolean }>;
      availabilityRules?: Record<string, Partial<Pick<PropertyAvailabilityRule, 'enabled' | 'windowDays' | 'rollInPriceJpy'>>>;
    };

    if (body.action === 'update_property_message_defaults') {
      if (!body.propertyDefaults || typeof body.propertyDefaults !== 'object' || Array.isArray(body.propertyDefaults)) {
        return NextResponse.json({ error: 'propertyDefaults object is required.' }, { status: 400 });
      }
      const result = updatePropertyMessageDefaults(db, body.propertyDefaults, user.email);
      scheduleInstantMirrorUpdate(db);
      return NextResponse.json({
        ok: true,
        propertyMessageDefaults: result.propertyMessageDefaults,
        updatedReservations: result.updatedReservations,
      });
    }

    if (body.action === 'update_property_availability_rules') {
      if (!body.availabilityRules || typeof body.availabilityRules !== 'object' || Array.isArray(body.availabilityRules)) {
        return NextResponse.json({ error: 'availabilityRules object is required.' }, { status: 400 });
      }
      const propertyAvailabilityRules = updatePropertyAvailabilityRules(db, body.availabilityRules, user.email);
      scheduleInstantMirrorUpdate(db);
      return NextResponse.json({
        ok: true,
        propertyAvailabilityRules,
      });
    }

    if (body.action === 'apply_availability_window') {
      const code = (body.propertyCode || '').trim();
      if (!code) {
        return NextResponse.json({ error: 'propertyCode is required.' }, { status: 400 });
      }
      const result = await applyAvailabilityWindowForProperty(db, code, user.email);
      const propertyAvailabilityRules = readSettings(db).property_availability_rules || {};
      scheduleInstantMirrorUpdate(db);
      return NextResponse.json({
        ok: true,
        result,
        propertyAvailabilityRules,
      });
    }

    if (body.action === 'test_gemini') {
      const settings = readSettings(db);
      const result = await benchmarkGeminiCli(settings.ai_model_fast);
      return NextResponse.json({ benchmark: result });
    }

    if (body.action === 'mirror_backup') {
      const { job } = createJob(db, {
        lane: 'normal',
        action: 'mirror_backup',
        targetLabel: 'Sheet Mirror & SQLite Backup',
        createdBy: user.email,
      });
      markJobRunning(db, job.id);
      try {
        const outcome = runReadOnlyMirrorAndBackup(db);
        completeJob(db, job.id, {
          status: 'completed',
          summary: `Exported ${Object.keys(outcome.tabsExported).length} read-only CSV tabs and compressed DB backup.`,
          detail: outcome,
        });
        return NextResponse.json({ outcome });
      } catch (err) {
        completeJob(db, job.id, {
          status: 'failed',
          errorMessage: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    }

    if (body.action === 'create_user') {
      const username = (body.username || body.email || '').trim().toLowerCase();
      if (!USERNAME_RE.test(username)) {
        return NextResponse.json(
          { error: 'Username must be 3–32 characters using a-z, 0-9, ., _, -, or @.' },
          { status: 400 }
        );
      }
      const pwErr = validatePasswordRule(body.password || '');
      if (pwErr) {
        return NextResponse.json({ error: pwErr }, { status: 400 });
      }
      const existing = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(username);
      if (existing) {
        return NextResponse.json({ error: 'Username already exists.' }, { status: 409 });
      }

      // New user defaults: manager role, 'en' language, NO properties chosen
      const role: UserRole =
        body.role === 'owner' ? 'owner' : body.role === 'cleaner' ? 'cleaner' : 'manager';
      const uiLang: UiLang = body.uiLang === 'ja' ? 'ja' : 'en';
      const ins = db
        .prepare(
          `INSERT INTO users (email, name, password_hash, role, ui_lang, can_post_prices, active)
           VALUES (?, ?, ?, ?, ?, 0, 1)`
        )
        .run(username, (body.name || username).trim(), hashPassword(body.password!), role, uiLang);
      const newUserId = Number(ins.lastInsertRowid);

      recordAudit(db, user.email, 'create_user', 'user', newUserId, null, {
        username,
        role,
        uiLang,
        propertyIds: [],
      });
      scheduleInstantMirrorUpdate(db);
      return NextResponse.json({ ok: true, userId: newUserId });
    }

    if (body.action === 'update_user_access' && body.userId) {
      const target = db.prepare('SELECT id, role, active FROM users WHERE id = ?').get(body.userId) as
        | { id: number; role: UserRole; active: number }
        | undefined;
      if (!target) {
        return NextResponse.json({ error: 'User not found.' }, { status: 404 });
      }

      const activeAdmins = (
        db.prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'owner' AND active = 1`).get() as { c: number }
      ).c;

      if (target.role === 'owner' && target.active === 1) {
        if ((body.active === false || (body.role && body.role !== 'owner')) && activeAdmins <= 1) {
          return NextResponse.json({ error: 'Cannot pause or demote the last active Admin.' }, { status: 400 });
        }
      }

      if (Array.isArray(body.propertyIds)) {
        db.prepare('DELETE FROM user_properties WHERE user_id = ?').run(body.userId);
        const link = db.prepare('INSERT OR IGNORE INTO user_properties (user_id, property_id) VALUES (?, ?)');
        for (const pid of body.propertyIds) link.run(body.userId, pid);
      }
      if (typeof body.active === 'boolean') {
        db.prepare('UPDATE users SET active = ? WHERE id = ?').run(body.active ? 1 : 0, body.userId);
        if (!body.active) {
          // Immediately revoke all active sessions when paused
          db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(
            new Date().toISOString(),
            body.userId
          );
        }
      }
      if (body.uiLang === 'en' || body.uiLang === 'ja') {
        db.prepare('UPDATE users SET ui_lang = ? WHERE id = ?').run(body.uiLang, body.userId);
      }
      if (body.role === 'owner' || body.role === 'manager' || body.role === 'cleaner') {
        db.prepare('UPDATE users SET role = ? WHERE id = ?').run(body.role, body.userId);
      }
      recordAudit(db, user.email, 'update_user_access', 'user', body.userId, null, {
        propertyIds: body.propertyIds,
        active: body.active,
        uiLang: body.uiLang,
        role: body.role,
      });
      scheduleInstantMirrorUpdate(db);
      return NextResponse.json({ ok: true });
    }

    if (body.action === 'reset_password' && body.userId) {
      const pwErr = validatePasswordRule(body.password || '');
      if (pwErr) {
        return NextResponse.json({ error: pwErr }, { status: 400 });
      }
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(body.password!), body.userId);
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(
        new Date().toISOString(),
        body.userId
      );
      recordAudit(db, user.email, 'reset_password', 'user', body.userId, null, { reset: true });
      return NextResponse.json({ ok: true });
    }

    if (body.action === 'delete_user' && body.userId) {
      if (body.userId === user.id) {
        return NextResponse.json({ error: 'You cannot delete your own active Admin account.' }, { status: 400 });
      }
      const target = db.prepare('SELECT id, email, role, active FROM users WHERE id = ?').get(body.userId) as
        | { id: number; email: string; role: UserRole; active: number }
        | undefined;
      if (!target) {
        return NextResponse.json({ error: 'User not found.' }, { status: 404 });
      }
      if (target.role === 'owner') {
        const adminCount = (db.prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'owner'`).get() as { c: number })
          .c;
        if (adminCount <= 1) {
          return NextResponse.json({ error: 'Cannot delete the last Admin account.' }, { status: 400 });
        }
      }
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(body.userId);
      db.prepare('DELETE FROM user_properties WHERE user_id = ?').run(body.userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(body.userId);
      recordAudit(db, user.email, 'delete_user', 'user', body.userId, { email: target.email }, null);
      scheduleInstantMirrorUpdate(db);
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: 'Unknown settings action' }, { status: 400 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
