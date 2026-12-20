// Regression tests for the hostile review of 2026-12-19 (score 71/100).
// Every test here reproduces a proven bug from that report: aggregate
// itemized bias, mixed-sign percent explosion, DoS inside legal caps,
// verifyCertificate bypasses, sparse arrays, error flooding, invisible
// name duplicates, currency lookalikes, and silently-ignored CLI flags.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitBill, verifyCertificate, allocate } from '../src/exact.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const tmp = () => mkdtempSync(join(tmpdir(), 'exactsplit-regr-'));
const clone = (o) => JSON.parse(JSON.stringify(o));

// |allocation - exactShare| < 1 for every stage, checked from the
// certificate's own exact-share numerators/common denominator by
// cross-multiplication. (Timing bounds in this file are anti-hang
// only — 10 s, not a performance claim — so a loaded machine cannot
// turn the suite red; hostile review v2, BUG-V2-2.)
function assertStageBounds(result) {
  for (const st of result.stages) {
    assert.ok(Array.isArray(st.exactShareNumerators),
      `stage ${st.name} exactShareNumerators must not be null`);
    assert.equal(st.exactShareNumerators.length, st.allocationsMinor.length);
    const den = BigInt(st.exactShareDenominator);
    st.exactShareNumerators.forEach((numStr, i) => {
      const alloc = BigInt(st.allocationsMinor[i]);
      const diff = alloc * den - BigInt(numStr);
      assert.ok(diff > -den && diff < den,
        `stage ${st.name}[${i}] alloc ${alloc} vs exact ${numStr}/${den}`);
    });
  }
}

// ---- BUG-1: itemized bias was unbounded (per-item rounding) ----------------
test('regression BUG-1: 3 items of 0.01 among 3 people give 1 cent each, not 3/0/0', () => {
  const r = splitBill({
    currency: 'USD',
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }],
    items: [1, 2, 3].map((i) => ({ label: `i${i}`, amount: '0.01' })),
  });
  assert.deepEqual(r.people.map((p) => p.total), ['0.01', '0.01', '0.01']);
  assert.deepEqual(r.certificate.stages[0].exactShareNumerators, ['1', '1', '1']);
  assert.equal(r.certificate.stages[0].exactShareDenominator, '1');
  assertStageBounds(r);
  assert.equal(verifyCertificate(r.certificate).ok, true);
});

test('regression BUG-1: 100 items of 0.01 among 3 people give 34/33/33 cents', () => {
  const r = splitBill({
    currency: 'USD',
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }],
    items: Array.from({ length: 100 }, (_, i) => ({ label: `i${i}`, amount: '0.01' })),
  });
  assert.deepEqual(r.people.map((p) => p.subtotalMinor), ['34', '33', '33']);
  assertStageBounds(r);
});

test('regression BUG-1: 100 items of 0.01 among 7 people stay within <1 of 100/7', () => {
  const r = splitBill({
    currency: 'USD',
    people: Array.from({ length: 7 }, (_, i) => ({ name: `P${i}` })),
    items: Array.from({ length: 100 }, (_, i) => ({ label: `i${i}`, amount: '0.01' })),
  });
  assert.deepEqual(r.people.map((p) => p.subtotalMinor),
    ['15', '15', '14', '14', '14', '14', '14']);
  assertStageBounds(r);
});

test('regression BUG-1: refund items mirror charges exactly in aggregate', () => {
  const mk = (amount) => splitBill({
    currency: 'USD',
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }],
    items: Array.from({ length: 100 }, (_, i) => ({ label: `i${i}`, amount })),
  });
  assert.deepEqual(mk('-0.01').people.map((p) => p.subtotalMinor), ['-34', '-33', '-33']);
});

