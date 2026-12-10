// Reading a multipart upload: every file and every field, in the order sent.
import type { FastifyRequest } from 'fastify';
import { HttpError } from '../http/errors.ts';

export interface UploadedFile {
  /** The form field the file came in. */
  field: string;
  filename: string;
  contentType: string;
  data: Buffer;
}

/** Every file and field of a multipart request. A file over the size limit is a 413 (thrown by @fastify/multipart). */
export async function readUpload(request: FastifyRequest): Promise<{ files: UploadedFile[]; fields: Map<string, string> }> {
  if (!request.isMultipart()) throw new HttpError(400, 'Send the file as multipart/form-data.');
  const files: UploadedFile[] = [];
  const fields = new Map<string, string>();
  for await (const part of request.parts()) {
    if (part.type === 'file') {
      files.push({ field: part.fieldname, filename: part.filename, contentType: part.mimetype, data: await part.toBuffer() });
    } else {
      if (typeof part.value !== 'string') throw new HttpError(400, `The field ${part.fieldname} must be text.`);
      fields.set(part.fieldname, part.value);
    }
  }
  return { files, fields };
}

/** The one file a request must carry, in the field "file". */
export function oneFile(files: UploadedFile[]): UploadedFile {
  const named = files.filter((f) => f.field === 'file');
  if (named.length !== 1 || files.length !== 1) throw new HttpError(400, 'Send exactly one file, in the form field "file".');
  return named[0]!;
}
