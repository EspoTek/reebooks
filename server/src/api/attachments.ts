// Files attached to a transaction: any type, any number, 25 MB each. Uploading is not an undo step (the file is
// there until deleted); deleting is the undoable action deleteAttachment, which keeps the file so undo can bring it back.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { Ctx } from '../context.ts';
import { filesDir } from '../config.ts';
import { tx } from '../db.ts';
import { newId } from '../crypto.ts';
import type { AttachmentView } from '../types.ts';
import { authOf } from '../auth/guard.ts';
import { HttpError, notFound } from '../http/errors.ts';
import { OPENS_IN_BROWSER, attachmentView, countsEvent, ownTransactionRow, type AttachmentRow } from '../state/views.ts';
import { DownloadQuery, ErrorSchema, IdParam, jsonSchema } from './schemas.ts';
import { readUpload } from './uploads.ts';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** A Content-Disposition header that keeps any filename (ported from reemail). */
export function disposition(kind: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  const exact = encodeURIComponent(filename).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${exact}`;
}

export function attachmentRoutes(app: FastifyInstance, ctx: Ctx): void {
  const error = jsonSchema(ErrorSchema, 'output');
  const params = jsonSchema(IdParam);

  app.post('/api/transactions/:id/attachments', {
    config: { auth: 'session' },
    schema: {
      tags: ['attachments'],
      summary: 'Attach files to a line (AttachmentView[])',
      description: 'multipart/form-data with one or more files, any field names, any types, at most 25 MB each (413 over that). Refused (400) on a history line, which is read-only.',
      params, response: { '4xx': error },
    },
  }, async (request): Promise<AttachmentView[]> => {
    const { userId } = authOf(request);
    const transactionId = (request.params as { id: string }).id;
    const t = ownTransactionRow(ctx.db, userId, transactionId);
    if (t.status === 'history') throw new HttpError(400, 'This line is ledger history, which is read-only, so files cannot be attached to it.');
    const { files, fields } = await readUpload(request);
    if (fields.size > 0) throw new HttpError(400, `Send only files; ${[...fields.keys()].join(', ')} is not one.`);
    if (files.length === 0) throw new HttpError(400, 'There was no file in the upload.');
    if (files.some((f) => f.filename.trim() === '')) throw new HttpError(400, 'Every file needs a name.');
    const now = Date.now();
    const rows: AttachmentRow[] = files.map((f) => ({
      id: newId(), user_id: userId, transaction_id: transactionId, name: f.filename,
      content_type: f.contentType, size: f.data.length, created_at: now, deleted_at: null,
    }));
    // The files are written first: a row is never without its file.
    rows.forEach((r, i) => writeFileSync(join(filesDir(ctx.config.dataDir), r.id), files[i]!.data, { flag: 'wx' }));
    tx(ctx.db, () => {
      for (const r of rows) {
        ctx.db.prepare(`INSERT INTO attachments (id, user_id, transaction_id, name, content_type, size, created_at, deleted_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`).run(r.id, r.user_id, r.transaction_id, r.name, r.content_type, r.size, r.created_at);
      }
    });
    ctx.hub.publish(userId, [countsEvent(ctx.db, userId), { type: 'transactions', ids: [transactionId] }]);
    return rows.map(attachmentView);
  });

  app.get('/api/attachments/:id', {
    config: { auth: 'session' },
    schema: {
      tags: ['attachments'],
      summary: 'One attached file',
      description: 'The file itself. PDFs, PNG, JPEG, GIF and WebP images and plain text open in the browser unless ?download=1; anything else downloads.',
      params, querystring: jsonSchema(DownloadQuery), response: { '4xx': error },
    },
  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { download } = request.query as z.infer<typeof DownloadQuery>;
    const row = ctx.db.prepare('SELECT * FROM attachments WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(id, authOf(request).userId) as AttachmentRow | undefined;
    if (row === undefined) throw notFound('file', id);
    const inline = download === undefined ? OPENS_IN_BROWSER.get(row.content_type.toLowerCase()) : undefined;
    reply.header('x-content-type-options', 'nosniff');
    if (inline === undefined) {
      reply.header('content-type', 'application/octet-stream');
      reply.header('content-disposition', disposition('attachment', row.name));
    } else {
      reply.header('content-type', inline.type);
      reply.header('content-disposition', disposition('inline', row.name));
      if (inline.sandbox) reply.header('content-security-policy', 'sandbox');
    }
    return reply.send(readFileSync(join(filesDir(ctx.config.dataDir), row.id)));
  });
}