test('regression BUG-1: aggregate deviation fuzz over mixed itemized bills', () => {
  let seed = 1234567;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let trial = 0; trial < 300; trial++) {
    const n = 2 + Math.floor(rand() * 6);
    const people = Array.from({ length: n }, (_, i) => ({
      name: `P${i}`, weight: String(Math.floor(rand() * 4)),
    }));
    if (people.every((p) => p.weight === '0')) people[0].weight = '1';
    const items = Array.from({ length: 1 + Math.floor(rand() * 40) }, (_, i) => {
      const cents = Math.floor(rand() * 2001) - 500; // includes refunds
      const sharedBy = people.filter(() => rand() < 0.6).map((p) => p.name);
      return {
        label: `item${i}`,
        amount: `${cents < 0 ? '-' : ''}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, '0')}`,
        ...(sharedBy.length ? { sharedBy } : {}),
      };
    });
    let r;
    try {
      r = splitBill({
        currency: 'USD', people, items,
        discountPercent: String(Math.floor(rand() * 51)),
        taxPercent: '8.25', tipPercent: '15',
      });
    } catch (e) {
      // Named rejections (zero-weight-only item, net refund) are fine;
      // anything else is a bug.
      assert.ok(['ZERO_WEIGHTS', 'NEGATIVE_SUBTOTAL'].includes(e.code), e.message);
      continue;
    }
    assertStageBounds(r);
    assert.equal(verifyCertificate(r.certificate).ok, true);
    assert.equal(verifyCertificate(clone(r.certificate)).ok, true,
      'certificate must survive JSON round-trip');
  }
});

// ---- BUG-2: percent stages exploded on mixed-sign bases -------------------
test('regression BUG-2: Ana 100.00 / Ben -99.99 with 50% tax does not explode', () => {
  const r = splitBill({
    currency: 'USD',
    people: [{ name: 'Ana' }, { name: 'Ben' }],
    items: [
      { label: 'a', amount: '100.00', sharedBy: ['Ana'] },
      { label: 'r', amount: '-99.99', sharedBy: ['Ben'] },
    ],
    taxPercent: '50',
  });
  // Tax is 50% of each person's own base: Ana 50.00, Ben -49.99 (exact -49.995).
  assert.deepEqual(r.people.map((p) => p.taxMinor), ['5000', '-4999']);
  assert.deepEqual(r.people.map((p) => p.total), ['150.00', '-149.98']);
  assert.equal(r.grandTotal, '0.02');
  assertStageBounds(r);
  assert.equal(verifyCertificate(r.certificate).ok, true);
});

test('regression BUG-2: net-zero bill still applies discount/tax per person', () => {
  const r = splitBill({
    currency: 'USD',
    people: [{ name: 'Ana' }, { name: 'Ben' }],
    items: [
      { label: 'a', amount: '100.00', sharedBy: ['Ana'] },
      { label: 'r', amount: '-100.00', sharedBy: ['Ben'] },
    ],
    discountPercent: '10', taxPercent: '10',
  });
  assert.deepEqual(r.people.map((p) => p.discountMinor), ['1000', '-1000']);
  assert.deepEqual(r.people.map((p) => p.taxMinor), ['900', '-900']);
  assert.deepEqual(r.people.map((p) => p.total), ['99.00', '-99.00']);
  assertStageBounds(r);
});

// ---- BUG-3: DoS inside individually-legal caps -----------------------------
test('regression BUG-3: 200 weights with ~10^50 coprime denominators allocate fast', () => {
  const b = 10n ** 50n + 7n;
  const weights = Array.from({ length: 200 }, (_, i) => `1/${b + BigInt(i) * 1000003n}`);
  const t0 = performance.now();
  const allocs = allocate(1000000n, weights);
  const ms = performance.now() - t0;
  assert.equal(allocs.reduce((a, x) => a + x, 0n), 1000000n);
  assert.ok(allocs.every((a) => typeof a === 'bigint'));
  assert.ok(ms < 10000, `took ${ms}ms`);
});

test('regression BUG-3: 10000 people x 100 default-shared items split + verify fast, cert bounded', () => {
  const people = Array.from({ length: 10000 }, (_, i) => ({ name: `P${i}` }));
  const items = Array.from({ length: 100 }, (_, i) => ({ label: `i${i}`, amount: '1.00' }));
  const t0 = performance.now();
  const r = splitBill({ currency: 'USD', people, items, taxPercent: '8.25' });
  const splitMs = performance.now() - t0;
  assert.equal(r.grandTotalMinor, '10825');
  // Default-shared items must not expand to 100 x 10000 names in the cert.
  assert.ok(r.certificate.input.items.every((it) => it.sharedBy === undefined));
  const certBytes = JSON.stringify(r.certificate).length;
  assert.ok(certBytes < 20_000_000, `certificate is ${certBytes} bytes`);
  const t1 = performance.now();
  assert.equal(verifyCertificate(r.certificate).ok, true);
  const verifyMs = performance.now() - t1;
  assert.ok(splitMs < 10000, `split took ${splitMs}ms`);
  assert.ok(verifyMs < 10000, `verify took ${verifyMs}ms`);
});

