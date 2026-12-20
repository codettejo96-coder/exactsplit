#!/usr/bin/env node
// ExactSplit CLI. Zero setup: `node src/cli.js --help`.
import { readFileSync, writeFileSync, statSync, realpathSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { splitBill, verifyCertificate, ExactSplitError } from './exact.js';

const HELP = `ExactSplit — split a bill exactly, with a proof certificate.
No floating point, no lost cents, no silent rounding.

Usage:
  node src/cli.js split --currency USD --total 10.00 --people Ana,Ben,Citra
                        [--weights 2,1,1] [--discount 10] [--tax 8.25]
                        [--tip 15] [--tip-base pre-tax|post-tax]
                        [--cert cert.json] [--force] [--json]
  node src/cli.js split --input bill.json [--cert cert.json] [--force] [--json]
  node src/cli.js verify cert.json
  node src/cli.js demo

bill.json shape:
  {"currency":"USD",
   "people":[{"name":"Ana","weight":"2"},{"name":"Ben"}],
   "items":[{"label":"Pizza","amount":"20.00","sharedBy":["Ana","Ben"]}],
   "discountPercent":"10","taxPercent":"8.25","tipPercent":"15"}
  (use "subtotal":"42.50" instead of "items" for a simple split)

Amounts are strings on purpose: JSON numbers are floats and cannot
represent money exactly. Names with commas need the JSON form.
Flags are strict: duplicates, unknown flags, and bill flags combined
with --input are rejected instead of silently ignored. Both
--flag value and --flag=value forms work. --cert refuses to overwrite
an existing file unless --force is given.

Exit codes: 0 ok · 1 verification failed · 2 input/usage error`;

const MAX_FILE_BYTES = 32 * 1024 * 1024;

function brief(value) {
  const s = String(value);
  return s.length > 80 ? `${s.slice(0, 77)}...(${s.length} chars)` : s;
}

function usageError(message) {
  console.error(`error: ${message}\n\n${HELP}`);
  process.exit(2);
}

// Strict JSON parser for bill/certificate files. JSON.parse silently
// accepts duplicate object keys (last wins — a human reader can be
// shown a different value than the parser used) and -0; both are
// rejected here. Depth is capped so nested garbage fails cleanly.
const NUMBER_RE = /-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/y;

function parseJsonStrict(text, what) {
  // A UTF-8 BOM (common from Windows editors/Excel) is stripped once;
  // everything after it is still parsed strictly.
  let pos = text.charCodeAt(0) === 0xFEFF ? 1 : 0;
  const failAt = (msg) => { throw new Error(`${what} is not valid JSON: ${msg} at position ${pos}`); };
  const skipWs = () => {
    while (pos < text.length && ' \t\n\r'.includes(text[pos])) pos++;
  };
  function parseValue(depth) {
    if (depth > 100) failAt('nesting too deep');
    skipWs();
    const ch = text[pos];
    if (ch === '{') {
      pos++;
      const obj = {};
      const keys = new Set();
      skipWs();
      if (text[pos] === '}') { pos++; return obj; }
      for (;;) {
        skipWs();
        if (text[pos] !== '"') failAt('expected object key');
        const key = parseString();
        if (keys.has(key)) {
          // Truncate before stringifying: a duplicate giant key must
          // not be serialized in full just to name it in the error.
          failAt(`duplicate key ${key.length > 80
            ? `${JSON.stringify(key.slice(0, 76)).slice(0, -1)}...(${key.length} chars)`
            : JSON.stringify(key)}`);
        }
        keys.add(key);
        // Key-count cap per object (hostile re-verify 2026-12-20, §4):
        // schema objects have at most 11 keys, but a 1M-key bill file
        // forced seconds of Set/defineProperty/descriptor work before
        // unknown-key rejection. 1000 is far above any legitimate
        // bill/certificate object and rejects before the 1001st value
        // is even parsed.
        if (keys.size > 1000) {
          failAt('object has too many keys (max 1000 per object; ' +
            'bill/certificate schema objects have at most 11)');
        }
        skipWs();
        if (text[pos] !== ':') failAt('expected ":"');
        pos++;
        const value = parseValue(depth + 1);
        // defineProperty so "__proto__" is an own data property that
        // downstream unknown-key validation can see and reject.
        Object.defineProperty(obj, key, {
          value, enumerable: true, writable: true, configurable: true,
        });
        skipWs();
        if (text[pos] === ',') { pos++; continue; }
        if (text[pos] === '}') { pos++; return obj; }
        failAt('expected "," or "}"');
      }
    }
    if (ch === '[') {
      pos++;
      const arr = [];
      skipWs();
      if (text[pos] === ']') { pos++; return arr; }
      for (;;) {
        arr.push(parseValue(depth + 1));
        skipWs();
        if (text[pos] === ',') { pos++; continue; }
        if (text[pos] === ']') { pos++; return arr; }
        failAt('expected "," or "]"');
      }
    }
    if (ch === '"') return parseString();
    if (text.startsWith('true', pos)) { pos += 4; return true; }
    if (text.startsWith('false', pos)) { pos += 5; return false; }
    if (text.startsWith('null', pos)) { pos += 4; return null; }
    // Sticky regex at pos instead of exec(text.slice(pos)): slicing
    // per number token made parsing a 2M-entry sharedBy file allocate
    // a sliced string for every entry.
    NUMBER_RE.lastIndex = pos;
    const num = NUMBER_RE.exec(text);
    if (num) {
      if (num[0].length > 400) failAt('number token too long');
      if (/^-0(\.0+)?([eE][+-]?[0-9]+)?$/.test(num[0])) {
        failAt('negative zero is not accepted');
      }
      pos += num[0].length;
      return Number(num[0]);
    }
    failAt(`unexpected character ${brief(JSON.stringify(ch ?? ''))}`);
  }
  function parseString() {
    // Delegate escape/unicode validation to JSON.parse on the token.
    let i = pos + 1;
    while (i < text.length) {
      if (text[i] === '\\') { i += 2; continue; }
      if (text[i] === '"') break;
      if (text[i] < ' ') failAt('control character in string');
      i++;
    }
    if (i >= text.length) failAt('unterminated string');
    const token = text.slice(pos, i + 1);
    pos = i + 1;
    try { return JSON.parse(token); } catch { failAt('invalid string escape'); }
  }
  const value = parseValue(0);
  skipWs();
  if (pos !== text.length) failAt('trailing characters after JSON value');
  return value;
}

function readFileCapped(path, what) {
  let size;
  try { size = statSync(path).size; }
  catch (e) { usageError(`cannot read ${brief(path)}: ${brief(e.message)}`); }
  if (size > MAX_FILE_BYTES) {
    usageError(`${what} ${brief(path)} is too large (${size} bytes, max ${MAX_FILE_BYTES})`);
  }
  try { return readFileSync(path, 'utf8'); }
  catch (e) { usageError(`cannot read ${brief(path)}: ${brief(e.message)}`); }
}

function parseFlags(args, allowed) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--')) usageError(`unexpected argument "${brief(arg)}"`);
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    const inlineValue = eq === -1 ? undefined : arg.slice(eq + 1);
    if (!allowed.includes(name)) usageError(`unknown flag --${brief(name)}`);
    if (Object.hasOwn(flags, name)) {
      usageError(`duplicate flag --${name}; refusing to guess which value wins`);
    }
    if (name === 'json' || name === 'force') {
      if (inlineValue === undefined || inlineValue === 'true') flags[name] = true;
      else if (inlineValue === 'false') flags[name] = false;
      else usageError(`--${name} is a boolean flag; use --${name}, --${name}=true or --${name}=false`);
      continue;
    }
    if (inlineValue !== undefined) { flags[name] = inlineValue; continue; }
    if (i + 1 >= args.length) usageError(`--${name} needs a value`);
    const value = args[++i];
    if (value.startsWith('--')) {
      usageError(`--${name} needs a value, got flag-like "${brief(value)}" ` +
        '(use --flag=value or the JSON input form for values starting with "--")');
    }
    flags[name] = value;
  }
  return flags;
}

