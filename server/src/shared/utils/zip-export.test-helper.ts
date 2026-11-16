import { Writable } from 'node:stream';
import { writeZip, type ZipPlan } from './zip-export';

/** Buffer only tiny test fixtures; production consumers always stream to a sink. */
export async function bufferZip(plan: ZipPlan): Promise<{ buffer: Buffer; filename: string }> {
  const chunks: Buffer[] = [];
  await writeZip(plan, new Writable({ write(chunk: Buffer, _encoding, callback) { chunks.push(chunk); callback(); } }));
  return { filename: plan.filename, buffer: Buffer.concat(chunks) };
}