test('regression BUG-3: 1000 people x 1000 default-shared items fast', () => {
  const people = Array.from({ length: 1000 }, (_, i) => ({ name: `P${i}` }));
  const items = Array.from({ length: 1000 }, (_, i) => ({ label: `i${i}`, amount: '0.01' }));
  const t0 = performance.now();
  const r = splitBill({ currency: 'USD', people, items });
  const ms = performance.now() - t0;
  assert.equal(r.grandTotalMinor, '1000');
  assert.ok(r.people.every((p) => p.subtotalMinor === '1'));
  assert.ok(ms < 10000, `took ${ms}ms`);
});

test('regression BUG-3: denominator combinations beyond budget reject named, fast', () => {
  // 10000 weights with distinct ~10^6 denominators: common denominator
  // would be tens of thousands of digits. Must reject, not hang.
  const weights = Array.from({ length: 10000 }, (_, i) => `1/${1000003 + i * 2}`);
  const t0 = performance.now();
  assert.throws(() => allocate(1000000n, weights),
    (e) => e.code === 'TOO_COMPLEX');
  assert.ok(performance.now() - t0 < 10000);
});

// ---- BUG-4: error/output flooding ------------------------------------------
test('regression BUG-4: certificate with 2M-digit grand total rejects with bounded output', () => {
  const cert = splitBill({
    currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }],
  }).certificate;
  cert.grandTotalMinor = '9'.repeat(2_000_000);
  const t0 = performance.now();
  const v = verifyCertificate(cert);
  assert.equal(v.ok, false);
  assert.ok(v.errors.join('\n').length < 4000, 'errors must be truncated');
  assert.ok(performance.now() - t0 < 10000);
});

test('regression BUG-4: certificate with 200k bad people caps error count', () => {
  const cert = splitBill({
    currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }],
  }).certificate;
  cert.people = Array.from({ length: 200000 }, () => ({ name: 'X' }));
  const v = verifyCertificate(cert);
  assert.equal(v.ok, false);
  assert.ok(v.errors.length <= 21, `got ${v.errors.length} errors`);
});

test('regression BUG-4: hostile currency string is not echoed unbounded', () => {
  assert.throws(
    () => splitBill({ currency: 'X'.repeat(1_000_000), subtotal: '1.00', people: [{ name: 'Ana' }] }),
    (e) => e.code === 'BAD_CURRENCY' && e.message.length < 1000);
});

// ---- BUG-5/6: verifyCertificate bypasses ------------------------------------
function sampleCert() {
  return splitBill({
    currency: 'USD',
    people: [{ name: 'Ana' }, { name: 'Ben' }],
    items: [{ label: 'x', amount: '20.00' }],
    taxPercent: '10',
  }).certificate;
}

test('regression BUG-5: NaN percent in certificate is INVALID, not ok', () => {
  const c = sampleCert();
  c.stages[0].percent = NaN;
  assert.equal(verifyCertificate(c).ok, false);
});

test('regression BUG-5: Infinity exactShareNumerators in certificate is INVALID', () => {
  const c = sampleCert();
  c.stages[0].exactShareNumerators = Infinity;
  assert.equal(verifyCertificate(c).ok, false);
});

test('regression BUG-5: null exactShareNumerators (old hiding place) is INVALID', () => {
  const c = clone(sampleCert());
  c.stages[0].exactShareNumerators = null;
  assert.equal(verifyCertificate(c).ok, false);
});

test('regression BUG-5: exactShareNumerators wrong length is INVALID', () => {
  const c = clone(sampleCert());
  c.stages[0].exactShareNumerators = ['1000'];
  assert.equal(verifyCertificate(c).ok, false);
});

