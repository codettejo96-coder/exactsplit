import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const tmp = () => mkdtempSync(join(tmpdir(), 'exactsplit-'));

test('cli: --help exits 0 and documents split/verify/demo', () => {
  const r = run('--help');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /split/);
  assert.match(r.stdout, /verify/);
  assert.match(r.stdout, /demo/);
});

test('cli: no arguments prints help, exit 0', () => {
  const r = run();
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Usage/);
});

test('cli: demo shows VALID certificate and rejected tamper', () => {
  const r = run('demo');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /certificate self-check: VALID/);
  assert.match(r.stdout, /INVALID — rejected as designed/);
  assert.match(r.stdout, /TOTAL: 33\.27 USD/);
});

test('cli: simple split prints exact per-person totals', () => {
  const r = run('split', '--currency', 'USD', '--total', '10.00', '--people', 'Ana,Ben,Citra');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Ana: 3\.34 USD/);
  assert.match(r.stdout, /Ben: 3\.33 USD/);
  assert.match(r.stdout, /TOTAL: 10\.00 USD/);
});

test('cli: weighted split with discount tax tip', () => {
  const r = run('split', '--currency', 'USD', '--total', '100.00', '--people', 'Ana,Ben',
    '--weights', '3,1', '--discount', '10', '--tax', '10', '--tip', '10');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /TOTAL: 108\.00 USD/);
});

test('cli: JPY exponent-0 split', () => {
  const r = run('split', '--currency', 'JPY', '--total', '1000', '--people', 'Ana,Ben,Citra');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Ana: 334 JPY/);
});

test('cli: KWD exponent-3 split', () => {
  const r = run('split', '--currency', 'KWD', '--total', '1.000', '--people', 'Ana,Ben,Citra');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Ana: 0\.334 KWD/);
});

test('cli: --json output parses and carries grand total + certificate', () => {
  const r = run('split', '--currency', 'USD', '--total', '10.00', '--people', 'Ana,Ben', '--json');
  assert.equal(r.status, 0);
  const parsed = JSON.parse(r.stdout);
  assert.equal(parsed.grandTotal, '10.00');
  assert.equal(parsed.certificate.kind, 'exactsplit-certificate');
});

test('cli: split --cert then verify round-trip exits 0 VALID', () => {
  const dir = tmp();
  const certPath = join(dir, 'cert.json');
  const s = run('split', '--currency', 'USD', '--total', '10.00', '--people', 'Ana,Ben,Citra', '--cert', certPath);
  assert.equal(s.status, 0);
  const v = run('verify', certPath);
  assert.equal(v.status, 0);
  assert.match(v.stdout, /^VALID/);
});

test('cli: verify rejects certificate with one digit changed, exit 1', () => {
  const dir = tmp();
  const certPath = join(dir, 'cert.json');
  run('split', '--currency', 'USD', '--total', '10.00', '--people', 'Ana,Ben,Citra', '--cert', certPath);
  const cert = JSON.parse(readFileSync(certPath, 'utf8'));
  cert.people[0].totalMinor = '335'; // Ana quietly takes an extra cent
  writeFileSync(certPath, JSON.stringify(cert, null, 2));
  const v = run('verify', certPath);
  assert.equal(v.status, 1);
  assert.match(v.stdout, /^INVALID/);
});

test('cli: verify missing file exits 2 with clean error, no stack trace', () => {
  const r = run('verify', join(tmp(), 'nope.json'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cannot read/);
  assert.doesNotMatch(r.stderr, /node:internal/);
});

test('cli: verify non-JSON file exits 1 INVALID', () => {
  const dir = tmp();
  const p = join(dir, 'cert.json');
  writeFileSync(p, 'this is not json');
  const r = run('verify', p);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^INVALID/);
});

test('cli: verify with extra arguments is a usage error', () => {
  assert.equal(run('verify', 'a.json', 'b.json').status, 2);
});

test('cli: split from JSON input file (itemized, Unicode names)', () => {
  const dir = tmp();
  const p = join(dir, 'bill.json');
  writeFileSync(p, JSON.stringify({
    currency: 'USD',
    people: [{ name: 'Ana 🍕' }, { name: '佐藤' }],
    items: [{ label: 'Pizza', amount: '20.00' }],
    tipPercent: '10',
  }));
  const r = run('split', '--input', p);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /TOTAL: 22\.00 USD/);
});

test('cli: JSON input with numeric amount is rejected (float money)', () => {
  const dir = tmp();
  const p = join(dir, 'bill.json');
  writeFileSync(p, JSON.stringify({ currency: 'USD', subtotal: 10.5, people: [{ name: 'Ana' }] }));
  const r = run('split', '--input', p);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /must be a string/);
});

test('cli: JSON input that is not JSON is a clean usage error', () => {
  const dir = tmp();
  const p = join(dir, 'bill.json');
  writeFileSync(p, '{oops');
  const r = run('split', '--input', p);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not valid JSON/);
});

