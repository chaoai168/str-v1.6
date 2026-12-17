import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatReceivedJst } from '../src/lib/date-jst';

describe('Received Time JST Formatter', () => {
  it('converts Beds24 UTC timestamps to JST (UTC+9)', () => {
    assert.equal(formatReceivedJst('2026-12-17T08:47:12Z'), '2026-12-17 17:47 JST');
  });

  it('handles UTC midnight rollover into next JST day', () => {
    assert.equal(formatReceivedJst('2026-12-17T15:30:00Z'), '2026-12-18 00:30 JST');
  });

  it('preserves existing +09:00 JST timestamps without double-shifting', () => {
    assert.equal(formatReceivedJst('2026-09-13T18:38:32+09:00'), '2026-09-13 18:38 JST');
  });

  it('normalizes SQLite UTC strings without Z and handles empty inputs', () => {
    assert.equal(formatReceivedJst('2026-12-17 08:47:00'), '2026-12-17 17:47 JST');
    assert.equal(formatReceivedJst(null), '—');
    assert.equal(formatReceivedJst(''), '—');
  });
});