test('regression BUG-5: extra properties on certificate arrays are INVALID', () => {
  const c = sampleCert();
  c.people.extra = 'paid';
  c.stages.extra = 1;
  assert.equal(verifyCertificate(c).ok, false);
});

test('regression BUG-5: symbol-keyed certificate property is INVALID', () => {
  const c = sampleCert();
  c[Symbol('x')] = 'evil';
  assert.equal(verifyCertificate(c).ok, false);
});

test('regression BUG-5: -0 exponent is INVALID', () => {
  const c = splitBill({
    currency: 'JPY', subtotal: '1000', people: [{ name: 'Ana' }],
  }).certificate;
  c.exponent = -0;
  assert.equal(verifyCertificate(c).ok, false);
});

test('regression BUG-6: throwing getter / proxy certificate fails closed, never throws', () => {
  const c = sampleCert();
  Object.defineProperty(c, 'grandTotalMinor', {
    enumerable: true,
    get() { throw new Error('boom'); },
  });
  let v;
  assert.doesNotThrow(() => { v = verifyCertificate(c); });
  assert.equal(v.ok, false);

  const proxied = new Proxy(sampleCert(), {
    getOwnPropertyDescriptor() { throw new Error('nope'); },
  });
  assert.doesNotThrow(() => { v = verifyCertificate(proxied); });
  assert.equal(v.ok, false);
});

test('regression BUG-5: duplicate JSON key in certificate file is INVALID (CLI)', () => {
  const dir = tmp();
  const p = join(dir, 'cert.json');
  const cert = JSON.stringify(sampleCert());
  // Inject a duplicate grandTotalMinor as the first key.
  writeFileSync(p, `{"grandTotalMinor":"1",${cert.slice(1)}`);
  const r = run('verify', p);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /INVALID/);
  assert.match(r.stdout, /duplicate key/);
});

test('regression BUG-5: exponent -0 in certificate file is INVALID (CLI)', () => {
  const dir = tmp();
  const p = join(dir, 'cert.json');
  const cert = splitBill({
    currency: 'JPY', subtotal: '1000', people: [{ name: 'Ana' }],
  }).certificate;
  writeFileSync(p, JSON.stringify(cert).replace('"exponent":0', '"exponent":-0'));
  const r = run('verify', p);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /INVALID/);
});

// ---- BUG-7: sparse arrays ----------------------------------------------------
test('regression BUG-7: allocate with sparse weights throws named error', () => {
  assert.throws(() => allocate(100n, [, '1']),
    (e) => e.code === 'BAD_WEIGHTS' && /sparse/.test(e.message));
});

test('regression BUG-7: splitBill with sparse people throws named error', () => {
  assert.throws(
    () => splitBill({ currency: 'USD', subtotal: '1.00', people: [,] }),
    (e) => e.code === 'BAD_PEOPLE' && /sparse/.test(e.message));
});

test('regression BUG-7: splitBill with sparse items throws named error, no self-invalid cert', () => {
  assert.throws(
    () => splitBill({ currency: 'USD', people: [{ name: 'Ana' }], items: [,] }),
    (e) => e.code === 'BAD_ITEMS' && /sparse/.test(e.message));
});

test('regression BUG-7: sparse sharedBy throws named error', () => {
  assert.throws(
    () => splitBill({
      currency: 'USD', people: [{ name: 'Ana' }],
      items: [{ label: 'x', amount: '1.00', sharedBy: [,] }],
    }),
    (e) => e.code === 'BAD_ITEMS' && /sparse/.test(e.message));
});

test('regression BUG-7: inherited input properties are not accepted', () => {
  const input = Object.create({ currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }] });
  assert.throws(() => splitBill(input), (e) => e.code === 'BAD_INPUT');
});

test('regression: result and certificate do not alias each other', () => {
  const r = splitBill({ currency: 'USD', subtotal: '10.00', people: [{ name: 'Ana' }] });
  r.people[0].totalMinor = '999999';
  r.stages[0].allocationsMinor[0] = '999999';
  assert.equal(verifyCertificate(r.certificate).ok, true);
});

