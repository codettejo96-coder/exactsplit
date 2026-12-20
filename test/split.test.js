import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitBill, verifyCertificate, parseMoney } from '../src/exact.js';

const totals = (r) => r.people.map((p) => p.total);
const sumMinor = (r) => r.people.reduce((a, p) => a + BigInt(p.totalMinor), 0n);

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ------------------------------------------------------------------ golden splits
test('split golden: 10.00 USD three ways loses no cent', () => {
  const r = splitBill({ currency: 'USD', subtotal: '10.00',
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }] });
  assert.deepEqual(totals(r), ['3.34', '3.33', '3.33']);
  assert.equal(r.grandTotal, '10.00');
  assert.equal(sumMinor(r), 1000n);
});

test('split golden: weighted 2:1:1 of 10.01', () => {
  const r = splitBill({ currency: 'USD', subtotal: '10.01',
    people: [{ name: 'Ana', weight: '2' }, { name: 'Ben' }, { name: 'Citra' }] });
  assert.deepEqual(r.people.map((p) => p.totalMinor), ['501', '250', '250']);
});

test('split golden: JPY exponent 0, 1000 yen three ways', () => {
  const r = splitBill({ currency: 'JPY', subtotal: '1000',
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }] });
  assert.deepEqual(totals(r), ['334', '333', '333']);
  assert.equal(r.exponent, 0);
});

test('split golden: KWD exponent 3, 1.000 dinar three ways', () => {
  const r = splitBill({ currency: 'KWD', subtotal: '1.000',
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }] });
  assert.deepEqual(totals(r), ['0.334', '0.333', '0.333']);
  assert.equal(r.grandTotalMinor, '1000');
});

test('split golden: itemized with personal item, discount, tax, tip (README demo)', () => {
  const r = splitBill({
    currency: 'USD',
    people: [{ name: 'Ana', weight: '2' }, { name: 'Ben' }, { name: 'Citra' }],
    items: [
      { label: 'Pizza', amount: '20.00' },
      { label: 'Salad (Ana only)', amount: '9.99', sharedBy: ['Ana'] },
    ],
    discountPercent: '10', taxPercent: '8.25', tipPercent: '15',
  });
  assert.deepEqual(totals(r), ['22.18', '5.55', '5.54']);
  assert.equal(r.grandTotal, '33.27');
  // stage audit trail: exact rational recorded before rounding
  const discount = r.stages.find((s) => s.name === 'discount');
  assert.equal(discount.exactAmount, '2999/10');
  assert.equal(discount.roundedMinor, '300');
});

test('split golden: discount allocated in proportion to what each person ordered', () => {
  const r = splitBill({
    currency: 'USD',
    people: [{ name: 'Ana' }, { name: 'Ben' }],
    items: [
      { label: 'Steak', amount: '90.00', sharedBy: ['Ana'] },
      { label: 'Soup', amount: '10.00', sharedBy: ['Ben'] },
    ],
    discountPercent: '10',
  });
  assert.deepEqual(r.people.map((p) => p.discountMinor), ['900', '100']);
  assert.deepEqual(totals(r), ['81.00', '9.00']);
});

test('split golden: person who ordered nothing pays no tax or tip', () => {
  const r = splitBill({
    currency: 'USD',
    people: [{ name: 'Ana' }, { name: 'Ben' }],
    items: [{ label: 'Pizza', amount: '10.00', sharedBy: ['Ana'] }],
    taxPercent: '10', tipPercent: '20',
  });
  assert.deepEqual(totals(r), ['13.00', '0.00']);
});

test('split golden: 100% discount zeroes tax and tip bases too', () => {
  const r = splitBill({ currency: 'USD', subtotal: '50.00',
    people: [{ name: 'Ana' }, { name: 'Ben' }],
    discountPercent: '100', taxPercent: '10', tipPercent: '10' });
  assert.deepEqual(totals(r), ['0.00', '0.00']);
  assert.equal(r.grandTotalMinor, '0');
});

test('split golden: tip pre-tax vs post-tax differ exactly as documented', () => {
  const base = { currency: 'USD', subtotal: '100.00', people: [{ name: 'Ana' }],
    taxPercent: '10', tipPercent: '10' };
  assert.equal(splitBill({ ...base, tipBase: 'pre-tax' }).grandTotal, '120.00');
  assert.equal(splitBill({ ...base, tipBase: 'post-tax' }).grandTotal, '121.00');
  assert.equal(splitBill(base).grandTotal, '120.00'); // default pre-tax
});

test('split golden: stage rounding is half away from zero, recorded exactly', () => {
  // 2.50 * 1% tax = 2.5 cents exactly -> 3 (bankers rounding would give 2)
  const r = splitBill({ currency: 'USD', subtotal: '2.50', people: [{ name: 'Ana' }], taxPercent: '1' });
  const tax = r.stages.find((s) => s.name === 'tax');
  assert.equal(tax.exactAmount, '5/2');
  assert.equal(tax.roundedMinor, '3');
  assert.equal(r.grandTotal, '2.53');
});

