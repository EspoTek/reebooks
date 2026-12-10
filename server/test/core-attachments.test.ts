// Files on a line: upload, open or download, delete and undo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, commbankCsv, upload, world } from './core-helpers.ts';
import type { TransactionDetail } from '../src/types.ts';

test('files of any type attach to a line, open or download, and a delete can be undone', async () => {
  const w = await world();
  await w.importCsv(commbankCsv(10_000, [['2026-08-01', -4400, 'OFFICEWORKS 0123 EXAMPLEVILLE']]));
  const id = w.lineId('OFFICEWORKS 0123 EXAMPLEVILLE');
  const res = await upload(w.t, w.cookie, `/api/transactions/${id}/attachments`, [
    { field: 'files', filename: 'receipt.pdf', type: 'application/pdf', body: Buffer.from('%PDF-1.4 invented') },
    { field: 'files', filename: 'invoice «2».xlsx', type: 'application/vnd.ms-excel', body: Buffer.from('cells') },
  ]);
  assert.equal(res.statusCode, 200, res.body);
  const [pdf, sheet] = res.json() as { id: string; opens: boolean; size: number }[];
  assert.deepEqual([pdf!.opens, sheet!.opens, pdf!.size], [true, false, 17]);

  const open = await call(w.t, w.cookie, 'GET', `/api/attachments/${pdf!.id}`);
  assert.equal(open.headers['content-type'], 'application/pdf');
  assert.match(String(open.headers['content-disposition']), /^inline; filename="receipt.pdf"/);
  assert.equal(open.body, '%PDF-1.4 invented');
  const down = await call(w.t, w.cookie, 'GET', `/api/attachments/${sheet!.id}`);
  assert.equal(down.headers['content-type'], 'application/octet-stream');
  assert.match(String(down.headers['content-disposition']), /^attachment; filename="invoice _2_.xlsx"; filename\*=UTF-8''invoice%20%C2%AB2%C2%BB.xlsx/);

  const detail = async () => (await call(w.t, w.cookie, 'GET', `/api/transactions/${id}`)).json() as TransactionDetail;
  assert.equal((await detail()).attachmentCount, 2);
  await w.act('Removed receipt', { type: 'deleteAttachment', attachmentId: pdf!.id });
  assert.deepEqual((await detail()).attachments.map((a) => a.name), ['invoice «2».xlsx']);
  assert.equal((await call(w.t, w.cookie, 'GET', `/api/attachments/${pdf!.id}`)).statusCode, 404);
  await w.undo();
  assert.equal((await detail()).attachments.length, 2);
  assert.equal((await call(w.t, w.cookie, 'GET', `/api/attachments/${pdf!.id}`)).body, '%PDF-1.4 invented');
});

test('a file over 25 MB is refused', async () => {
  const w = await world();
  await w.importCsv(commbankCsv(10_000, [['2026-08-01', -4400, 'OFFICEWORKS 0123 EXAMPLEVILLE']]));
  const res = await upload(w.t, w.cookie, `/api/transactions/${w.lineId('OFFICEWORKS 0123 EXAMPLEVILLE')}/attachments`, [
    { field: 'f', filename: 'big.bin', type: 'application/octet-stream', body: Buffer.alloc(25 * 1024 * 1024 + 1) },
  ]);
  assert.equal(res.statusCode, 413, res.body);
  assert.equal(w.t.db.prepare('SELECT COUNT(*) AS n FROM attachments').get()!['n'], 0);
});