// ---- BUG-8: names and currencies ---------------------------------------------
test('regression BUG-8: zero-width duplicate name is rejected', () => {
  assert.throws(
    () => splitBill({
      currency: 'USD', subtotal: '1.00',
      people: [{ name: 'Ana' }, { name: 'Ana\u200b' }],
    }),
    (e) => e.code === 'BAD_NAME');
});

test('regression BUG-8: invisible format characters in names are rejected', () => {
  for (const ch of ['\u200e', '\u2060', '\ufeff', '\u2028', '\u061c', '\u00ad']) {
    assert.throws(
      () => splitBill({
        currency: 'USD', subtotal: '1.00', people: [{ name: `Ana${ch}` }],
      }),
      (e) => e.code === 'BAD_NAME', `U+${ch.codePointAt(0).toString(16)}`);
  }
});

test('regression BUG-8: lone surrogate name is rejected', () => {
  assert.throws(
    () => splitBill({ currency: 'USD', subtotal: '1.00', people: [{ name: '\ud800' }] }),
    (e) => e.code === 'BAD_NAME');
});

test('regression BUG-8: currency lookalike uſd (long s) is rejected, not folded to USD', () => {
  assert.throws(
    () => splitBill({ currency: 'uſd', subtotal: '1.00', people: [{ name: 'Ana' }] }),
    (e) => e.code === 'BAD_CURRENCY');
});

test('regression GAP: CNY and INR splits work', () => {
  for (const currency of ['CNY', 'INR']) {
    const r = splitBill({
      currency, subtotal: '10.00', people: [{ name: 'Ana' }, { name: 'Ben' }],
    });
    assert.equal(r.grandTotal, '10.00');
    assert.equal(verifyCertificate(r.certificate).ok, true);
  }
});

test('regression: name length counts code points, not UTF-16 units', () => {
  const r = splitBill({
    currency: 'USD', subtotal: '1.00', people: [{ name: '🍕'.repeat(101) }],
  });
  assert.equal(r.grandTotal, '1.00');
});

// ---- magnitude caps ------------------------------------------------------------
test('regression: allocate total beyond 10^60 minor units is rejected', () => {
  assert.throws(() => allocate(10n ** 5000n, ['1', '1']),
    (e) => e.code === 'TOO_BIG');
});

test('regression: grand total beyond 10^60 minor units is rejected', () => {
  const big = `${'1'}${'0'.repeat(58)}.00`; // 10^60 minor units each
  assert.throws(
    () => splitBill({
      currency: 'USD', people: [{ name: 'Ana' }],
      items: [{ label: 'a', amount: big }, { label: 'b', amount: big }],
    }),
    (e) => e.code === 'TOO_BIG');
});

// ---- BUG-9: CLI strictness ------------------------------------------------------
test('regression BUG-9: bill flags combined with --input are rejected, not ignored', () => {
  const dir = tmp();
  const p = join(dir, 'bill.json');
  writeFileSync(p, '{"currency":"USD","subtotal":"10.00","people":[{"name":"Ana"}]}');
  const r = run('split', '--input', p, '--discount', '90', '--currency', 'JPY');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /cannot be combined/);
});

test('regression BUG-9: duplicate CLI flags are rejected', () => {
  const r = run('split', '--currency', 'USD', '--currency', 'JPY',
    '--total', '10.00', '--people', 'Ana');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /duplicate flag/);
});

test('regression BUG-9: demo with extra arguments is a usage error', () => {
  const r = run('demo', 'anything', '--bogus');
  assert.equal(r.status, 2);
});

test('regression BUG-9: flag-like flag value is rejected', () => {
  const r = run('split', '--currency', 'USD', '--total', '10.00', '--people', '--json');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /flag-like/);
});

test('regression BUG-9: --cert overwriting --input is rejected', () => {
  const dir = tmp();
  const p = join(dir, 'bill.json');
  writeFileSync(p, '{"currency":"USD","subtotal":"10.00","people":[{"name":"Ana"}]}');
  const r = run('split', '--input', p, '--cert', p);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /overwrite/);
});

