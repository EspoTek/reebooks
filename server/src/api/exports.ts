// The export for the accountant's Xero.
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { Ctx } from '../context.ts';
import { authOf } from '../auth/guard.ts';
import { exportForXero } from '../exporting.ts';
import { ErrorSchema, ExportBody, jsonSchema } from './schemas.ts';

export function exportRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.post('/api/exports', {
    config: { auth: 'session' },
    schema: {
      tags: ['export'],
      summary: 'Export one bank account\'s sorted lines for Xero (ExportResult)',
      description: 'From and to both included. 409 while any line in the range is still to sort, saying how many and the oldest date. History lines are left out and counted. Each export is logged.',
      body: jsonSchema(ExportBody), response: { '4xx': jsonSchema(ErrorSchema, 'output') },
    },
  }, async (request) => {
    const b = request.body as z.infer<typeof ExportBody>;
    return exportForXero(ctx.db, authOf(request).userId, b.bankAccountId, b.from, b.to);
  });
}
