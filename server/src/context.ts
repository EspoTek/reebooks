// Everything a request handler needs, built once at boot (or by a test).
import type { Config } from './config.ts';
import type { DB } from './db.ts';
import type { Hub } from './events.ts';

export interface Ctx {
  db: DB;
  config: Config;
  hub: Hub;
  /** The web app's directory, served at /. */
  webDir: string;
  /** How the server reaches bank feeds: the global fetch, or a test's stand-in. */
  fetch: typeof fetch;
  /** The server's version, from server/package.json. */
  version: string;
}