test('regression BUG-9: duplicate JSON key in bill input is rejected (CLI)', () => {
  const dir = tmp();
  const p = join(dir, 'bill.json');
  writeFileSync(p, '{"currency":"USD","currency":"JPY","subtotal":"10.00","people":[{"name":"Ana"}]}');
  const r = run('split', '--input', p);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /duplicate key/);
});

// ---- Hostile review v2 (2026-12-19, 79/100) regressions ------------------
// BUG-V2-1: splitBill/verify hung on 200 weights with ~10^30 denominators
// (per-person gcd reduction of exact shares). Shares are now numerators
// over one common denominator; no per-person reduction happens.
for (const exp of [20n, 30n, 60n]) {
  test(`regression BUG-V2-1: 200 weights 1/(10^${exp}+i) split + verify, no hang`, () => {
    const b = 10n ** exp + 7n;
    const people = Array.from({ length: 200 }, (_, i) =>
      ({ name: 'P' + i, weight: '1/' + (b + BigInt(i) * 1000003n) }));
    const t0 = performance.now();
    const r = splitBill({ currency: 'USD', subtotal: '100.00', people });
    const splitMs = performance.now() - t0;
    assert.equal(r.grandTotal, '100.00');
    assertStageBounds(r);
    const t1 = performance.now();
    assert.equal(verifyCertificate(r.certificate).ok, true);
    const verifyMs = performance.now() - t1;
    assert.ok(splitMs < 10000, `split took ${splitMs}ms`);
    assert.ok(verifyMs < 10000, `verify took ${verifyMs}ms`);
  });
}

test('regression BUG-V2-1: denominator combinations beyond the split budget reject TOO_COMPLEX fast', () => {
  const b = 10n ** 100n + 7n;
  const people = Array.from({ length: 200 }, (_, i) =>
    ({ name: 'P' + i, weight: '1/' + (b + BigInt(i) * 1000003n) }));
  const t0 = performance.now();
  assert.throws(() => splitBill({ currency: 'USD', subtotal: '100.00', people }),
    (e) => e.code === 'TOO_COMPLEX');
  assert.ok(performance.now() - t0 < 10000);
});

test('regression BUG-V2-1: itemized huge-denominator weights split or reject named, never hang', () => {
  const b = 10n ** 60n + 7n;
  const people = Array.from({ length: 200 }, (_, i) =>
    ({ name: 'P' + i, weight: '1/' + (b + BigInt(i) * 1000003n) }));
  const items = Array.from({ length: 100 }, (_, i) => ({ label: 'i' + i, amount: '1.00' }));
  const t0 = performance.now();
  const r = splitBill({ currency: 'USD', people, items });
  assert.equal(verifyCertificate(r.certificate).ok, true);
  assert.ok(performance.now() - t0 < 10000);
});

// BUG-V2-3: certificate copied sharer names into every item (37.3 MB).
// sharedBy now normalizes to person indices.
test('regression BUG-V2-3: 2000 items x 199 long-named sharers, certificate stays small', () => {
  const people = Array.from({ length: 200 }, (_, i) =>
    ({ name: 'Person-' + i + '-' + 'x'.repeat(85) }));
  const items = Array.from({ length: 2000 }, (_, i) =>
    ({ label: 'item' + i, amount: '1.00', sharedBy: people.slice(0, 199).map((p) => p.name) }));
  const r = splitBill({ currency: 'USD', people, items });
  assert.deepEqual(r.certificate.input.items[0].sharedBy.slice(0, 3), [0, 1, 2]);
  const certBytes = JSON.stringify(r.certificate).length;
  assert.ok(certBytes < 3_000_000, `certificate is ${certBytes} bytes`);
  assert.equal(verifyCertificate(r.certificate).ok, true);
});

test('regression BUG-V2-3: sharedBy accepts person indices, rejects out-of-range', () => {
  const r = splitBill({ currency: 'USD',
    people: [{ name: 'Ana' }, { name: 'Ben' }],
    items: [{ label: 'x', amount: '10.00', sharedBy: [1] }] });
  assert.deepEqual(r.people.map((p) => p.total), ['0.00', '10.00']);
  assert.throws(() => splitBill({ currency: 'USD',
    people: [{ name: 'Ana' }],
    items: [{ label: 'x', amount: '1.00', sharedBy: [1] }] }),
    (e) => e.code === 'BAD_ITEMS');
  assert.throws(() => splitBill({ currency: 'USD',
    people: [{ name: 'Ana' }],
    items: [{ label: 'x', amount: '1.00', sharedBy: [0.5] }] }),
    (e) => e.code === 'BAD_ITEMS');
});