function printResult(result) {
  console.log(`${result.currency} split (exponent ${result.exponent})`);
  for (const p of result.people) {
    console.log(
      `  ${p.name}: ${p.total} ${result.currency}` +
      `  (subtotal ${p.subtotalMinor}, discount -${p.discountMinor},` +
      ` tax +${p.taxMinor}, tip +${p.tipMinor} minor units)`);
  }
  console.log(`  TOTAL: ${result.grandTotal} ${result.currency} (${result.grandTotalMinor} minor units, exact)`);
  for (const st of result.stages) {
    if (st.name === 'subtotal' || st.percent === '0') continue;
    console.log(
      `  stage ${st.name}: base ${st.baseMinor} x ${st.percent}% = ${st.exactAmount}` +
      ` -> ${st.roundedMinor} minor units (half away from zero)`);
  }
}

function samePath(a, b) {
  if (resolve(a) === resolve(b)) return true;
  try {
    if (realpathSync(a) === realpathSync(b)) return true;
    const sa = statSync(a), sb = statSync(b);
    return sa.dev === sb.dev && sa.ino === sb.ino; // hardlinks
  } catch { return false; }
}

function doSplit(args) {
  const flags = parseFlags(args,
    ['currency', 'total', 'people', 'weights', 'discount', 'tax', 'tip', 'tip-base', 'input', 'cert', 'force', 'json']);
  if (flags.force && !flags.cert) {
    usageError('--force only makes sense together with --cert (it allows overwriting the certificate file)');
  }
  let input;
  if (flags.input) {
    // Bill flags next to --input were previously ignored silently; a
    // user who typed --discount 90 believed it applied. Reject.
    const conflicting = ['currency', 'total', 'people', 'weights', 'discount', 'tax', 'tip', 'tip-base']
      .filter((name) => Object.hasOwn(flags, name));
    if (conflicting.length > 0) {
      usageError(`--input cannot be combined with ${conflicting.map((n) => `--${n}`).join(', ')}; ` +
        'put those values in the bill file or drop --input');
    }
    if (flags.cert && samePath(flags.input, flags.cert)) {
      usageError('--cert must not overwrite the --input file');
    }
    const raw = readFileCapped(flags.input, 'input file');
    try { input = parseJsonStrict(raw, brief(flags.input)); }
    catch (e) { usageError(e.message); }
  } else {
    if (!flags.currency || !flags.total || !flags.people) {
      usageError('split needs --currency, --total and --people (or --input bill.json)');
    }
    const names = flags.people.split(',');
    const weights = flags.weights ? flags.weights.split(',') : null;
    if (weights && weights.length !== names.length) {
      usageError(`--weights has ${weights.length} entries for ${names.length} people`);
    }
    input = {
      currency: flags.currency,
      subtotal: flags.total,
      people: names.map((name, i) => ({ name, ...(weights ? { weight: weights[i] } : {}) })),
      ...(flags.discount !== undefined ? { discountPercent: flags.discount } : {}),
      ...(flags.tax !== undefined ? { taxPercent: flags.tax } : {}),
      ...(flags.tip !== undefined ? { tipPercent: flags.tip } : {}),
      ...(flags['tip-base'] !== undefined ? { tipBase: flags['tip-base'] } : {}),
    };
  }
  if (flags.cert && !flags.force && existsSync(flags.cert)) {
    usageError(`--cert ${brief(flags.cert)} already exists; refusing to overwrite it (pass --force to replace it)`);
  }
  const result = splitBill(input);
  if (flags.cert) {
    try {
      // 'wx' closes the check-then-write race when not forcing.
      writeFileSync(flags.cert, JSON.stringify(result.certificate, null, 2) + '\n',
        { flag: flags.force ? 'w' : 'wx' });
    } catch (e) {
      usageError(`cannot write certificate ${brief(flags.cert)}: ${brief(e.message)}`);
    }
  }
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    printResult(result);
    if (flags.cert) console.log(`  certificate written to ${flags.cert} — check it with: node src/cli.js verify ${flags.cert}`);
  }
}

