import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMoney, formatMoney, parseDecimalRational, rational, rationalToString, CURRENCIES } from '../src/exact.js';

// ---- golden parsing: exponent 0 / 2 / 3 -------------------------------------
const PARSE_GOLDEN = [
  ['0', 'USD', 0n], ['0.00', 'USD', 0n], ['0.01', 'USD', 1n], ['0.10', 'USD', 10n],
  ['1', 'USD', 100n], ['10.5', 'USD', 1050n], ['10.50', 'USD', 1050n],
  ['-3.25', 'USD', -325n], ['-0.01', 'USD', -1n], ['1234567.89', 'USD', 123456789n],
  ['999999999999.99', 'USD', 99999999999999n],
  ['100', 'JPY', 100n], ['0', 'JPY', 0n], ['-500', 'JPY', -500n], ['1', 'KRW', 1n],
  ['1000000', 'VND', 1000000n],
  ['1.234', 'KWD', 1234n], ['0.001', 'KWD', 1n], ['10', 'KWD', 10000n],
  ['2.5', 'BHD', 2500n], ['-0.999', 'OMR', -999n], ['7.000', 'JOD', 7000n],
  ['5.55', 'EUR', 555n], ['5.55', 'GBP', 555n], ['5.55', 'CHF', 555n],
  ['15000.00', 'IDR', 1500000n], ['0.99', 'SGD', 99n], ['0.99', 'AUD', 99n],
  ['0.99', 'CAD', 99n],
  ['10.00', 'usd', 1000n], // currency code case is normalized, documented
  ['10.00', 'Usd', 1000n],
];
for (const [value, currency, expected] of PARSE_GOLDEN) {
  test(`parseMoney golden: ${JSON.stringify(value)} ${currency} = ${expected} minor`, () => {
    assert.equal(parseMoney(value, currency), expected);
  });
}

const FORMAT_GOLDEN = [
  [0n, 'USD', '0.00'], [1n, 'USD', '0.01'], [10n, 'USD', '0.10'], [1050n, 'USD', '10.50'],
  [-325n, 'USD', '-3.25'], [-1n, 'USD', '-0.01'], [100n, 'USD', '1.00'],
  [100n, 'JPY', '100'], [0n, 'JPY', '0'], [-500n, 'JPY', '-500'],
  [1234n, 'KWD', '1.234'], [1n, 'KWD', '0.001'], [10000n, 'KWD', '10.000'],
  [-999n, 'OMR', '-0.999'], [5n, 'KWD', '0.005'], [50n, 'KWD', '0.050'],
];
for (const [minor, currency, expected] of FORMAT_GOLDEN) {
  test(`formatMoney golden: ${minor} minor ${currency} = ${JSON.stringify(expected)}`, () => {
    assert.equal(formatMoney(minor, currency), expected);
  });
}

for (const currency of Object.keys(CURRENCIES)) {
  test(`money roundtrip format->parse is identity for ${currency} (incl. negative, zero, huge)`, () => {
    for (const minor of [0n, 1n, -1n, 999n, -123456789n, 10n ** 30n, -(10n ** 30n)]) {
      assert.equal(parseMoney(formatMoney(minor, currency), currency), minor);
    }
  });
}