test('split golden: half-cent discount rounds away from zero', () => {
  const r = splitBill({ currency: 'USD', subtotal: '0.05', people: [{ name: 'Ana' }], discountPercent: '10' });
  assert.equal(r.stages.find((s) => s.name === 'discount').roundedMinor, '1');
  assert.equal(r.grandTotal, '0.04');
});

test('split golden: refund item inside a normal bill', () => {
  const r = splitBill({
    currency: 'USD',
    people: [{ name: 'Ana' }, { name: 'Ben' }],
    items: [
      { label: 'Pizza', amount: '20.00' },
      { label: 'Wrong salad refund', amount: '-5.00', sharedBy: ['Ana'] },
    ],
    discountPercent: '10',
  });
  assert.deepEqual(r.people.map((p) => p.subtotalMinor), ['500', '1000']);
  assert.deepEqual(r.people.map((p) => p.discountMinor), ['50', '100']);
  assert.deepEqual(totals(r), ['4.50', '9.00']);
});

test('split golden: net refund split exactly undoes a charge', () => {
  const r = splitBill({ currency: 'USD', subtotal: '-10.00',
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }] });
  assert.deepEqual(totals(r), ['-3.34', '-3.33', '-3.33']);
  assert.equal(r.grandTotal, '-10.00');
});

test('split golden: zero subtotal with percents is all zeros, certificate valid', () => {
  const r = splitBill({ currency: 'USD', subtotal: '0.00',
    people: [{ name: 'Ana' }, { name: 'Ben' }],
    discountPercent: '10', taxPercent: '10', tipPercent: '10' });
  assert.deepEqual(totals(r), ['0.00', '0.00']);
  assert.equal(verifyCertificate(r.certificate).ok, true);
});

test('split golden: one cent, three people, with tax and tip still exact', () => {
  const r = splitBill({ currency: 'USD', subtotal: '0.01',
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }],
    taxPercent: '10', tipPercent: '10' });
  assert.equal(sumMinor(r), BigInt(r.grandTotalMinor));
  assert.equal(verifyCertificate(r.certificate).ok, true);
});

test('split golden: fractional weights 1/3 each', () => {
  const r = splitBill({ currency: 'USD', subtotal: '1.00',
    people: [{ name: 'Ana', weight: '1/3' }, { name: 'Ben', weight: '1/3' }, { name: 'Citra', weight: '1/3' }] });
  assert.deepEqual(totals(r), ['0.34', '0.33', '0.33']);
});

test('split golden: percent as exact fraction 33/4 = 8.25%', () => {
  const r = splitBill({ currency: 'USD', subtotal: '100.00', people: [{ name: 'Ana' }], taxPercent: '33/4' });
  assert.equal(r.grandTotal, '108.25');
});

test('split golden: generous tip over 100% is allowed up to documented cap', () => {
  const r = splitBill({ currency: 'USD', subtotal: '10.00', people: [{ name: 'Ana' }], tipPercent: '150' });
  assert.equal(r.grandTotal, '25.00');
});

test('split golden: emoji and Unicode names are welcome', () => {
  const r = splitBill({ currency: 'USD', subtotal: '3.00',
    people: [{ name: 'Ana 🍕' }, { name: '佐藤' }, { name: 'Zoë' }] });
  assert.deepEqual(totals(r), ['1.00', '1.00', '1.00']);
  assert.equal(verifyCertificate(r.certificate).ok, true);
});

test('split golden: huge subtotal 10^28 dollars stays exact', () => {
  const subtotal = '1' + '0'.repeat(28) + '.00';
  const r = splitBill({ currency: 'USD', subtotal,
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }], taxPercent: '10' });
  assert.equal(sumMinor(r), BigInt(r.grandTotalMinor));
  assert.equal(verifyCertificate(r.certificate).ok, true);
});

test('split determinism: identical input gives byte-identical certificate', () => {
  const input = { currency: 'USD', subtotal: '10.00', taxPercent: '8.25',
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }] };
  assert.equal(JSON.stringify(splitBill(input).certificate),
    JSON.stringify(splitBill(input).certificate));
});

test('split: sharedBy listing order does not change anyone\'s share', () => {
  const mk = (sharedBy) => splitBill({
    currency: 'USD',
    people: [{ name: 'Ana' }, { name: 'Ben' }, { name: 'Citra' }],
    items: [{ label: 'Pizza', amount: '10.00', sharedBy }],
  });
  assert.deepEqual(totals(mk(['Ana', 'Ben', 'Citra'])), totals(mk(['Citra', 'Ana', 'Ben'])));
});

