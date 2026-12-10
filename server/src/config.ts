// Server configuration. Every key is required: a server that is not fully configured must not start.
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

export interface Config {
  /** Directory for the SQLite database and the files attached to transactions (<dataDir>/files). */
  dataDir: string;
  /** 32 random bytes (base64). Encrypts bank feed tokens at rest. Losing it means connecting every feed again. */
  secretKey: Buffer;
  /** Address to bind, e.g. 127.0.0.1 behind a reverse proxy or `tailscale serve`. */
  host: string;
  port: number;
  /** The URL the owner uses to reach this server, e.g. http://localhost:8401. No trailing slash. */
  publicUrl: string;
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') throw new Error(`reebooks: environment variable ${name} is required`);
  return value.trim();
}

export function loadConfig(): Config {
  const secretKey = Buffer.from(required('REEBOOKS_SECRET_KEY'), 'base64');
  if (secretKey.length !== 32) throw new Error('reebooks: REEBOOKS_SECRET_KEY must be 32 bytes, base64 encoded (openssl rand -base64 32)');
  const port = Number(required('REEBOOKS_PORT'));
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('reebooks: REEBOOKS_PORT must be a port number');
  const publicUrl = required('REEBOOKS_PUBLIC_URL');
  if (!/^https?:\/\/[^/]+$/.test(publicUrl)) throw new Error('reebooks: REEBOOKS_PUBLIC_URL must be like https://host (no path, no trailing slash)');
  const dataDir = resolve(required('REEBOOKS_DATA_DIR'));
  mkdirSync(filesDir(dataDir), { recursive: true });
  return { dataDir, secretKey, host: required('REEBOOKS_HOST'), port, publicUrl };
}

/** Where the files attached to transactions are kept, one per attachment, named by its id. */
export function filesDir(dataDir: string): string {
  return resolve(dataDir, 'files');
}
