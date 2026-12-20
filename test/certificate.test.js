import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitBill, verifyCertificate } from '../src/exact.js';

function sampleCert() {
  return splitBill({
    currency: 'USD',
    people: [{ name: 'Ana', weight: '2' }, { name: 'Ben' }, { name: 'Citra' }],
    items: [
      { label: 'Pizza', amount: '20.00' },
      { label: 'Salad', amount: '9.99', sharedBy: ['Ana'] },
    ],
    discountPercent: '10', taxPercent: '8.25', tipPercent: '15',
  }).certificate;
}
const clone = (o) => JSON.parse(JSON.stringify(o));
// Flip the last digit of a numeric string: the smallest possible tamper.
const flipDigit = (s) => s.slice(0, -1) + String((Number(s.slice(-1)) + 1) % 10);

test('certificate: freshly issued certificate verifies', () => {
  const v = verifyCertificate(sampleCert());
  assert.equal(v.ok, true, v.errors.join('; '));
  assert.deepEqual(v.errors, []);
});

test('certificate: survives JSON round-trip (no BigInt leaks)', () => {
  assert.equal(verifyCertificate(clone(sampleCert())).ok, true);
});

test('certificate: checksum is sha256 hex', () => {
  assert.match(sampleCert().checksum, /^[0-9a-f]{64}$/);
});

test('certificate: verify does not mutate the certificate', () => {
  const cert = sampleCert();
  const before = JSON.stringify(cert);
  verifyCertificate(cert);
  assert.equal(JSON.stringify(cert), before);
});

test('certificate: itemized subtotal records accumulated exact shares (never null)', () => {
  const cert = sampleCert();
  // Pizza 2000 shared 2:1:1 -> 1000/500/500; Salad 999 Ana only.
  // Exact shares are numerators over one common denominator (v3).
  assert.deepEqual(cert.stages[0].exactShareNumerators, ['1999', '500', '500']);
  assert.equal(cert.stages[0].exactShareDenominator, '1');
  assert.equal(cert.version, 3);
  assert.deepEqual(cert.input.items[1].sharedBy, [0]); // indices, not names
  assert.equal(verifyCertificate(cert).ok, true);
});

test('certificate: simple split records exact shares for the subtotal stage', () => {
  const cert = splitBill({ currency: 'USD', subtotal: '10.00',
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }] }).certificate;
  assert.deepEqual(cert.stages[0].exactShareNumerators, ['1000', '1000', '1000']);
  assert.equal(cert.stages[0].exactShareDenominator, '3');
  assert.equal(verifyCertificate(cert).ok, true);
});

// Every single-digit tamper, in every field that carries a number or a
// decision, must be rejected. This is the headline claim, so it is tested
// field by field rather than sampled.
const MUTATIONS = [
  ['grandTotalMinor last digit', (c) => { c.grandTotalMinor = flipDigit(c.grandTotalMinor); }],
  ['grandTotal formatted', (c) => { c.grandTotal = flipDigit(c.grandTotal); }],
  ['person totalMinor', (c) => { c.people[0].totalMinor = flipDigit(c.people[0].totalMinor); }],
  ['person subtotalMinor', (c) => { c.people[1].subtotalMinor = flipDigit(c.people[1].subtotalMinor); }],
  ['person discountMinor', (c) => { c.people[0].discountMinor = flipDigit(c.people[0].discountMinor); }],
  ['person taxMinor', (c) => { c.people[2].taxMinor = flipDigit(c.people[2].taxMinor); }],
  ['person tipMinor', (c) => { c.people[1].tipMinor = flipDigit(c.people[1].tipMinor); }],
  ['person name', (c) => { c.people[0].name = 'Eve'; }],
  ['person weight', (c) => { c.people[0].weight = '3'; }],
  ['stage roundedMinor', (c) => { c.stages[1].roundedMinor = flipDigit(c.stages[1].roundedMinor); }],
  ['stage baseMinor', (c) => { c.stages[2].baseMinor = flipDigit(c.stages[2].baseMinor); }],
  ['stage exactAmount', (c) => { c.stages[1].exactAmount = flipDigit(c.stages[1].exactAmount); }],
  ['stage allocation', (c) => { c.stages[3].allocationsMinor[0] = flipDigit(c.stages[3].allocationsMinor[0]); }],
  ['stage exactShareNumerator', (c) => { c.stages[3].exactShareNumerators[0] = flipDigit(c.stages[3].exactShareNumerators[0]); }],
  ['stage exactShareDenominator', (c) => { c.stages[3].exactShareDenominator = flipDigit(c.stages[3].exactShareDenominator); }],
  ['stage allocationWeight', (c) => { c.stages[1].allocationWeights[0] = flipDigit(c.stages[1].allocationWeights[0]); }],
  ['stage percent', (c) => { c.stages[2].percent = flipDigit(c.stages[2].percent); }],
  ['input item amount', (c) => { c.input.items[0].amount = flipDigit(c.input.items[0].amount); }],
  ['input item sharedBy', (c) => { c.input.items[1].sharedBy = [1]; }],
  ['input discountPercent', (c) => { c.input.discountPercent = '11'; }],
  ['input tipBase', (c) => { c.input.tipBase = 'post-tax'; }],
  ['input person weight', (c) => { c.input.people[0].weight = '1'; }],
  ['currency', (c) => { c.currency = 'EUR'; }],
  ['exponent', (c) => { c.exponent = 3; }],
  ['version', (c) => { c.version = 99; }],
  ['kind', (c) => { c.kind = 'receipt'; }],
  ['invariants text', (c) => { c.invariants[0] = 'trust me'; }],
  ['checksum digit', (c) => { c.checksum = flipDigit(c.checksum); }],
  ['extra field added', (c) => { c.note = 'paid in full'; }],
  ['field removed', (c) => { delete c.grandTotal; }],
  ['people reordered', (c) => { c.people.reverse(); }],
  ['stages reordered', (c) => { c.stages.reverse(); }],
  ['allocation moved between people (sum preserved)', (c) => {
    const a = c.stages[3].allocationsMinor;
    a[0] = String(BigInt(a[0]) + 1n);
    a[1] = String(BigInt(a[1]) - 1n);
  }],
];
for (const [name, mutate] of MUTATIONS) {
  test(`certificate tamper rejected: ${name}`, () => {
    const cert = clone(sampleCert());
    mutate(cert);
    const v = verifyCertificate(cert);
    assert.equal(v.ok, false, `tamper "${name}" was accepted`);
    assert.ok(v.errors.length > 0, 'rejection must name a reason');
  });
}

