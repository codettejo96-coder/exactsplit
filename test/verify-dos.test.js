import test from 'node:test';
import assert from 'node:assert/strict';
import { splitBill, verifyCertificate } from '../src/exact.js';

test('BUG-V3-1 forged cert 1M allocations rejected fast by cap', () => {
  const cert = splitBill({currency:'USD',people:[{name:'Ana'},{name:'Ben'}],subtotal:'10.00'}).certificate;
  const forged = JSON.parse(JSON.stringify(cert));
  forged.stages[0].allocationsMinor = Array(1_000_000).fill('1');
  forged.stages[0].exactShareNumerators = Array(1_000_000).fill('0');
  forged.stages[0].exactShareDenominator = '9'.repeat(40000);
  const t0 = Date.now(); const r = verifyCertificate(forged);
  assert.equal(r.ok,false); assert.ok(Date.now()-t0 < 3000, `${Date.now()-t0}ms`);
  assert.ok(r.errors.some(e=>e.includes('cap')));
});
test('BUG-V3-1 people over cap rejected', () => {
  const cert = splitBill({currency:'USD',people:[{name:'Ana'}],subtotal:'1.00'}).certificate;
  const f = JSON.parse(JSON.stringify(cert));
  f.people = Array(20000).fill(f.people[0]);
  const r = verifyCertificate(f); assert.equal(r.ok,false);
});
test('name polish: unicode space, format control, combining-only rejected', () => {
  for (const name of ['Ana\u2003Ben','Ana\u206ABen','\u0301','Ana\u180F']) {
    assert.throws(()=>splitBill({currency:'USD',people:[{name}],subtotal:'1.00'}), /BAD_NAME|contains|combining/);
  }
});

test('BUG-V4-1 every length-bounded field pre-capped fast', () => {
  const base = splitBill({currency:'USD',people:[{name:'Ana'}],subtotal:'1.00'}).certificate;
  const cases = [
    c => { c.stages[0].allocationWeights = Array(5_000_000).fill(1); },
    c => { c.input.items = Array(1_000_000).fill({label:'x',amount:'1.00'}); },
    c => { c.invariants = Array(2_000_000).fill('x'); },
    c => { c.stages = new Array(100_000_000); },
  ];
  for (const mutate of cases) {
    const f = JSON.parse(JSON.stringify(base)); mutate(f);
    const t0 = Date.now(); const r = verifyCertificate(f);
    assert.equal(r.ok, false);
    assert.ok(Date.now() - t0 < 3000, `${Date.now()-t0}ms`);
  }
});

// BUG-V4-3: the verify-DoS class, fourth placement. Per-field pre-caps
// missed sharedBy and unknown fields; the structural gate must reject
// a giant structure ANYWHERE off-schema (or over a schema cap) before
// the JSON-value walk, measured in CPU time so a loaded VM cannot
// flake the bound. Payloads are built before timing starts.
test('BUG-V4-3 giant structure anywhere rejected <100ms CPU by structural gate', () => {
  const base = splitBill({ currency: 'USD', people: [{ name: 'Ana' }, { name: 'Ben' }],
    items: [{ label: 'Pizza', amount: '20.00', sharedBy: ['Ana'] }],
    taxPercent: '8.25' }).certificate;
  const big = () => Array(5_000_000).fill(1);
  const cases = [
    c => { c.input.items[0].sharedBy = big(); },
    c => { c.junk = big(); },
    c => { c.people[0].junk = big(); },
    c => { c.stages[0].junk = big(); },
    c => { c.input.junk = big(); },
    c => { c.stages[0].allocationWeights[0] = { junk: big() }; },
    c => { c.people.extra = big(); },
    c => { c.checksum = 'a'.repeat(30_000_000); },
  ];
  for (const mutate of cases) {
    const f = JSON.parse(JSON.stringify(base)); mutate(f);
    const t0 = process.cpuUsage(); const r = verifyCertificate(f);
    const cpu = process.cpuUsage(t0);
    const cpuMs = (cpu.user + cpu.system) / 1000;
    assert.equal(r.ok, false);
    assert.ok(cpuMs < 100, `${cpuMs.toFixed(1)}ms CPU: ${r.errors[0]}`);
  }
  // The genuine certificate the payloads were mutated from still verifies.
  assert.equal(verifyCertificate(JSON.parse(JSON.stringify(base))).ok, true);
});

