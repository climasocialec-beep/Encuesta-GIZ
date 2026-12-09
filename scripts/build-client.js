const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const CLIENT_DIR = path.join(ROOT, 'client');
const OUT_FILE = path.join(ROOT, 'public', 'app.bundle.min.js');

const MODULES = [
  'shield.js',
  'state.js',
  'auth.js',
  'dashboard.js',
  'jornada.js',
  'contacts.js',
  'admin.js',
  'events.js',
];

function loadTerser() {
  for (const candidate of [
    'terser',
    '/home/alejandro/Proyectos/trackingpoll-prefectura-cs/node_modules/terser',
  ]) {
    try {
      return require(candidate);
    } catch {}
  }
  return null;
}

async function build() {
  const parts = MODULES.map((name) => {
    const filePath = path.join(CLIENT_DIR, name);
    const code = fs.readFileSync(filePath, 'utf8');
    new vm.Script(code, { filename: name });
    return `/* --- ${name} --- */\n${code}`;
  });
  const combined = `(function(){\n'use strict';\n${parts.join('\n')}\n})();\n`;

  const terser = loadTerser();
  if (terser) {
    const result = await terser.minify(combined, {
      compress: {
        drop_console: true,
        passes: 2,
      },
      mangle: {
        toplevel: true,
      },
      format: {
        comments: false,
      },
    });
    if (!result || !result.code) {
      throw new Error('Terser returned empty output');
    }
    fs.writeFileSync(OUT_FILE, result.code, 'utf8');
    console.log(`Built ${OUT_FILE} with Terser (${result.code.length} bytes)`);
    return;
  }

  // Fallback minifier if terser is not installed (e.g. Render production install)
  const fallback = combined
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
  fs.writeFileSync(OUT_FILE, fallback, 'utf8');
  console.log(`Built ${OUT_FILE} with fallback minifier (${fallback.length} bytes)`);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
