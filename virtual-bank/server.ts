// The virtual bank: serves Up's API from a scenario so reebooks can be pointed at it exactly as it will later be
// pointed at Up, with the base URL and the token as the only difference.
//
//   node --experimental-strip-types virtual-bank/server.ts --port 8123 --scenario virtual-bank/scenarios/shop.json [--drip 5]
//
// The clock stands still until moved:
//   GET  /control/status                      where the clock is, what comes next, how many transactions show
//   POST /control/step                        move to the next moment something happens
//   POST /control/advance?to=<date-time>      move forward to a moment (URL-encode the "+" of the offset as %2B)
// --drip <seconds> also steps on a timer, for a live demo.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { advanceTo, clockStatus, handleApi, newBank, step, type Bank, type Reply } from './api.ts';
import { loadScenario, type Scenario } from './scenario.ts';

const API_ROOT = '/api/v1';
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([+-]\d{2}:\d{2})$/;

export interface RunningBank {
  /** The API root to give reebooks, like Up's https://api.up.com.au/api/v1. */
  baseUrl: string;
  token: string;
  /** Where the /control/ endpoints are. */
  controlUrl: string;
  bank: Bank;
  close(): Promise<void>;
}

/** Start the bank on 127.0.0.1. Port 0 picks a free port. */
export async function startVirtualBank(opts: { scenario: Scenario; port: number }): Promise<RunningBank> {
  const bank = newBank(opts.scenario, '');
  const server = createServer((req, res) => respond(bank, req, res));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  bank.baseUrl = `${origin}${API_ROOT}`;
  return {
    baseUrl: bank.baseUrl,
    token: opts.scenario.token,
    controlUrl: `${origin}/control`,
    bank,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e === undefined ? resolve() : reject(e)))),
  };
}

function respond(bank: Bank, req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const method = req.method ?? 'GET';
  let reply: Reply;
  if (url.pathname === API_ROOT || url.pathname.startsWith(`${API_ROOT}/`)) {
    reply = handleApi(bank, method, url.pathname.slice(API_ROOT.length), url.searchParams, req.headers.authorization);
  } else if (url.pathname.startsWith('/control/')) {
    reply = control(bank, method, url);
  } else {
    reply = { status: 404, body: { errors: [{ status: '404', title: 'Not Found', detail: `The virtual bank serves Up's API under ${API_ROOT} and its clock under /control/.` }] } };
  }
  res.writeHead(reply.status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(reply.body));
}

function control(bank: Bank, method: string, url: URL): Reply {
  const path = url.pathname;
  if (method === 'GET' && path === '/control/status') return { status: 200, body: clockStatus(bank) };
  if (method === 'POST' && path === '/control/step') {
    if (!step(bank)) return { status: 409, body: { error: `The scenario has nothing left after ${bank.now}.`, ...clockStatus(bank) } };
    return { status: 200, body: clockStatus(bank) };
  }
  if (method === 'POST' && path === '/control/advance') {
    const to = url.searchParams.get('to');
    if (to === null || !DATE_TIME.test(to)) {
      return { status: 400, body: { error: `"to" has to be a date-time with an offset, like 2026-10-05T09:00:00+11:00 (send the "+" as %2B); got ${JSON.stringify(to)}.` } };
    }
    try {
      advanceTo(bank, to);
    } catch (e) {
      if (e instanceof RangeError) return { status: 400, body: { error: e.message } };
      throw e;
    }
    return { status: 200, body: clockStatus(bank) };
  }
  return { status: 404, body: { error: `No control endpoint ${method} ${path}.` } };
}

// ------------------------------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { port: { type: 'string' }, scenario: { type: 'string' }, drip: { type: 'string' } } });
  if (values.port === undefined || values.scenario === undefined) {
    throw new Error('usage: node --experimental-strip-types virtual-bank/server.ts --port <n> --scenario <file> [--drip <seconds>]');
  }
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port ${values.port} is not a port number.`);
  const scenario = loadScenario(values.scenario);
  const running = await startVirtualBank({ scenario, port });
  const show = (prefix: string) => {
    const s = clockStatus(running.bank);
    console.log(`${prefix} clock ${s.now}: ${s.visible} transactions showing (${s.held} held, ${s.settled} settled); next moment ${s.next ?? 'none, the script has ended'}`);
  };
  console.log(`Virtual bank serving ${scenario.transactions.length} scripted transactions for "${scenario.account.displayName}".`);
  console.log(`  base URL  ${running.baseUrl}`);
  console.log(`  token     ${running.token}`);
  console.log(`  clock     ${running.controlUrl}/status, POST ${running.controlUrl}/step, POST ${running.controlUrl}/advance?to=<date-time>`);
  show('Start:');

  if (values.drip !== undefined) {
    const seconds = Number(values.drip);
    if (!(seconds > 0)) throw new Error(`--drip ${values.drip} is not a number of seconds above 0.`);
    console.log(`Stepping the clock every ${seconds} s.`);
    const timer = setInterval(() => {
      if (step(running.bank)) {
        show('Step:');
      } else {
        console.log('The scenario has ended, so the clock stops here.');
        clearInterval(timer);
      }
    }, seconds * 1000);
  }
}

if (import.meta.main) await main();