test('split: people order is the documented final tie-break', () => {
  const mk = (names) => splitBill({ currency: 'USD', subtotal: '0.01',
    people: names.map((name) => ({ name })) });
  assert.deepEqual(totals(mk(['Ana', 'Ben'])), ['0.01', '0.00']);
  assert.deepEqual(totals(mk(['Ben', 'Ana'])), ['0.01', '0.00']); // Ben listed first now
});

test('split scale: 10000 people split with tax, exact and fast', () => {
  const people = Array.from({ length: 10000 }, (_, i) => ({ name: `P${i}` }));
  const t0 = performance.now();
  const r = splitBill({ currency: 'USD', subtotal: '9999.99', people, taxPercent: '8.25', tipPercent: '15' });
  const ms = performance.now() - t0;
  assert.equal(sumMinor(r), BigInt(r.grandTotalMinor));
  assert.ok(ms < 10000, `10000-person split took ${ms}ms`);
});

// ------------------------------------------------------------------ hostile input
const HOSTILE = [
  ['input null', null, /must be an object/],
  ['input array', [], /must be an object/],
  ['input string', 'bill', /must be an object/],
  ['unknown top-level key (typo guard)', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }], taxxPercent: '5' }, /unknown key/],
  ['both items and subtotal', { currency: 'USD', subtotal: '1.00', items: [{ label: 'x', amount: '1.00' }], people: [{ name: 'Ana' }] }, /exactly one/],
  ['neither items nor subtotal', { currency: 'USD', people: [{ name: 'Ana' }] }, /exactly one/],
  ['people empty', { currency: 'USD', subtotal: '1.00', people: [] }, /non-empty/],
  ['people not array', { currency: 'USD', subtotal: '1.00', people: 'Ana' }, /non-empty/],
  ['person not object', { currency: 'USD', subtotal: '1.00', people: ['Ana'] }, /must be an object/],
  ['person unknown key', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana', age: 3 }] }, /unknown key/],
  ['empty name', { currency: 'USD', subtotal: '1.00', people: [{ name: '' }] }, /must not be empty/],
  ['whitespace name', { currency: 'USD', subtotal: '1.00', people: [{ name: '   ' }] }, /must not be empty/],
  ['duplicate names', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }, { name: 'Ana' }] }, /duplicate/],
  ['duplicate after trim', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }, { name: ' Ana ' }] }, /duplicate/],
  ['duplicate after NFC normalization', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Café' }, { name: 'Cafe\u0301' }] }, /duplicate/],
  ['control character in name', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana\u0000' }] }, /control/],
  ['newline in name', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana\nBen' }] }, /control/],
  ['bidi override in name', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana\u202E' }] }, /control/],
  ['name too long', { currency: 'USD', subtotal: '1.00', people: [{ name: 'x'.repeat(201) }] }, /exceeds 200/],
  ['negative weight', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana', weight: '-1' }] }, /must not be negative/],
  ['all zero weights', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana', weight: '0' }] }, /all weights are zero/],
  ['weight as number', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana', weight: 2 }] }, /must be a string/],
  ['subtotal as number (float)', { currency: 'USD', subtotal: 10.5, people: [{ name: 'Ana' }] }, /must be a string/],
  ['unknown currency', { currency: 'XXX', subtotal: '1.00', people: [{ name: 'Ana' }] }, /unsupported currency/],
  ['discount over 100%', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }], discountPercent: '100.01' }, /exceeds the maximum of 100%/],
  ['negative discount', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }], discountPercent: '-5' }, /must not be negative/],
  ['negative tax', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }], taxPercent: '-1' }, /must not be negative/],
  ['tip over cap', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }], tipPercent: '1001' }, /exceeds the maximum of 1000%/],
  ['percent as number', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }], taxPercent: 8.25 }, /must be a string/],
  ['percent exponent notation', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }], taxPercent: '1e1' }, /not a plain decimal/],
  ['tipBase invalid', { currency: 'USD', subtotal: '1.00', people: [{ name: 'Ana' }], tipBase: 'after' }, /tipBase must be/],
  ['items empty', { currency: 'USD', items: [], people: [{ name: 'Ana' }] }, /non-empty/],
  ['item unknown key', { currency: 'USD', items: [{ label: 'x', amount: '1.00', qty: 2 }], people: [{ name: 'Ana' }] }, /unknown key/],
  ['item empty label', { currency: 'USD', items: [{ label: '', amount: '1.00' }], people: [{ name: 'Ana' }] }, /must not be empty/],
  ['item amount as number', { currency: 'USD', items: [{ label: 'x', amount: 1.5 }], people: [{ name: 'Ana' }] }, /must be a string/],
  ['sharedBy unknown person', { currency: 'USD', items: [{ label: 'x', amount: '1.00', sharedBy: ['Zed'] }], people: [{ name: 'Ana' }] }, /unknown person/],
  ['sharedBy duplicate', { currency: 'USD', items: [{ label: 'x', amount: '1.00', sharedBy: ['Ana', 'Ana'] }], people: [{ name: 'Ana' }] }, /twice/],
  ['sharedBy empty', { currency: 'USD', items: [{ label: 'x', amount: '1.00', sharedBy: [] }], people: [{ name: 'Ana' }] }, /non-empty/],
  ['item shared only by zero-weight person', { currency: 'USD', items: [{ label: 'x', amount: '1.00', sharedBy: ['Ana'] }], people: [{ name: 'Ana', weight: '0' }, { name: 'Ben' }] }, /zero-weight/],
  ['net refund with tax percent', { currency: 'USD', subtotal: '-10.00', people: [{ name: 'Ana' }], taxPercent: '10' }, /net-refund/],
  ['net refund with discount percent', { currency: 'USD', subtotal: '-10.00', people: [{ name: 'Ana' }], discountPercent: '10' }, /net-refund/],
  ['too many people', { currency: 'USD', subtotal: '1.00', people: Array.from({ length: 10001 }, (_, i) => ({ name: `P${i}` })) }, /at most 10000/],
];
for (const [name, input, pattern] of HOSTILE) {
  test(`split hostile: ${name} rejected with named reason`, () => {
    assert.throws(() => splitBill(input), pattern);
  });
}