// ---- hostile parsing: every rejection names its reason -----------------------
const PARSE_HOSTILE = [
  ['', 'USD', /must not be empty/],
  [' ', 'USD', /whitespace/],
  [' 1.00', 'USD', /whitespace/],
  ['1.00 ', 'USD', /whitespace/],
  ['1 000.00', 'USD', /not a plain decimal/],
  ['1e2', 'USD', /not a plain decimal/],
  ['1E2', 'USD', /not a plain decimal/],
  ['1e100', 'USD', /not a plain decimal/],
  ['NaN', 'USD', /not a plain decimal/],
  ['Infinity', 'USD', /not a plain decimal/],
  ['-Infinity', 'USD', /not a plain decimal/],
  ['+1.00', 'USD', /not a plain decimal/],
  ['01.00', 'USD', /not a plain decimal/],
  ['00.50', 'USD', /not a plain decimal/],
  ['.5', 'USD', /not a plain decimal/],
  ['5.', 'USD', /not a plain decimal/],
  ['1,000.00', 'USD', /not a plain decimal/],
  ['1_000.00', 'USD', /not a plain decimal/],
  ['0x10', 'USD', /not a plain decimal/],
  ['-0', 'USD', /negative zero/],
  ['-0.00', 'USD', /negative zero/],
  ['1.234', 'USD', /not an exact number of minor units/], // ambiguous separator / sub-cent
  ['1.230', 'USD', /not an exact number of minor units/], // trailing zero beyond exponent
  ['0.005', 'USD', /not an exact number of minor units/], // half cent is never rounded silently
  ['100.5', 'JPY', /not an exact number of minor units/],
  ['100.0', 'JPY', /not an exact number of minor units/],
  ['1.2345', 'KWD', /not an exact number of minor units/],
  ['١٢٣', 'USD', /not a plain decimal/], // Arabic-Indic digits
  ['１２３', 'USD', /not a plain decimal/], // fullwidth digits
  ['1..0', 'USD', /not a plain decimal/],
  ['--1', 'USD', /not a plain decimal/],
  ['1-', 'USD', /not a plain decimal/],
  ['abc', 'USD', /not a plain decimal/],
  ['1a', 'USD', /not a plain decimal/],
  ['€5.00', 'USD', /not a plain decimal/],
  ['$5.00', 'USD', /not a plain decimal/],
  ['1/2', 'USD', /not a fraction/],
  ['1/0', 'USD', /not a fraction/],
  ['9'.repeat(201), 'USD', /too many digits/],
  ['9'.repeat(61), 'USD', /exceeds the supported magnitude/],
  ['1'.repeat(1001), 'USD', /too long/],
];
for (const [value, currency, pattern] of PARSE_HOSTILE) {
  test(`parseMoney hostile rejects ${JSON.stringify(String(value).slice(0, 24))} ${currency} with named reason`, () => {
    assert.throws(() => parseMoney(value, currency), pattern);
  });
}

const PARSE_BAD_TYPES = [10.5, 10, 0, -1, true, false, null, undefined, {}, [], 10n];
for (const value of PARSE_BAD_TYPES) {
  test(`parseMoney rejects non-string amount ${typeof value} ${String(value)} (floats cannot hold money)`, () => {
    assert.throws(() => parseMoney(value, 'USD'), /must be a string/);
  });
}

const BAD_CURRENCIES = ['XXX', 'US', 'USDD', '', 'U D', 'US$', 123, null, undefined, {}];
for (const currency of BAD_CURRENCIES) {
  test(`parseMoney rejects unsupported currency ${JSON.stringify(currency)} instead of guessing exponent`, () => {
    assert.throws(() => parseMoney('1.00', currency), /currency/);
  });
}

test('formatMoney rejects non-BigInt minor units', () => {
  assert.throws(() => formatMoney(1050, 'USD'), /must be BigInt/);
  assert.throws(() => formatMoney('1050', 'USD'), /must be BigInt/);
});

// ---- decimal / fraction rationals (weights & percents) -----------------------
const RATIONAL_GOLDEN = [
  ['0', '0'], ['1', '1'], ['2.50', '5/2'], ['0.1', '1/10'], ['0.2', '1/5'],
  ['8.25', '33/4'], ['1/3', '1/3'], ['2/4', '1/2'], ['-3/6', '-1/2'],
  ['100', '100'], ['0.001', '1/1000'], ['33.333', '33333/1000'],
];
for (const [value, expected] of RATIONAL_GOLDEN) {
  test(`parseDecimalRational golden: ${JSON.stringify(value)} = ${expected} exactly`, () => {
    assert.equal(rationalToString(parseDecimalRational(value)), expected);
  });
}

test('0.1 + 0.2 style float trap does not exist: rationals are exact', () => {
  const a = parseDecimalRational('0.1');
  const b = parseDecimalRational('0.2');
  assert.equal(rationalToString(rational(a.num * b.den + b.num * a.den, a.den * b.den)), '3/10');
});

const RATIONAL_HOSTILE = ['1/0', '1/-2', '1.5/2', '/2', '2/', '1/2/3', '-0/5', '01/2', '1/02'];
for (const value of RATIONAL_HOSTILE) {
  test(`parseDecimalRational hostile rejects ${JSON.stringify(value)}`, () => {
    assert.throws(() => parseDecimalRational(value));
  });
}
