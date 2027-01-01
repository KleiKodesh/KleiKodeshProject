// The installer mockup's server: `node Build/installer-mockup/serve.js`, then http://127.0.0.1:5199
// No packages needed. Saving a file here (or a picture of the real installer) updates the open page.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 5199;
const INSTALLER = path.join(__dirname, '..', 'installer-rs');
const SITES = path.join(__dirname, '../../KleiKodeshVsto/WebSitesTaskPane/WebSitesTaskPane/WebSitesWhitelist.json');

// Address prefix -> folder or file. The mockup reads the real installer's own pictures and data.
const ROUTES = [
  ['/installer/images/', path.join(INSTALLER, 'images')],
  ['/installer/assets/', path.join(INSTALLER, 'assets')],
  ['/data/notes.json', path.join(INSTALLER, 'tests', 'shot-notes.json')],
  ['/data/sites.json', SITES],
  ['/', __dirname],
];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

function resolve(url) {
  for (const [prefix, target] of ROUTES) {
    if (!prefix.endsWith('/')) {
      if (url === prefix) return target;
    } else if (url.startsWith(prefix)) {
      const file = path.join(target, url.slice(prefix.length) || 'index.html');
      return file.startsWith(target + path.sep) ? file : null;
    }
  }
  return null;
}

const pages = new Set();

http.createServer((req, res) => {
  let url;
  try {
    url = decodeURIComponent(req.url.split('?')[0]);
    if (url.includes('\0')) throw new Error('bad path');
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    res.write('retry: 500\n\n');
    pages.add(res);
    req.on('close', () => pages.delete(res));
    return;
  }
  const file = resolve(url);
  if (!file) {
    res.writeHead(404).end('Not found');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(PORT, '127.0.0.1', () => console.log(`Installer mockup: http://127.0.0.1:${PORT}`));

// One save fires several events: they are gathered, and the page is told once.
let changed = new Set();
let timer;
function watch(dir) {
  fs.watch(dir, { recursive: true }, (_, name) => {
    changed.add(String(name));
    clearTimeout(timer);
    timer = setTimeout(() => {
      const kind = [...changed].every((f) => f.endsWith('.css')) ? 'css' : 'reload';
      console.log(`${kind}: ${[...changed].join(', ')}`);
      changed = new Set();
      for (const page of pages) page.write(`event: ${kind}\ndata: 1\n\n`);
    }, 80);
  });
}
watch(__dirname);
watch(path.join(INSTALLER, 'images'));