test('BUG-V4-3 splitBill sharedBy length cap precedes dense-array scan', () => {
  const bill = { currency: 'USD', people: [{ name: 'Ana' }],
    items: [{ label: 'x', amount: '1.00', sharedBy: Array(5_000_000).fill('Ana') }] };
  const t0 = process.cpuUsage();
  assert.throws(() => splitBill(bill), (e) => e.code === 'TOO_MANY');
  const cpu = process.cpuUsage(t0);
  assert.ok((cpu.user + cpu.system) / 1000 < 100, 'sharedBy cap must be O(1)');
});

// Hostile re-verify 2026-12-20 §3-§4: amplification INSIDE the caps.
// A maximum-size sharedBy (2M entries, schema-legal shape) made verify
// cost 5.1s CPU in the descriptor-object walk; 1M foreign object keys
// made splitBill cost 5.5-6.0s in checkPlainObject descriptors; giant
// names / brief() echoes paid regex+spread / full JSON.stringify before
// their caps fired. Bounds below are CPU time (loaded-VM proof) with
// wide margins over the fixed costs (~0.4-0.7s / ~0.5s / ~0ms).
const cpuMs = (fn) => {
  const t0 = process.cpuUsage();
  let out; let err;
  try { out = fn(); } catch (e) { err = e; }
  const c = process.cpuUsage(t0);
  return { ms: (c.user + c.system) / 1000, out, err };
};

test('§3 verify sharedBy 2M entries (in-cap) <2s CPU, still INVALID', () => {
  const base = splitBill({ currency: 'USD', people: [{ name: 'Ana' }, { name: 'Ben' }],
    items: [{ label: 'Pizza', amount: '20.00', sharedBy: ['Ana'] }] }).certificate;
  const f = JSON.parse(JSON.stringify(base));
  f.input.items[0].sharedBy = Array(2_000_000).fill(0);
  const { ms, out } = cpuMs(() => verifyCertificate(f));
  assert.equal(out.ok, false);
  assert.ok(ms < 2000, `${ms.toFixed(0)}ms CPU`);
  assert.equal(verifyCertificate(JSON.parse(JSON.stringify(base))).ok, true);
});

test('§3 small-array accessor/extra/non-enumerable still rejected exactly', () => {
  const base = splitBill({ currency: 'USD', people: [{ name: 'Ana' }, { name: 'Ben' }],
    items: [{ label: 'Pizza', amount: '20.00', sharedBy: ['Ana'] }] }).certificate;
  const clone = () => JSON.parse(JSON.stringify(base));
  let f = clone();
  Object.defineProperty(f.input.items[0].sharedBy, '0', { get: () => 0, enumerable: true });
  assert.equal(verifyCertificate(f).ok, false);
  f = clone(); f.people.extra = [1];
  assert.equal(verifyCertificate(f).ok, false);
  f = clone(); Object.defineProperty(f.people, 'extra', { value: 1, enumerable: false });
  assert.equal(verifyCertificate(f).ok, false);
  f = clone(); Object.defineProperty(f, 'junk', { value: 1, enumerable: false });
  assert.equal(verifyCertificate(f).ok, false);
});

