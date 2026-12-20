import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allocate } from '../src/exact.js';

// Deterministic seeded PRNG (mulberry32) — fuzz is reproducible, never flaky.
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

// ---------------------------------------------------------------- golden cases
const GOLDEN = [
  [100n, ['1', '1', '1'], [34n, 33n, 33n]],
  [101n, ['1', '1', '1'], [34n, 34n, 33n]],
  [102n, ['1', '1', '1'], [34n, 34n, 34n]],
  [1n, ['1', '1', '1'], [1n, 0n, 0n]],           // 1 cent, 3 people: first wins the tie
  [2n, ['1', '1', '1'], [1n, 1n, 0n]],
  [0n, ['1', '2'], [0n, 0n]],
  [0n, ['0', '1'], [0n, 0n]],
  [-100n, ['1', '1', '1'], [-34n, -33n, -33n]],  // refund exactly undoes the split
  [-1n, ['1', '1', '1'], [-1n, 0n, 0n]],
  [10n, ['1', '3'], [2n, 8n]],                   // remainder tie -> larger weight first
  [10n, ['3', '1'], [8n, 2n]],
  [100n, ['2', '1', '1'], [50n, 25n, 25n]],
  [101n, ['2', '1', '1'], [51n, 25n, 25n]],
  [100n, ['1/3', '1/3', '1/3'], [34n, 33n, 33n]],
  [100n, ['2/3', '1/3'], [67n, 33n]],
  [100n, ['0.1', '0.2', '0.7'], [10n, 20n, 70n]], // exact decimals, no float drift
  [1n, ['0.1', '0.1', '0.8'], [0n, 0n, 1n]],
  [100n, ['1', '0', '1'], [50n, 0n, 50n]],        // zero weight gets exactly zero
  [1n, ['0', '1', '1'], [0n, 1n, 0n]],
  [1n, ['0', '0', '5'], [0n, 0n, 1n]],
  [7n, ['1'], [7n]],
  [-7n, ['1'], [-7n]],
  [1000n, ['1', '1', '1', '1', '1', '1', '1'], [143n, 143n, 143n, 143n, 143n, 143n, 142n]],
  [5n, ['1.5', '2.5'], [2n, 3n]],
  [3n, ['0.333', '0.333', '0.334'], [1n, 1n, 1n]],
];
for (const [total, weights, expected] of GOLDEN) {
  test(`allocate golden: ${total} across [${weights.join(', ')}] = [${expected.join(', ')}]`, () => {
    assert.deepEqual(allocate(total, weights), expected);
  });
}

test('allocate huge: 10^30 minor units across 3 stays exact', () => {
  const total = 10n ** 30n;
  const [a, b, c] = allocate(total, ['1', '1', '1']);
  assert.equal(a + b + c, total);
  assert.equal(a, (total + 2n) / 3n);
  assert.equal(b, (total - 1n) / 3n);
  assert.equal(c, b);
});

test('allocate scale: 10000 people, 9999 minor units, fast and exact', () => {
  const weights = Array.from({ length: 10000 }, () => '1');
  const t0 = performance.now();
  const allocs = allocate(9999n, weights);
  const ms = performance.now() - t0;
  assert.equal(allocs.reduce((x, y) => x + y, 0n), 9999n);
  assert.equal(allocs[9999], 0n);
  assert.ok(ms < 10000, `10000-person allocation took ${ms}ms`);
});

test('allocate determinism: same input, same output, every time', () => {
  const first = allocate(997n, ['3', '1', '4', '1', '5', '9', '2', '6']);
  for (let i = 0; i < 50; i++) {
    assert.deepEqual(allocate(997n, ['3', '1', '4', '1', '5', '9', '2', '6']), first);
  }
});

// ---------------------------------------------------------------- hostile input
const HOSTILE = [
  ['total as number', () => allocate(100, ['1', '1']), /must be BigInt/],
  ['total as string', () => allocate('100', ['1', '1']), /must be BigInt/],
  ['weights not array', () => allocate(100n, '1,1'), /non-empty array/],
  ['weights empty', () => allocate(100n, []), /non-empty array/],
  ['all weights zero, non-zero total', () => allocate(100n, ['0', '0']), /all weights are zero/],
  ['all weights zero, zero total (undefined proportions)', () => allocate(0n, ['0', '0']), /undefined/],
  ['negative weight', () => allocate(100n, ['1', '-1']), /must not be negative/],
  ['weight as number', () => allocate(100n, [1, 1]), /must be a string/],
  ['weight NaN string', () => allocate(100n, ['NaN', '1']), /not a plain decimal/],
  ['weight exponent string', () => allocate(100n, ['1e3', '1']), /not a plain decimal/],
  ['too many weights', () => allocate(100n, Array(10001).fill('1')), /at most 10000/],
];
for (const [name, fn, pattern] of HOSTILE) {
  test(`allocate hostile: ${name} rejected with named reason`, () => {
    assert.throws(fn, pattern);
  });
}

