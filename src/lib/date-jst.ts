const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * Formats an ISO/SQLite timestamp deterministically in Japan Standard Time (UTC+9):
 * e.g. "2026-12-17T08:47:12Z" -> "2026-12-17 17:47 JST".
 * Preserves existing +09:00 offsets accurately without double-shifting.
 */
export function formatReceivedJst(raw: string | null | undefined): string {
  const s = (raw || '').trim();
  if (!s) return '—';

  // Normalize SQLite "YYYY-MM-DD HH:MM:SS" (stored in UTC without Z) to ISO UTC
  let normalized = s.includes('T') ? s : s.replace(' ', 'T');
  if (!/[zZ]$|[+-]\d{2}:?\d{2}$/.test(normalized)) {
    normalized = `${normalized}Z`;
  }

  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) {
    return s.slice(0, 16).replace('T', ' ') || '—';
  }

  const jst = new Date(ms + JST_OFFSET_MS);
  const yyyy = jst.getUTCFullYear();
  const mm = String(jst.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(jst.getUTCDate()).padStart(2, '0');
  const hh = String(jst.getUTCHours()).padStart(2, '0');
  const min = String(jst.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min} JST`;
}
