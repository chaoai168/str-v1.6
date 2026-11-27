import { getRequestUser } from '@/lib/services/auth';
import { subscribeAppEvents } from '@/lib/services/events';

export const dynamic = 'force-dynamic';

export async function GET() {
  const user = await getRequestUser();
  if (!user) {
    return new Response('Unauthorized', { status: 401 });
  }

  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const send = (chunk: string) => {
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          // stream closed
        }
      };

      send(`data: ${JSON.stringify({ type: 'connected', ts: new Date().toISOString() })}\n\n`);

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

      cleanup = () => {
        clearInterval(heartbeat);
        unsub();
      };
    },
    cancel() {
      cleanup?.();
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
