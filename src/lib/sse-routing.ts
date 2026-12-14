export type SseDomain = 'home' | 'messages' | 'ops' | 'pricing' | 'reviews' | 'reports' | 'properties' | 'health';

const EVENT_DOMAIN_MAP: Record<string, SseDomain[]> = {
  // Ignore handshake ping — prevents guaranteed double-fetch on every load/reconnect
  connected: [],
  reservation_updated: ['home', 'messages', 'ops', 'reports'],
  message_added: ['home', 'messages'],
  job_updated: ['home'],
  kb_updated: ['properties'],
  template_updated: ['properties', 'messages'],
  pricing_updated: ['pricing', 'properties', 'home', 'health'],
  reviews_updated: ['reviews', 'reports', 'home', 'health'],
  sync_completed: ['home', 'messages', 'ops', 'pricing', 'reports', 'health'],
};

export function routeSseEventToDomains(rawData: string): SseDomain[] {
  if (!rawData) return [];
  try {
    const parsed = JSON.parse(rawData) as { type?: string };
    if (!parsed?.type) return [];
    return EVENT_DOMAIN_MAP[parsed.type] ?? [];
  } catch {
    return [];
  }
}
