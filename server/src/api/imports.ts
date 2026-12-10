// Imports: the chart, a CSV statement into one bank account, and the ledger (a dry run, then the import, which can be
// removed again).
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../context.ts';
import type { LedgerMappingChoice } from '../types.ts';
import { authOf } from '../auth/guard.ts';
import { HttpError } from '../http/errors.ts';
import { importChart, importCsv, importLedger, importLog, previewLedger, removeLedgerImport } from '../imports/files.ts';
import { CsvErrorSchema, ErrorSchema, IdParam, LedgerMapping, jsonSchema } from './schemas.ts';
import { oneFile, readUpload } from './uploads.ts';

export function importRoutes(app: FastifyInstance, ctx: Ctx): void {
  const error = jsonSchema(ErrorSchema, 'output');
  const params = jsonSchema(IdParam);
  const upload = 'multipart/form-data with the file in the field "file".';

  app.post('/api/imports/chart', {
    config: { auth: 'session' },
    schema: {
      tags: ['imports'],
      summary: 'Bring in the chart of accounts from Xero\'s chart CSV (ChartImportResult)',
      description: `${upload} Accounts are matched by name: added, updated, and removed when they are no longer in the file. 409 (nothing changed) when that would remove an account a bucket, a rule or a history line points at. 422 when the file is not Xero's chart CSV.`,
      response: { '4xx': error },
    },
  }, async (request) => {
    const file = oneFile((await readUpload(request)).files);
    return importChart(ctx.db, ctx.hub, authOf(request).userId, file.data.toString('utf8'), file.filename);
  });

  app.post('/api/bank-accounts/:id/imports/csv', {
    config: { auth: 'session' },
    schema: {
      tags: ['imports'],
      summary: 'Bring a CommBank CSV statement into a bank account (CsvImportResult)',
      description: `${upload} Lines on or before the account's ledger history ends are left out; lines the account holds already are recognised; the rest are added and run through the rules. 409 with a sentence when the file would leave a gap or contradicts lines held, or when the account takes a feed. 422 when the file is not a CommBank CSV statement.`,
      params, response: { '4xx': jsonSchema(CsvErrorSchema, 'output') },
    },
  }, async (request) => {
    const file = oneFile((await readUpload(request)).files);
    return importCsv(ctx.db, ctx.hub, authOf(request).userId, (request.params as { id: string }).id, file.data.toString('utf8'), file.filename);
  });

  app.post('/api/imports/ledger/preview', {
    config: { auth: 'session' },
    schema: {
      tags: ['imports'],
      summary: 'What a Xero Account Transactions report (xlsx) holds (LedgerPreview)',
      description: `${upload} Stores nothing. 409 until the chart is in; 422 when the file is not the report or codes lines to accounts missing from the chart.`,
      response: { '4xx': error },
    },
  }, async (request) => {
    const file = oneFile((await readUpload(request)).files);
    return previewLedger(ctx.db, authOf(request).userId, file.data, file.filename);
  });

  app.post('/api/imports/ledger', {
    config: { auth: 'session' },
    schema: {
      tags: ['imports'],
      summary: 'Bring a ledger in as read-only history (LedgerImportResult)',
      description: `${upload} Also the field "mapping": JSON of { [ledger bank account name]: LedgerMappingChoice } naming every bank account in the ledger. 409 when a target account already holds lines inside the ledger's period.`,
      response: { '4xx': error },
    },
  }, async (request) => {
    const { files, fields } = await readUpload(request);
    const file = oneFile(files);
    const raw = fields.get('mapping');
    if (raw === undefined) throw new HttpError(400, 'Send the field "mapping" saying what to do with each of the ledger\'s bank accounts.');
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (err) {
      if (err instanceof SyntaxError) throw new HttpError(400, `The field "mapping" is not JSON: ${err.message}.`);
      throw err;
    }
    const parsed = LedgerMapping.safeParse(json);
    if (!parsed.success) throw new HttpError(400, `The field "mapping" is not valid: ${parsed.error.message}`);
    return importLedger(ctx.db, ctx.hub, authOf(request).userId, file.data, file.filename, parsed.data as Record<string, LedgerMappingChoice>);
  });

  app.get('/api/imports', {
    config: { auth: 'session' },
    schema: { tags: ['imports'], summary: 'What has been imported, newest first (ImportView[])', response: { '4xx': error } },
  }, async (request) => importLog(ctx.db, authOf(request).userId));

  app.delete('/api/imports/:id', {
    config: { auth: 'session' },
    schema: {
      tags: ['imports'],
      summary: 'Remove a ledger import',
      description: 'Its history lines are deleted and the bank account\'s history end is worked out again, so a bigger file can replace it. Only ledger imports can be removed.',
      params, response: { '4xx': error },
    },
  }, async (request) => {
    removeLedgerImport(ctx.db, ctx.hub, authOf(request).userId, (request.params as { id: string }).id);
    return { ok: true };
  });
}
