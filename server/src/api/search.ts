// GET /api/search: find the owner's lines in any state, for the app's Search transactions screen.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.ts';
import { authOf } from '../auth/guard.ts';
import { searchTransactions } from '../state/search.ts';
import { ErrorSchema, jsonSchema } from './schemas.ts';

const SearchQuery = z.strictObject({
  q: z.string().max(500).describe('The words to find, separated by spaces: at least 2 characters and at most 20 words.'),
});

export function searchRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.get('/api/search', {
    config: { auth: 'session' },
    schema: {
      tags: ['reads'],
      summary: 'Search the owner\'s lines (TransactionSearch)',
      description: 'Lines of every bank account in any state (to sort, sorted, Not sure, history) where every word matches, ignoring case, '
        + 'the bank\'s text, the note, the Not sure question, or the code or name of the account the line is coded to; a word shaped like an '
        + 'amount (131.85, -$1,234.56, +50) also matches that exact amount, money out only with a leading -, money in only with +. '
        + 'Newest first, at most 100, with hasMore when more match. 400 when q is shorter than 2 characters or has more than 20 words.',
      querystring: jsonSchema(SearchQuery),
      response: { '4xx': jsonSchema(ErrorSchema, 'output') },
    },
  }, async (request) => searchTransactions(ctx.db, authOf(request).userId, (request.query as z.infer<typeof SearchQuery>).q));
}
