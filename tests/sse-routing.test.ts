import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { routeSseEventToDomains } from '../src/lib/sse-routing';

describe('SSE Event Routing', () => {
  it('ignores connected handshake to prevent double-loads on mount and reconnect', () => {
    assert.deepEqual(routeSseEventToDomains(JSON.stringify({ type: 'connected', ts: '2026-12-14T00:00:00Z' })), []);
  });

  it('routes message_added strictly to home and messages (never Pricing, Reports, or Units)', () => {
    assert.deepEqual(
      routeSseEventToDomains(JSON.stringify({ type: 'message_added', reservationId: 12 })),
      ['home', 'messages']
    );
  });

  it('routes kb_updated strictly to properties and pricing_updated to pricing/properties/home/health', () => {
    assert.deepEqual(routeSseEventToDomains(JSON.stringify({ type: 'kb_updated' })), ['properties']);
    assert.deepEqual(routeSseEventToDomains(JSON.stringify({ type: 'pricing_updated' })), [
      'pricing',
      'properties',
      'home',
      'health',
    ]);
  });

  it('handles malformed or unknown payloads safely without throwing', () => {
    assert.deepEqual(routeSseEventToDomains(''), []);
    assert.deepEqual(routeSseEventToDomains('not-json'), []);
    assert.deepEqual(routeSseEventToDomains(JSON.stringify({ type: 'unknown_event' })), []);
  });
});