// ------------------------------------------------------------------ fuzz: whole bills
for (let seed = 201; seed <= 220; seed++) {
  test(`bill fuzz seed ${seed}: 100 random bills exact, certificate valid, totals parse back`, () => {
    const rand = rng(seed * 31);
    const currencies = ['USD', 'JPY', 'KWD', 'EUR'];
    for (let c = 0; c < 100; c++) {
      const currency = currencies[Math.floor(rand() * currencies.length)];
      const exp = { USD: 2, JPY: 0, KWD: 3, EUR: 2 }[currency];
      const n = 1 + Math.floor(rand() * 8);
      const people = Array.from({ length: n }, (_, i) => ({
        name: `P${i}`,
        weight: String(Math.floor(rand() * 4)), // includes zero weights
      }));
      if (people.every((p) => p.weight === '0')) people[0].weight = '1';
      const minor = Math.floor(rand() * 100000);
      const subtotal = exp === 0 ? String(minor)
        : `${Math.floor(minor / 10 ** exp)}.${String(minor % 10 ** exp).padStart(exp, '0')}`;
      const r = splitBill({
        currency, subtotal, people,
        discountPercent: String(Math.floor(rand() * 101)),
        taxPercent: `${Math.floor(rand() * 20)}.${Math.floor(rand() * 100)}`,
        tipPercent: String(Math.floor(rand() * 31)),
        tipBase: rand() < 0.5 ? 'pre-tax' : 'post-tax',
      });
      assert.equal(sumMinor(r), BigInt(r.grandTotalMinor), 'people must sum to grand total');
      for (const st of r.stages) {
        assert.equal(st.allocationsMinor.reduce((a, x) => a + BigInt(x), 0n),
          BigInt(st.roundedMinor), `stage ${st.name} must sum exactly`);
      }
      for (const p of r.people) {
        assert.equal(parseMoney(p.total, currency), BigInt(p.totalMinor));
        if (p.weight === '0') assert.equal(p.totalMinor, '0', 'zero weight pays zero');
      }
      const v = verifyCertificate(r.certificate);
      assert.equal(v.ok, true, v.errors.join('; '));
    }
  });
}

for (let seed = 301; seed <= 310; seed++) {
  test(`itemized fuzz seed ${seed}: 100 random itemized bills exact + certificate valid`, () => {
    const rand = rng(seed * 17);
    for (let c = 0; c < 100; c++) {
      const n = 2 + Math.floor(rand() * 5);
      const people = Array.from({ length: n }, (_, i) => ({ name: `P${i}` }));
      const items = Array.from({ length: 1 + Math.floor(rand() * 6) }, (_, i) => {
        const cents = Math.floor(rand() * 5000);
        const sharedBy = people.filter(() => rand() < 0.6).map((p) => p.name);
        return {
          label: `item${i}`,
          amount: `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`,
          ...(sharedBy.length ? { sharedBy } : {}),
        };
      });
      const r = splitBill({ currency: 'USD', people, items,
        discountPercent: String(Math.floor(rand() * 51)),
        taxPercent: '8.25', tipPercent: '15' });
      assert.equal(sumMinor(r), BigInt(r.grandTotalMinor));
      assert.equal(verifyCertificate(r.certificate).ok, true);
    }
  });
}