// Certificate format v3, but v2 certificates still verify (fixture
// issued by the v2 code, sharedBy by name, reduced exactShares).
const V2_CERT = JSON.parse('{"version":2,"kind":"exactsplit-certificate","input":{"currency":"USD","people":[{"name":"Ana","weight":"2"},{"name":"Ben","weight":"1"}],"items":[{"label":"Pizza","amount":"20.00"},{"label":"Salad","amount":"9.99","sharedBy":["Ana"]}],"discountPercent":"0","taxPercent":"33/4","tipPercent":"0","tipBase":"pre-tax"},"currency":"USD","exponent":2,"stages":[{"name":"subtotal","baseMinor":"2999","percent":null,"exactAmount":"2999","roundedMinor":"2999","allocationWeights":["2","1"],"exactShares":["6997/3","2000/3"],"allocationsMinor":["2332","667"]},{"name":"discount","baseMinor":"2999","percent":"0","exactAmount":"0","roundedMinor":"0","allocationWeights":["2332","667"],"exactShares":["0","0"],"allocationsMinor":["0","0"]},{"name":"tax","baseMinor":"2999","percent":"33/4","exactAmount":"98967/400","roundedMinor":"247","allocationWeights":["2332","667"],"exactShares":["19239/100","22011/400"],"allocationsMinor":["192","55"]},{"name":"tip","baseMinor":"2999","percent":"0","exactAmount":"0","roundedMinor":"0","allocationWeights":["2332","667"],"exactShares":["0","0"],"allocationsMinor":["0","0"]}],"people":[{"name":"Ana","weight":"2","subtotalMinor":"2332","discountMinor":"0","taxMinor":"192","tipMinor":"0","totalMinor":"2524","total":"25.24"},{"name":"Ben","weight":"1","subtotalMinor":"667","discountMinor":"0","taxMinor":"55","tipMinor":"0","totalMinor":"722","total":"7.22"}],"grandTotalMinor":"3246","grandTotal":"32.46","invariants":["sum of each stage allocations == that stage rounded total","every stage allocation is within <1 minor unit of its exact rational share","grand total == subtotal - discount + tax + tip, exactly, in minor units","sum of per-person totals == grand total"],"checksum":"362d799c08fde7a5ea0789fee29a8e50f3b34b7843bacc4d5d50a82d488ff57a"}');
test('regression: version-2 certificate still verifies under v3', () => {
  const v = verifyCertificate(clone(V2_CERT));
  assert.equal(v.ok, true, v.errors.join('; '));
});
test('regression: tampered version-2 certificate is INVALID', () => {
  const c = clone(V2_CERT);
  c.people[0].totalMinor = '2525';
  assert.equal(verifyCertificate(c).ok, false);
  const c2 = clone(V2_CERT);
  c2.input.items[1].sharedBy = ['Ben'];
  assert.equal(verifyCertificate(c2).ok, false);
  const c3 = clone(V2_CERT);
  c3.stages[0].exactShares[0] = '6998/3';
  assert.equal(verifyCertificate(c3).ok, false);
});

// S2/S3: remaining invisible-name impersonation characters.
for (const [label, ch] of [
  ['combining grapheme joiner U+034F', '\u034F'],
  ['variation selector U+FE0F', '\uFE0F'],
  ['tag character U+E0001', '\u{E0001}'],
  ['private use U+E000', '\uE000'],
  ['braille blank U+2800', '\u2800'],
  ['Hangul filler U+115F', '\u115F'],
  ['internal NBSP', '\u00A0'],
]) {
  test(`regression S2: name with ${label} is refused`, () => {
    assert.throws(() => splitBill({ currency: 'USD', subtotal: '1.00',
      people: [{ name: 'Ana' + ch + 'Ben' }] }),
      (e) => e.code === 'BAD_NAME');
  });
}