test('§4 splitBill 1M foreign keys (input and people[0]) <2s CPU, UNKNOWN_KEY', () => {
  const input = { currency: 'USD', people: [{ name: 'Ana' }], subtotal: '1.00' };
  for (let i = 0; i < 1_000_000; i++) input['junk' + i] = 1;
  let r = cpuMs(() => splitBill(input));
  assert.equal(r.err?.code, 'UNKNOWN_KEY');
  assert.ok(r.ms < 2000, `${r.ms.toFixed(0)}ms CPU`);
  const person = { name: 'Ana' };
  for (let i = 0; i < 1_000_000; i++) person['junk' + i] = 1;
  r = cpuMs(() => splitBill({ currency: 'USD', people: [person], subtotal: '1.00' }));
  assert.equal(r.err?.code, 'UNKNOWN_KEY');
  assert.ok(r.ms < 2000, `${r.ms.toFixed(0)}ms CPU`);
  // Non-enumerable flood is caught too (own-names count), same bound.
  const hidden = { currency: 'USD', people: [{ name: 'Ana' }], subtotal: '1.00' };
  for (let i = 0; i < 200_000; i++) {
    Object.defineProperty(hidden, 'junk' + i, { value: 1, enumerable: false });
  }
  r = cpuMs(() => splitBill(hidden));
  assert.equal(r.err?.code, 'BAD_INPUT');
  assert.ok(r.ms < 2000, `${r.ms.toFixed(0)}ms CPU`);
});

test('§4 giant name rejected by length first; padded/astral names unchanged', () => {
  const giant = 'A'.repeat(30_000_000);
  let r = cpuMs(() => splitBill({ currency: 'USD', people: [{ name: giant }], subtotal: '1.00' }));
  assert.equal(r.err?.code, 'BAD_NAME');
  assert.ok(r.ms < 200, `${r.ms.toFixed(0)}ms CPU`);
  // Heavily padded short name was and stays valid; invisible char in
  // the padding was and stays BAD_NAME.
  const padded = splitBill({ currency: 'USD',
    people: [{ name: ' '.repeat(100_000) + 'Ana' + ' '.repeat(100_000) }], subtotal: '1.00' });
  assert.equal(padded.people[0].name, 'Ana');
  assert.throws(() => splitBill({ currency: 'USD',
    people: [{ name: '\uFEFF' + ' '.repeat(100_000) + 'Ana' }], subtotal: '1.00' }),
    (e) => e.code === 'BAD_NAME');
  // 200 astral code points (400 UTF-16 units) valid; 201 rejected.
  assert.equal(splitBill({ currency: 'USD',
    people: [{ name: '🍕'.repeat(200) }], subtotal: '1.00' }).people[0].total, '1.00');
  assert.throws(() => splitBill({ currency: 'USD',
    people: [{ name: '🍕'.repeat(201) }], subtotal: '1.00' }),
    (e) => e.code === 'BAD_NAME');
});

test('§4 brief() truncates before serializing (giant currency/tipBase/key)', () => {
  const giant = 'A'.repeat(30_000_000);
  let r = cpuMs(() => splitBill({ currency: giant, people: [{ name: 'Ana' }], subtotal: '1.00' }));
  assert.equal(r.err?.code, 'BAD_CURRENCY');
  assert.ok(r.ms < 100, `${r.ms.toFixed(0)}ms CPU`);
  assert.ok(r.err.message.length < 300, 'error message must stay truncated');
  r = cpuMs(() => splitBill({ currency: 'USD', people: [{ name: 'Ana' }],
    subtotal: '1.00', tipBase: Array(5_000_000).fill(1) }));
  assert.equal(r.err?.code, 'BAD_INPUT');
  assert.ok(r.ms < 100, `${r.ms.toFixed(0)}ms CPU`);
  const input = { currency: 'USD', people: [{ name: 'Ana' }], subtotal: '1.00' };
  input[giant] = 1;
  r = cpuMs(() => splitBill(input));
  assert.equal(r.err?.code, 'UNKNOWN_KEY');
  assert.ok(r.ms < 100, `${r.ms.toFixed(0)}ms CPU`);
  assert.ok(r.err.message.length < 300, 'error message must stay truncated');
});
