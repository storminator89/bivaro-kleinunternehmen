import { execFile } from 'node:child_process';
import path from 'node:path';
import { MAX_INVOICE_UPLOAD_BYTES, MAX_XML_INPUT_BYTES, RequestBodyLimitError } from '@/lib/resource-limits';

/** pdf-lib decodes object and cross-reference streams before exposing attachments. */
export async function extractEmbeddedEInvoiceXml(pdf: Buffer): Promise<string | null> {
  if (pdf.byteLength > MAX_INVOICE_UPLOAD_BYTES) throw new RequestBodyLimitError('PDF ist zu groß');
  if (process.platform !== 'linux') throw new Error('Die sichere PDF-Anhangsextraktion benötigt Linux und prlimit.');

  const worker = path.resolve('scripts/foreign-pdf/extract-invoice-xml.mjs');
  const readablePaths = [worker, ...['pdf-lib', '@pdf-lib', 'pako', 'tslib'].map(name => path.resolve('node_modules', name))];
  return new Promise((resolve, reject) => {
    let inputFailed = false;
    const child = execFile('/usr/bin/prlimit', [
      '--as=1073741824:1073741824', '--cpu=8:8', '--nofile=64:64', '--core=0:0', '--',
      process.execPath, '--jitless', '--max-old-space-size=160', '--v8-pool-size=1', '--disable-wasm-trap-handler',
      '--disallow-code-generation-from-strings', '--permission', ...readablePaths.map(file => `--allow-fs-read=${file}`),
      worker, String(MAX_INVOICE_UPLOAD_BYTES), String(MAX_XML_INPUT_BYTES),
    ], {
      env: { LANG: 'C', NODE_ENV: 'production', UV_THREADPOOL_SIZE: '1' },
      encoding: 'buffer', maxBuffer: MAX_XML_INPUT_BYTES, timeout: 10_000, killSignal: 'SIGKILL',
    }, (error, stdout) => {
      if (error?.code === 2) reject(new RequestBodyLimitError('Zu viele PDF-Anhänge'));
      else if (error || inputFailed) reject(new Error('PDF-Anhänge konnten nicht sicher gelesen werden.'));
      else resolve(stdout.length ? new TextDecoder().decode(stdout) : null);
    });
    child.stdin!.on('error', () => { inputFailed = true; });
    child.stdin!.end(pdf);
  });
}
