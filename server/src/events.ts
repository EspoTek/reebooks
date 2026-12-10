// Live updates: one Server-Sent Events stream per signed-in client, events fanned out per user.
import type { ServerResponse } from 'node:http';
import type { ServerEvent } from './types.ts';

const HEARTBEAT_MS = 25_000;

export interface Hub {
  /** Attach an open SSE response for this user. It is dropped when the connection closes. */
  add(userId: string, res: ServerResponse): void;
  /** Send events to every client of this user. */
  publish(userId: string, events: ServerEvent[]): void;
  /** End every stream (shutdown). */
  closeAll(): void;
}

export function createHub(): Hub {
  const clients = new Map<string, Set<ServerResponse>>();

  const heartbeat = setInterval(() => {
    for (const set of clients.values()) for (const res of set) res.write(': ping\n\n');
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return {
    add(userId, res) {
      let set = clients.get(userId);
      if (set === undefined) clients.set(userId, (set = new Set()));
      set.add(res);
      res.on('close', () => {
        set.delete(res);
        if (set.size === 0 && clients.get(userId) === set) clients.delete(userId);
      });
    },
    publish(userId, events) {
      const set = clients.get(userId);
      if (set === undefined || events.length === 0) return;
      const frame = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
      for (const res of set) res.write(frame);
    },
    closeAll() {
      clearInterval(heartbeat);
      for (const set of clients.values()) for (const res of set) res.end();
      clients.clear();
    },
  };
}
