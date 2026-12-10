// GET /api/search: find the owner's lines in any state, for the app's Search transactions screen.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.ts';
import { authOf } from '../auth/guard.ts';
import { parseSearch, searchTransactions } from '../state/search.ts';
import { ErrorSchema, jsonSchema } from './schemas.ts';

// Every parameter is plain text here; parseSearch checks each one and refuses with the sentence the app shows.
const SearchQuery = z.strictObject({
  description: z.string().optional().describe('Words that must all be in the bank\'s description, in any order: 2 to 200 characters and at most 20 words.'),
  minAmount: z.string().optional().describe('The smallest amount, money in or out, in whole cents (digits only, at most 13).'),
  maxAmount: z.string().optional().describe('The largest amount, money in or out, in whole cents. An exact amount sends the same value as minAmount and maxAmount.'),
  direction: z.string().optional().describe('"out" for money out only, "in" for money in only; left out for either.'),
  from: z.string().optional().describe('The first day, YYYY-MM-DD, included.'),
  to: z.string().optional().describe('The last day, YYYY-MM-DD, included.'),
  accountId: z.string().optional().describe('A chart account of the owner\'s: lines filed under it and history lines coded to it.'),
  note: z.string().optional().describe('Words that must all be in the line\'s note or Not sure question: 2 to 200 characters and at most 20 words.'),
  bankAccountId: z.string().optional().describe('One of the owner\'s bank accounts.'),
});

export function searchRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.get('/api/search', {
    config: { auth: 'session' },
    schema: {
      tags: ['reads'],
      summary: 'Search the owner\'s lines (TransactionSearch)',
      description: 'Lines of every bank account in any state (to sort, sorted, Not sure, history) that match every filter given, each against '
        + 'its own field only: words in the bank\'s text, the amount\'s size in cents (either direction unless direction is given), the day, '
        + 'the account the line is coded to, words in the note or Not sure question, and the bank account. Text matches ignore case. '
        + 'Newest first, at most 100, with hasMore when more match. 400 with a sentence when no filter is given or one is not valid.',
      querystring: jsonSchema(SearchQuery),
      response: { '4xx': jsonSchema(ErrorSchema, 'output') },
    },
  }, async (request) => searchTransactions(ctx.db, authOf(request).userId, parseSearch(request.query as z.infer<typeof SearchQuery>)));
}
