/** Runs only as a resource-limited subprocess. Never renders external PDFs. */
import { createRequire } from 'node:module';
import { inflateSync, gunzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream } = require('pdf-lib');

const [maxInputBytes, maxXmlBytes] = process.argv.slice(2).map(Number);
const decoder = new TextDecoder();
console.warn = () => {};

function readXml(data) {
  if (data.length > maxXmlBytes) return null;
  if (decoder.decode(data).trimStart().startsWith('<')) return data;
  for (const decode of [inflateSync, gunzipSync]) {
    try {
      const bytes = decode(data, { maxOutputLength: maxXmlBytes });
      if (decoder.decode(bytes).trimStart().startsWith('<')) return bytes;
    } catch { /* The other encodings are tried within the same byte limit. */ }
  }
  return null;
}

async function extractInvoiceXml(pdf) {
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false });
  const names = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  const files = names?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);
  const entries = files?.lookupMaybe(PDFName.of('Names'), PDFArray);
  if (!entries) return;
  if (entries.size() > 128) {
    process.exitCode = 2;
    return;
  }
  for (let index = 0; index < entries.size(); index += 2) {
    const name = entries.lookup(index).decodeText().toLowerCase();
    if (!/zugferd|factur|xrechnung|\.xml$/.test(name)) continue;
    const file = entries.lookup(index + 1, PDFDict);
    const stream = file.lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F'), PDFStream);
    const xml = readXml(stream.getContents());
    if (xml) {
      process.stdout.write(xml);
      return;
    }
  }
}

try {
  if (![maxInputBytes, maxXmlBytes].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error();
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > maxInputBytes) throw new Error();
    chunks.push(chunk);
  }
  await extractInvoiceXml(Buffer.concat(chunks, length));
} catch {
  process.exitCode = 1;
}
