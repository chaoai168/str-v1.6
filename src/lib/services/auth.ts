import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { cookies } from 'next/headers';
import { getDb, recordAudit } from '../db';
import type { UiLang, UserRole, UserSessionInfo } from '../types';

export const SESSION_COOKIE_NAME = 'str_ops_session';
const SESSION_TTL_DAYS = 30;
const SESSION_ROLLING_REFRESH_HOURS = 12;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hex, 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function getAllowedPropertyIds(db: DatabaseSync, userId: number, role: UserRole): number[] {
  if (role === 'owner') {
    const rows = db.prepare('SELECT id FROM properties WHERE active = 1 ORDER BY code').all() as Array<{
      id: number;
    }>;
    return rows.map((r) => r.id);
  }
  const rows = db
    .prepare(
      `SELECT up.property_id AS id
       FROM user_properties up
       JOIN properties p ON p.id = up.property_id
       WHERE up.user_id = ? AND p.active = 1
       ORDER BY p.code`
    )
    .all(userId) as Array<{ id: number }>;
  return rows.map((r) => r.id);
}

export function createSessionForUser(
  db: DatabaseSync,
  userId: number,
  deviceLabel?: string
): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('base64url');
  const sessionId = hashSessionToken(token);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_DAYS * 86400 * 1000);
  const expiresAt = expires.toISOString();

  db.prepare(
    `INSERT INTO sessions (id, user_id, device_label, created_at, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(sessionId, userId, deviceLabel || 'web', now.toISOString(), now.toISOString(), expiresAt);

  return { token, expiresAt };
}

export function authenticateEmailPassword(
  db: DatabaseSync,
  email: string,
  password: string,
  deviceLabel?: string
): { user: UserSessionInfo; token: string; expiresAt: string } | null {
  const cleanEmail = email.trim().toLowerCase();
  const row = db
    .prepare(
      `SELECT id, email, name, password_hash, role, ui_lang, can_post_prices, active
       FROM users WHERE lower(email) = ?`
    )
    .get(cleanEmail) as
    | {
        id: number;
        email: string;
        name: string;
        password_hash: string;
        role: UserRole;
        ui_lang: UiLang;
        can_post_prices: number;
        active: number;
      }
    | undefined;

  if (!row || !row.active || !verifyPassword(password, row.password_hash)) {
    return null;
  }

  const { token, expiresAt } = createSessionForUser(db, row.id, deviceLabel);
  const allowedPropertyIds = getAllowedPropertyIds(db, row.id, row.role);

  recordAudit(db, row.email, 'login', 'user', row.id, null, { deviceLabel: deviceLabel || 'web' });

  return {
    token,
    expiresAt,
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      uiLang: row.ui_lang,
      canPostPrices: row.can_post_prices === 1,
      allowedPropertyIds,
    },
  };
}

export function resolveSessionToken(db: DatabaseSync, token: string | undefined): UserSessionInfo | null {
  if (!token) return null;
  const sessionId = hashSessionToken(token);
  const now = new Date();
  const nowIso = now.toISOString();

  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.last_seen_at, s.expires_at, s.revoked_at,
              u.id, u.email, u.name, u.role, u.ui_lang, u.can_post_prices, u.active
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.id = ?`
    )
    .get(sessionId) as
    | {
        session_id: string;
        last_seen_at: string;
        expires_at: string;
        revoked_at: string | null;
        id: number;
        email: string;
        name: string;
        role: UserRole;
        ui_lang: UiLang;
        can_post_prices: number;
        active: number;
      }
    | undefined;

  if (!row || !row.active || row.revoked_at || Date.parse(row.expires_at) <= now.getTime()) {
    return null;
  }

  // Rolling 30-day session extension so phone users stay signed in seamlessly
  const lastSeenMs = Date.parse(row.last_seen_at);
  if (!Number.isFinite(lastSeenMs) || now.getTime() - lastSeenMs > SESSION_ROLLING_REFRESH_HOURS * 3600 * 1000) {
    const newExpires = new Date(now.getTime() + SESSION_TTL_DAYS * 86400 * 1000).toISOString();
    db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(
      nowIso,
      newExpires,
      row.session_id
    );
  }

  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    uiLang: row.ui_lang,
    canPostPrices: row.can_post_prices === 1,
    allowedPropertyIds: getAllowedPropertyIds(db, row.id, row.role),
  };
}

export function revokeSessionToken(db: DatabaseSync, token: string | undefined): void {
  if (!token) return;
  const sessionId = hashSessionToken(token);
  db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(
    new Date().toISOString(),
    sessionId
  );
}

export async function getRequestUser(): Promise<UserSessionInfo | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE_NAME)?.value;
  return resolveSessionToken(getDb(), token);
}

export async function requireRequestUser(): Promise<UserSessionInfo> {
  const user = await getRequestUser();
  if (!user) {
    throw new AuthError('AUTH_REQUIRED', 401);
  }
  return user;
}

export function assertPropertyAccess(user: UserSessionInfo, propertyId: number): void {
  if (user.role === 'owner') return;
  if (!user.allowedPropertyIds.includes(propertyId)) {
    throw new AuthError('FORBIDDEN_PROPERTY', 403);
  }
}

export function assertOwner(user: UserSessionInfo): void {
  if (user.role !== 'owner') {
    throw new AuthError('OWNER_ONLY', 403);
  }
}

export function assertNotCleaner(user: UserSessionInfo): void {
  if (user.role === 'cleaner') {
    throw new AuthError('CLEANER_OPS_ONLY', 403);
  }
}

export function assertCanPostPrices(user: UserSessionInfo): void {
  if (user.role === 'owner' || user.canPostPrices) return;
  throw new AuthError('PRICE_POST_FORBIDDEN', 403);
}

export class AuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}