const CLI_HOSTILE = [
  ['sub-cent total 1.234 USD', ['split', '--currency', 'USD', '--total', '1.234', '--people', 'Ana,Ben'], /EXCESS_PRECISION/],
  ['exponent total 1e2', ['split', '--currency', 'USD', '--total', '1e2', '--people', 'Ana'], /BAD_DECIMAL/],
  ['NaN total', ['split', '--currency', 'USD', '--total', 'NaN', '--people', 'Ana'], /BAD_DECIMAL/],
  ['unknown currency', ['split', '--currency', 'XXX', '--total', '1.00', '--people', 'Ana'], /BAD_CURRENCY/],
  ['duplicate people', ['split', '--currency', 'USD', '--total', '1.00', '--people', 'Ana,Ana'], /DUPLICATE_NAME/],
  ['empty person in list', ['split', '--currency', 'USD', '--total', '1.00', '--people', 'Ana,,Ben'], /BAD_NAME/],
  ['discount over 100', ['split', '--currency', 'USD', '--total', '1.00', '--people', 'Ana', '--discount', '101'], /BAD_PERCENT/],
  ['weights count mismatch', ['split', '--currency', 'USD', '--total', '1.00', '--people', 'Ana,Ben', '--weights', '1'], /weights has 1 entries/],
  ['unknown flag', ['split', '--currency', 'USD', '--total', '1.00', '--people', 'Ana', '--fast'], /unknown flag/],
  ['missing people', ['split', '--currency', 'USD', '--total', '1.00'], /needs --currency/],
  ['flag without value', ['split', '--currency'], /needs a value/],
  ['unknown command', ['frobnicate'], /unknown command/],
  ['JPY with decimals', ['split', '--currency', 'JPY', '--total', '100.5', '--people', 'Ana'], /EXCESS_PRECISION/],
];
for (const [name, args, pattern] of CLI_HOSTILE) {
  test(`cli hostile: ${name} exits 2, named error, no stack trace`, () => {
    const r = run(...args);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, pattern);
    assert.doesNotMatch(r.stderr, /node:internal/);
  });
}

// ---- Hostile review v2 CLI gaps (S5/S6/S7/S8) -----------------------------
test('cli: --flag=value form works, including --json=true', () => {
  const r = run('split', '--currency=USD', '--total=10.00', '--people=Ana,Ben,Citra', '--json=true');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).grandTotal, '10.00');
  const r2 = run('split', '--currency=USD', '--total=10.00', '--people=Ana,Ben', '--json=false');
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /TOTAL: 10\.00 USD/);
  const r3 = run('split', '--currency=USD', '--total=10.00', '--people=Ana', '--json=yes');
  assert.equal(r3.status, 2);
  assert.match(r3.stderr, /boolean flag/);
});

test('cli: --cert refuses to overwrite an existing file without --force', () => {
  const dir = tmp();
  const cert = join(dir, 'keep.txt');
  writeFileSync(cert, 'IMPORTANT');
  const args = ['split', '--currency', 'USD', '--total', '10.00', '--people', 'Ana,Ben', '--cert', cert];
  const r = run(...args);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /already exists/);
  assert.equal(readFileSync(cert, 'utf8'), 'IMPORTANT');
  const r2 = run(...args, '--force');
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(JSON.parse(readFileSync(cert, 'utf8')).kind, 'exactsplit-certificate');
  const r3 = run('split', '--currency', 'USD', '--total', '1.00', '--people', 'Ana', '--force');
  assert.equal(r3.status, 2);
  assert.match(r3.stderr, /--force only/);
});

test('cli: BOM-prefixed bill JSON is accepted', () => {
  const dir = tmp();
  const p = join(dir, 'bill.json');
  writeFileSync(p, '\uFEFF{"currency":"USD","subtotal":"10.00","people":[{"name":"Ana"},{"name":"Ben"}]}');
  const r = run('split', '--input', p);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /TOTAL: 10\.00 USD/);
});

test('cli: verify a directory is INVALID exit 1, not usage exit 2', () => {
  const r = run('verify', tmp());
  assert.equal(r.status, 1);
  assert.match(r.stdout, /INVALID/);
});

// Hostile re-verify 2026-12-20 §4: object key count was uncapped in the
// strict parser (1M-key bill file = 8.09s CPU). Schema objects have at
// most 11 keys; the parser now caps at 1000 keys per object.
test('cli: bill object over 1000 keys rejected by parser cap, exit 2', () => {
  const dir = tmp();
  const p = join(dir, 'bill.json');
  const bill = { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }] };
  for (let i = 0; i < 1001; i++) bill['junk' + i] = 1;
  writeFileSync(p, JSON.stringify(bill));
  const r = run('split', '--input', p);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /too many keys \(max 1000/);
  // Nested object over the cap is rejected the same way.
  const person = { name: 'Ana' };
  for (let i = 0; i < 1001; i++) person['junk' + i] = 1;
  writeFileSync(p, JSON.stringify({ currency: 'USD', subtotal: '1.00', people: [person] }));
  const r2 = run('split', '--input', p);
  assert.equal(r2.status, 2, r2.stdout + r2.stderr);
  assert.match(r2.stderr, /too many keys \(max 1000/);
  // Exactly at the cap the parser accepts and schema validation names
  // the unknown key instead (cap is loose, schema stays strict).
  const atCap = { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }] };
  for (let i = 0; i < 997; i++) atCap['junk' + i] = 1; // 1000 keys total
  writeFileSync(p, JSON.stringify(atCap));
  const r3 = run('split', '--input', p);
  assert.equal(r3.status, 2, r3.stdout + r3.stderr);
  assert.match(r3.stderr, /UNKNOWN_KEY/);
});