test('certificate tamper: rejection reasons are specific, not a bare false', () => {
  const cert = clone(sampleCert());
  cert.grandTotalMinor = flipDigit(cert.grandTotalMinor);
  const v = verifyCertificate(cert);
  assert.ok(v.errors.some((e) => /checksum|grand total|recomputation/.test(e)), v.errors.join('; '));
});

// Hostile certificates must fail closed, never throw.
const HOSTILE_CERTS = [
  ['null', null], ['array', []], ['string', 'cert'], ['number', 42],
  ['empty object', {}],
  ['kind only', { kind: 'exactsplit-certificate' }],
  ['checksum not hex', { ...clone(sampleCert()), checksum: 'zzzz' }],
  ['checksum missing', (() => { const c = clone(sampleCert()); delete c.checksum; return c; })()],
  ['stages not array', { ...clone(sampleCert()), stages: 'four' }],
  ['stages wrong length', { ...clone(sampleCert()), stages: [] }],
  ['people empty', { ...clone(sampleCert()), people: [] }],
  ['people not array', { ...clone(sampleCert()), people: 'Ana' }],
  ['grand total not integer string', { ...clone(sampleCert()), grandTotalMinor: '33.27' }],
  ['grand total as float number', { ...clone(sampleCert()), grandTotalMinor: 3327 }],
  ['allocation as float', (() => { const c = clone(sampleCert()); c.stages[0].allocationsMinor[0] = 19.99; return c; })()],
  ['input invalid (no people)', { ...clone(sampleCert()), input: { currency: 'USD', subtotal: '1.00', people: [] } }],
  ['input missing', (() => { const c = clone(sampleCert()); delete c.input; return c; })()],
  ['huge string field', { ...clone(sampleCert()), grandTotalMinor: '9'.repeat(5000) }],
  ['exactShareNumerator garbage', (() => { const c = clone(sampleCert()); c.stages[1].exactShareNumerators[0] = 'banana'; return c; })()],
  ['nested nulls', { kind: 'exactsplit-certificate', version: 1, stages: [null, null, null, null], people: [null] }],
];
for (const [name, cert] of HOSTILE_CERTS) {
  test(`certificate hostile: ${name} fails closed without throwing`, () => {
    let v;
    assert.doesNotThrow(() => { v = verifyCertificate(cert); });
    assert.equal(v.ok, false);
    assert.ok(v.errors.length > 0);
  });
}

test('certificate honesty: a certificate for a different bill verifies as that bill (not a signature)', () => {
  // Documented limitation: verify proves internal exactness + untampered
  // since issuance, not who issued it. A genuinely different split has its
  // own valid certificate.
  const other = splitBill({ currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }] }).certificate;
  assert.equal(verifyCertificate(other).ok, true);
});
