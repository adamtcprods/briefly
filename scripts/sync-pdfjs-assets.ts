import { cp, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const dist = dirname(Bun.resolveSync('pdfjs-dist/package.json', import.meta.dir));
const output = join(import.meta.dir, '..', 'public', 'pdfjs');

await mkdir(output, { recursive: true });
await Promise.all([
  cp(join(dist, 'build', 'pdf.worker.min.mjs'), join(output, 'pdf.worker.min.mjs')),
  cp(join(dist, 'wasm'), join(output, 'wasm'), { recursive: true }),
]);
