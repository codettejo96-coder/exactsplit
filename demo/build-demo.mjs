// Builds demo/exact-browser.js from the SAME core (src/exact.js),
// replacing only the node:crypto import with a sync SHA-256 shim
// (FIPS 180-4, verified against sha256sum test vectors).
import { readFileSync, writeFileSync } from 'node:fs';
const shim = readFileSync(new URL('./sha256-shim.js', import.meta.url), 'utf8');
const core = readFileSync(new URL('../src/exact.js', import.meta.url), 'utf8')
  .replace("import { createHash } from 'node:crypto';",
    'const createHash = () => { let s = ""; return { update(v) { s += v; return this; }, digest() { return sha256hex(s); } }; };');
writeFileSync(new URL('./exact-browser.js', import.meta.url), shim + '\n' + core);
console.log('demo/exact-browser.js built from src/exact.js');