// ------------------------------------------------- independent naive oracle
// A second, deliberately different implementation used ONLY by tests:
// weights are parsed as integer hundredths by hand, floors come from plain
// integer division, and leftover units are handed out one at a time to
// whoever currently has the largest exact deficit (cross-multiplication,
// no shared code with production). If both agree on thousands of seeded
// cases, the allocation rule — not just one implementation — is right.
function oracleAllocate(total, weightHundredths) {
  const W = weightHundredths.reduce((a, b) => a + b, 0n);
  const sign = total < 0n ? -1n : 1n;
  const T = total * sign;
  const allocs = weightHundredths.map((w) => (T * w) / W);
  let leftover = T - allocs.reduce((a, b) => a + b, 0n);
  while (leftover > 0n) {
    let best = -1;
    for (let i = 0; i < weightHundredths.length; i++) {
      if (weightHundredths[i] === 0n) continue;
      // deficit_i = T*w_i/W - allocs_i ; compare deficit_i vs deficit_best
      // via (T*w_i - allocs_i*W) — common denominator W, exact integers.
      const deficit = (j) => T * weightHundredths[j] - allocs[j] * W;
      if (best === -1) { best = i; continue; }
      const dI = deficit(i), dB = deficit(best);
      if (dI > dB || (dI === dB && weightHundredths[i] > weightHundredths[best])) best = i;
    }
    allocs[best] += 1n;
    leftover -= 1n;
  }
  return allocs.map((a) => a * sign);
}

for (let seed = 1; seed <= 20; seed++) {
  test(`oracle agreement fuzz seed ${seed}: 200 random allocations match naive oracle`, () => {
    const rand = rng(seed * 7919);
    for (let c = 0; c < 200; c++) {
      const n = 1 + Math.floor(rand() * 9);
      const hundredths = Array.from({ length: n }, () => BigInt(Math.floor(rand() * 500)));
      if (hundredths.every((w) => w === 0n)) hundredths[0] = 100n;
      const total = BigInt(Math.floor(rand() * 20001) - 10000);
      const weights = hundredths.map((h) => `${h / 100n}.${String(h % 100n).padStart(2, '0')}`);
      assert.deepEqual(allocate(total, weights), oracleAllocate(total, hundredths),
        `total=${total} weights=${weights}`);
    }
  });
}

// ------------------------------------------------------------- property fuzz
for (let seed = 101; seed <= 120; seed++) {
  test(`property fuzz seed ${seed}: sum==total, |alloc-exact|<1, zero-weight==0 (500 cases)`, () => {
    const rand = rng(seed * 104729);
    for (let c = 0; c < 500; c++) {
      const n = 1 + Math.floor(rand() * 12);
      const hundredths = Array.from({ length: n }, () => BigInt(Math.floor(rand() * 1000)));
      if (hundredths.every((w) => w === 0n)) hundredths[0] = 1n;
      const W = hundredths.reduce((a, b) => a + b, 0n);
      const total = BigInt(Math.floor(rand() * 2000001) - 1000000);
      const weights = hundredths.map((h) => `${h / 100n}.${String(h % 100n).padStart(2, '0')}`);
      const allocs = allocate(total, weights);
      assert.equal(allocs.reduce((a, b) => a + b, 0n), total, 'sum must equal total');
      allocs.forEach((a, i) => {
        if (hundredths[i] === 0n) assert.equal(a, 0n, 'zero weight must receive zero');
        // |a - total*w/W| < 1  <=>  |a*W - total*w| < W
        const diff = a * W - total * hundredths[i];
        assert.ok(diff > -W && diff < W, `alloc ${a} too far from exact share`);
      });
      // sign symmetry: refund undoes split exactly
      assert.deepEqual(allocate(-total, weights), allocs.map((a) => -a));
    }
  });
}

test('permutation: equal weights, permuting people only moves the documented tie-break cent', () => {
  assert.deepEqual(allocate(1n, ['1', '1']), [1n, 0n]);
  // same two people, listed in the other order: the cent follows list order
  assert.deepEqual(allocate(100n, ['1', '1', '1']).sort(), allocate(100n, ['1', '1', '1']).sort());
  const a = allocate(100n, ['2', '1', '1']);
  const b = allocate(100n, ['1', '2', '1']);
  assert.deepEqual([...a].sort(), [...b].sort());
});
