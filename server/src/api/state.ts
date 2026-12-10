// The app's start, live events, sorting actions, undo and redo.
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../context.ts';
import type { Action, StateSnapshot } from '../types.ts';
import { authOf } from '../auth/guard.ts';
import { userView } from '../auth/routes.ts';
import { applyActions, redo, undo, type Place } from '../state/actions.ts';
import { bankAccounts, buckets, chart, counts, redoLabel, rules, undoLabel } from '../state/views.ts';
import { ActionsBody, ErrorSchema, jsonSchema } from './schemas.ts';

export function stateRoutes(app: FastifyInstance, ctx: Ctx): void {
  const error = jsonSchema(ErrorSchema, 'output');
  const changes = 'Answers { events }: the same ServerEvents every client of this owner receives on GET /api/events.';

  app.get('/api/state', {
    config: { auth: 'session' },
    schema: {
      tags: ['state'],
      summary: 'Everything the app needs to start (StateSnapshot)',
      description: 'The owner, bank accounts with how many lines each has to sort, buckets (one per chart account used) with their line counts, the chart, the live rules, the counts that answer "what now", and the undo and redo labels. Lines themselves come from the focused reads.',
    },
  }, async (request): Promise<StateSnapshot> => {
    const { userId } = authOf(request);
    return {
      user: userView(ctx.db, userId),
      bankAccounts: bankAccounts(ctx.db, userId),
      buckets: buckets(ctx.db, userId),
      chart: chart(ctx.db, userId),
      rules: rules(ctx.db, userId),
      counts: counts(ctx.db, userId),
      undoLabel: undoLabel(ctx.db, userId),
      redoLabel: redoLabel(ctx.db, userId),
      serverTime: Date.now(),
    };
  });

  app.get('/api/events', {
    config: { auth: 'session' },
    schema: {
      tags: ['state'],
      summary: 'Live updates (Server-Sent Events)',
      description: 'One "data:" line of JSON per ServerEvent, for every change made by any client, import or feed sync. The first event is always { type: "resync" }: fetch GET /api/state then, and again whenever another resync arrives. A comment line is sent every 25 seconds to keep the connection open.',
      produces: ['text/event-stream'],
    },
  }, async (request, reply) => {
    const { userId } = authOf(request);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(`retry: 3000\n\ndata: ${JSON.stringify({ type: 'resync' })}\n\n`);
    ctx.hub.add(userId, res);
  });

  app.post('/api/actions', {
    config: { auth: 'session' },
    schema: {
      tags: ['state'],
      summary: 'Sort: apply actions as one undo step',
      description: `All actions run in one transaction and become one undo step labelled with "label", stored with "place". It empties the redo list. Actions on a history line are refused (400). ${changes}`,
      body: jsonSchema(ActionsBody),
      response: { '4xx': error },
    },
  }, async (request) => {
    const body = request.body as { label: string; place: Place; actions: Action[] };
    return applyActions(ctx.db, ctx.hub, authOf(request).userId, body.label, body.place, body.actions);
  });

  app.post('/api/undo', {
    config: { auth: 'session' },
    schema: {
      tags: ['state'],
      summary: 'Undo the latest step',
      description: 'Puts back what the latest step changed, except what has changed again since, and puts the step on the redo list. Answers UndoResult. 409 when there is nothing to undo, or when the step can never be taken back because an import has since filed lines by a rule the step made: that step then leaves the undo list and the sentence says so.',
      response: { '4xx': error },
    },
  }, async (request) => undo(ctx.db, ctx.hub, authOf(request).userId));

  app.post('/api/redo', {
    config: { auth: 'session' },
    schema: {
      tags: ['state'],
      summary: 'Redo the latest undone step',
      description: 'Does again what the latest undo took back, except what has changed again since, and puts the step back on the undo list. Answers RedoResult. 409 when there is nothing to redo, or when the step would put back the bucket of an account that a rule has filed lines under since, as statements came in (making it a bucket of its own): that step then leaves the redo list and the sentence says so.',
      response: { '4xx': error },
    },
  }, async (request) => redo(ctx.db, ctx.hub, authOf(request).userId));
}
