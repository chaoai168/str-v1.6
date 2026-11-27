export interface AppEvent {
  type:
    | 'reservation_updated'
    | 'message_added'
    | 'job_updated'
    | 'kb_updated'
    | 'template_updated'
    | 'pricing_updated'
    | 'reviews_updated'
    | 'sync_completed';
  reservationId?: number;
  propertyId?: number;
  jobId?: string;
  ts: string;
}

type Listener = (event: AppEvent) => void;

const globalForBus = globalThis as unknown as {
  __strEventListeners?: Set<Listener>;
};

function getListeners(): Set<Listener> {
  if (!globalForBus.__strEventListeners) {
    globalForBus.__strEventListeners = new Set();
  }
  return globalForBus.__strEventListeners;
}

export function emitAppEvent(event: Omit<AppEvent, 'ts'>): void {
  const full: AppEvent = { ...event, ts: new Date().toISOString() };
  for (const listener of getListeners()) {
    try {
      listener(full);
    } catch {
      // isolate listener errors
    }
  }
}

export function subscribeAppEvents(listener: Listener): () => void {
  const set = getListeners();
  set.add(listener);
  return () => set.delete(listener);
}