function doVerify(args) {
  if (args.length !== 1) usageError('verify needs exactly one certificate file');
  let size;
  try {
    const st = statSync(args[0]);
    if (!st.isFile()) {
      console.log(`INVALID: ${brief(args[0])} is not a regular file`);
      process.exit(1);
    }
    size = st.size;
  } catch (e) { usageError(`cannot read ${brief(args[0])}: ${brief(e.message)}`); }
  if (size > MAX_FILE_BYTES) {
    console.log(`INVALID: certificate file is too large (${size} bytes, max ${MAX_FILE_BYTES})`);
    process.exit(1);
  }
  const raw = readFileCapped(args[0], 'certificate file');
  let cert;
  try { cert = parseJsonStrict(raw, brief(args[0])); }
  catch (e) {
    console.log(`INVALID: ${e.message}`);
    process.exit(1);
  }
  const { ok, errors } = verifyCertificate(cert);
  if (ok) {
    console.log(`VALID: certificate is internally exact — every stage sums to its total,`);
    console.log(`every allocation is within <1 minor unit of its exact share, checksum matches.`);
    console.log(`Grand total ${cert.grandTotal} ${cert.currency} across ${cert.people.length} people.`);
  } else {
    console.log('INVALID: certificate failed verification:');
    for (const e of errors) console.log(`  - ${e}`);
    process.exit(1);
  }
}

function doDemo(args) {
  if (args.length > 0) usageError(`demo takes no arguments, got "${brief(args[0])}"`);
  const result = splitBill({
    currency: 'USD',
    people: [{ name: 'Ana', weight: '2' }, { name: 'Ben' }, { name: 'Citra' }],
    items: [
      { label: 'Pizza', amount: '20.00' },
      { label: 'Salad (Ana only)', amount: '9.99', sharedBy: ['Ana'] },
    ],
    discountPercent: '10',
    taxPercent: '8.25',
    tipPercent: '15',
  });
  printResult(result);
  const v = verifyCertificate(result.certificate);
  console.log(`  certificate self-check: ${v.ok ? 'VALID' : 'INVALID ' + v.errors.join('; ')}`);
  const tampered = JSON.parse(JSON.stringify(result.certificate));
  tampered.grandTotalMinor = String(BigInt(tampered.grandTotalMinor) + 1n);
  const tv = verifyCertificate(tampered);
  console.log(`  same certificate with grand total changed by 1 minor unit: ${tv.ok ? 'VALID (BUG!)' : 'INVALID — rejected as designed'}`);
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'split') doSplit(rest);
  else if (command === 'verify') doVerify(rest);
  else if (command === 'demo') doDemo(rest);
  else if (command === '--help' || command === '-h' || command === undefined) {
    if (rest.length > 0) usageError(`unexpected argument "${brief(rest[0])}"`);
    console.log(HELP);
  } else usageError(`unknown command "${brief(command)}"`);
} catch (e) {
  if (e instanceof ExactSplitError) {
    console.error(`error [${e.code}]: ${e.message}`);
    process.exit(2);
  }
  console.error(`error: ${brief(e.message)}`);
  process.exit(2);
}
