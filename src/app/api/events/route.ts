import { getRequestUser } from '@/lib/services/auth';
import { subscribeAppEvents } from '@/lib/services/events';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const user = await getRequestUser();
  if (!user) {
    return new Response('Unauthorized', { status: 401 });
  }

  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;
  let cleaned = false;

  const runCleanup = () => {
    if (cleaned) return;
    cleaned = true;
    cleanup?.();
  };

  const stream = new ReadableStream({
    start(controller) {
      const send = (chunk: string) => {
        if (cleaned) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // Stream closed silently (e.g., iOS Safari screen lock / tunnel drop):
          // immediately clear heartbeat timer & unsubscribe listener to prevent leaks.
          runCleanup();
        }
      };

      const unsub = subscribeAppEvents((event) => {
        if (
          user.role !== 'owner' &&
          event.propertyId !== undefined &&
          !user.allowedPropertyIds.includes(event.propertyId)
        ) {
          return;
        }
        send(`data: ${JSON.stringify(event)}\n\n`);
      });

      const heartbeat = setInterval(() => {
        send(': ping\n\n');
      }, 25000);
      if (typeof heartbeat.unref === 'function') heartbeat.unref();

      const onAbort = () => runCleanup();
      request.signal.addEventListener('abort', onAbort, { once: true });

      cleanup = () => {
        clearInterval(heartbeat);
        unsub();
        request.signal.removeEventListener('abort', onAbort);
      };

      send(`data: ${JSON.stringify({ type: 'connected', ts: new Date().toISOString() })}\n\n`);
    },
    cancel() {
      runCleanup();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
