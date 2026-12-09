// Preview the extension UI in a normal browser with a stubbed `chrome` API and synthetic data.
// Usage: node tools/extension-preview/server.mjs [port]  →  http://localhost:4319/?portal=ready
// Never talks to HSG. Query: portal=ready|login|loading|none, empty=1 (fresh profile).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..', '..', 'extension-app');
const port = Number(process.argv[2]) || 4319;
const types = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const preview = path.startsWith('/__preview/');
  const rel = normalize(preview ? path.slice('/__preview/'.length) : (path === '/' ? 'index.html' : path.slice(1)));
  if (rel.startsWith('..')) return res.writeHead(403).end();
  try {
    let body = await readFile(join(preview ? here : app, rel));
    if (!preview && rel === 'index.html') {
      body = String(body).replace('<script type="module" src="views.mjs">',
        '<script type="module" src="/__preview/chrome-stub.mjs"></script>\n  <script type="module" src="views.mjs">');
    }
    res.writeHead(200, { 'content-type': types[extname(rel)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, () => console.log(`Extension preview: http://localhost:${port}/?portal=ready`));
