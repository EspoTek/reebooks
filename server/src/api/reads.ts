// Focused reads: one line, the next line to sort, a bucket's lines, Filed by rules, Not sure, history, a rule's
// preview, and GST per quarter.
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { Ctx } from '../context.ts';
import { authOf } from '../auth/guard.ts';
import { transactionDetail } from '../state/views.ts';
import { bucketLines, filedByRules, gstYear, historyByAccount, nextToSort, notSure, rulePreview } from '../state/reads.ts';
import { DateRangeQuery, ErrorSchema, GstQuery, HistoryQuery, IdParam, RulePreviewBody, jsonSchema } from './schemas.ts';

export function readRoutes(app: FastifyInstance, ctx: Ctx): void {
  const error = jsonSchema(ErrorSchema, 'output');
  const params = jsonSchema(IdParam);
  const id = (request: { params: unknown }) => (request.params as { id: string }).id;

  app.get('/api/transactions/:id', {
    config: { auth: 'session' },
    schema: { tags: ['reads'], summary: 'One line with its files and how it got where it is (TransactionDetail)', params, response: { '4xx': error } },
  }, async (request) => transactionDetail(ctx.db, authOf(request).userId, id(request)));

  app.get('/api/bank-accounts/:id/next', {
    config: { auth: 'session' },
    schema: {
      tags: ['reads'],
      summary: 'The line to sort now (NextToSort)',
      description: 'The oldest line of this bank account still to sort, kicked lines after the rest; transaction is null when none is left.',
      params, response: { '4xx': error },
    },
  }, async (request) => nextToSort(ctx.db, authOf(request).userId, id(request)));

  app.get('/api/buckets/:id/lines', {
    config: { auth: 'session' },
    schema: {
      tags: ['reads'],
      summary: 'A bucket\'s lines between two dates, with totals (BucketLines)',
      description: 'Every bank account\'s lines in the bucket, from and to both included, oldest first.',
      params, querystring: jsonSchema(DateRangeQuery), response: { '4xx': error },
    },
  }, async (request) => {
    const q = request.query as z.infer<typeof DateRangeQuery>;
    return bucketLines(ctx.db, authOf(request).userId, id(request), q.from, q.to);
  });

  app.get('/api/filed-by-rules', {
    config: { auth: 'session' },
    schema: { tags: ['reads'], summary: 'What rules filed since the owner last looked, by rule (FiledByRules)', response: { '4xx': error } },
  }, async (request) => filedByRules(ctx.db, authOf(request).userId));

  app.get('/api/not-sure', {
    config: { auth: 'session' },
    schema: { tags: ['reads'], summary: 'The Not sure pile (NotSurePile)', response: { '4xx': error } },
  }, async (request) => notSure(ctx.db, authOf(request).userId));

  app.get('/api/history', {
    config: { auth: 'session' },
    schema: {
      tags: ['reads'],
      summary: 'Ledger history by chart account (HistoryByAccount)',
      querystring: jsonSchema(HistoryQuery), response: { '4xx': error },
    },
  }, async (request) => {
    const q = request.query as z.infer<typeof HistoryQuery>;
    return historyByAccount(ctx.db, authOf(request).userId, q.from, q.to, q.bankAccountId ?? null);
  });

  app.post('/api/rules/preview', {
    config: { auth: 'session' },
    schema: {
      tags: ['reads'],
      summary: 'What a rule would file if it were saved now (RulePreview)',
      description: 'Changes nothing. Counts the lines still to sort that this rule would be the first match for, with the other live rules in place.',
      body: jsonSchema(RulePreviewBody), response: { '4xx': error },
    },
  }, async (request) => {
    const b = request.body as z.infer<typeof RulePreviewBody>;
    return rulePreview(ctx.db, authOf(request).userId, { terms: b.terms, direction: b.direction, bankAccountId: b.bankAccountId }, b.ruleId);
  });

  app.get('/api/gst', {
    config: { auth: 'session' },
    schema: {
      tags: ['reads'],
      summary: 'GST per quarter of one financial year (GstYear)',
      description: 'Across every bank account, from sorted and history lines. Each quarter says how many of its lines are still to sort or Not sure, and so are not in its totals.',
      querystring: jsonSchema(GstQuery), response: { '4xx': error },
    },
  }, async (request) => gstYear(ctx.db, authOf(request).userId, Number((request.query as z.infer<typeof GstQuery>).year)));
}
