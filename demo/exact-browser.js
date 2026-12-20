// compact sync SHA-256 (FIPS 180-4) for browser demo shim
const K=[0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
function sha256hex(str){
 const bytes=new TextEncoder().encode(str);
 const bitLen=bytes.length*8;
 const padded=new Uint8Array(Math.ceil((bytes.length+9)/64)*64);
 padded.set(bytes); padded[bytes.length]=0x80;
 const dv=new DataView(padded.buffer);
 dv.setUint32(padded.length-4, bitLen>>>0);
 dv.setUint32(padded.length-8, Math.floor(bitLen/2**32));
 let h=[0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
 const w=new Uint32Array(64);
 const rotr=(x,n)=>(x>>>n)|(x<<(32-n));
 for(let off=0;off<padded.length;off+=64){
  for(let i=0;i<16;i++) w[i]=dv.getUint32(off+i*4);
  for(let i=16;i<64;i++){const s0=rotr(w[i-15],7)^rotr(w[i-15],18)^(w[i-15]>>>3);
   const s1=rotr(w[i-2],17)^rotr(w[i-2],19)^(w[i-2]>>>10);
   w[i]=(w[i-16]+s0+w[i-7]+s1)|0;}
  let[a,b,c,d,e,f,g,hh]=h;
  for(let i=0;i<64;i++){
   const S1=rotr(e,6)^rotr(e,11)^rotr(e,25);
   const ch=(e&f)^(~e&g);
   const t1=(hh+S1+ch+K[i]+w[i])|0;
   const S0=rotr(a,2)^rotr(a,13)^rotr(a,22);
   const maj=(a&b)^(a&c)^(b&c);
   const t2=(S0+maj)|0;
   hh=g;g=f;f=e;e=(d+t1)|0;d=c;c=b;b=a;a=(t1+t2)|0;}
  h=[(h[0]+a)|0,(h[1]+b)|0,(h[2]+c)|0,(h[3]+d)|0,(h[4]+e)|0,(h[5]+f)|0,(h[6]+g)|0,(h[7]+hh)|0];
 }
 return h.map(x=>(x>>>0).toString(16).padStart(8,'0')).join('');
}

// ExactSplit core — exact bill splitting with a proof certificate.
//
// Design rules (see README for the full list):
//  * No floating point anywhere. Money is BigInt minor units; proportions
//    are exact BigInt rationals.
//  * Nothing is ever rounded silently. An amount that is not an exact
//    number of minor units for its currency is rejected, not rounded.
//  * Every stage is allocated from each person's exact rational share of
//    that stage (itemized subtotal shares accumulate across items; a
//    percent stage share is base_i x pct), never by rounding item by
//    item, so every allocation is within <1 minor unit of its exact
//    share in aggregate — with no itemized exception. Shares are kept
//    as numerators over ONE common denominator per stage and are never
//    reduced person-by-person: reducing 200 shares whose denominators
//    run to thousands of digits (gcd per person) was a denial of
//    service inside otherwise-legal caps (hostile review v2, BUG-V2-1).
//  * Hostile scale is bounded by aggregate complexity budgets, not just
//    per-dimension caps: combinations of individually-legal inputs that
//    would force unbounded exact-arithmetic work are rejected with a
//    named TOO_COMPLEX error instead of hanging.
//  * Every split emits a certificate that `verifyCertificate` can check
//    independently: strict JSON schema, sums, per-person bounds, stage
//    arithmetic, checksum, full recomputation. Verification fails
//    closed and never throws, whatever object it is handed.

const createHash = () => { let s = ""; return { update(v) { s += v; return this; }, digest() { return sha256hex(s); } }; };

export class ExactSplitError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExactSplitError';
    this.code = code;
  }
}

function fail(code, message) {
  throw new ExactSplitError(code, message);
}

// Hostile values echoed into error messages are truncated: an error must
// never become an output-amplification channel. Truncation happens BEFORE
// any full serialization: a 30M-char string (or a giant object/array
// handed in as e.g. tipBase) must not be JSON.stringify-ed in full just
// to keep 77 chars of it (hostile re-verify 2026-12-20, §4).
function brief(value) {
  if (typeof value === 'string') {
    return value.length > 80
      ? `${JSON.stringify(value.slice(0, 76)).slice(0, -1)}...(${value.length} chars)`
      : JSON.stringify(value);
  }
  if (typeof value === 'bigint') {
    const abs = value < 0n ? -value : value;
    return abs < 10n ** 80n ? String(value) : '(huge bigint)';
  }
  // Objects/arrays are tagged, never enumerated or serialized: any
  // enumeration of a hostile 1M-key object costs ~0.5s CPU by itself,
  // and the named error around brief() already says what was expected.
  if (Array.isArray(value)) return `[array of ${value.length} entries]`;
  if (value !== null && typeof value === 'object') return '(object)';
  if (typeof value === 'function') return '(function)';
  if (typeof value === 'symbol') return '(symbol)';
  const s = JSON.stringify(value); // number / boolean / null / undefined
  return s === undefined ? String(value) : s;
}

// ---------------------------------------------------------------- currencies
// ISO 4217 minor-unit exponents: every current alphabetic code that has
// a minor unit (0, 2, 3, and CLF's 4). Codes with no minor unit (gold
// XAU, SDR XDR, testing XTS, "no currency" XXX, ...) and unknown codes
// are rejected rather than guessed.
export const CURRENCIES = Object.freeze({
  // exponent 0 (no minor unit)
  BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0,
  PYG: 0, RWF: 0, UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
  // exponent 3
  BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
  // exponent 4 (Chilean Unidad de Fomento, the one ISO exception)
  CLF: 4,
  // exponent 2 (everything else with a minor unit, incl. fund codes
  // CHE/CHW/COU/MXV/USN; codes with no minor unit at all — XAU, XAG,
  // XPT, XPD, XDR, XBA-XBD, XTS, XXX — are rejected, not guessed)
  AED: 2, AFN: 2, ALL: 2, AMD: 2, AOA: 2, ARS: 2, AUD: 2, AWG: 2,
  AZN: 2, BAM: 2, BBD: 2, BDT: 2, BMD: 2, BND: 2, BOB: 2, BRL: 2,
  BSD: 2, BTN: 2, BWP: 2, BYN: 2, BZD: 2, CAD: 2, CDF: 2, CHE: 2,
  CHF: 2, CHW: 2, CNY: 2, COP: 2, COU: 2, CRC: 2, CUP: 2, CVE: 2,
  CZK: 2, DKK: 2, DOP: 2, DZD: 2, EGP: 2, ERN: 2, ETB: 2, EUR: 2,
  FJD: 2, FKP: 2, GBP: 2, GEL: 2, GHS: 2, GIP: 2, GMD: 2, GTQ: 2,
  GYD: 2, HKD: 2, HNL: 2, HTG: 2, HUF: 2, IDR: 2, ILS: 2, INR: 2,
  IRR: 2, JMD: 2, KES: 2, KGS: 2, KHR: 2, KPW: 2, KYD: 2, KZT: 2,
  LAK: 2, LBP: 2, LKR: 2, LRD: 2, LSL: 2, MAD: 2, MDL: 2, MGA: 2,
  MKD: 2, MMK: 2, MNT: 2, MOP: 2, MRU: 2, MUR: 2, MVR: 2, MWK: 2,
  MXN: 2, MXV: 2, MYR: 2, MZN: 2, NAD: 2, NGN: 2, NIO: 2, NOK: 2,
  NPR: 2, NZD: 2, PAB: 2, PEN: 2, PGK: 2, PHP: 2, PKR: 2, PLN: 2,
  QAR: 2, RON: 2, RSD: 2, RUB: 2, SAR: 2, SBD: 2, SCR: 2, SDG: 2,
  SEK: 2, SGD: 2, SHP: 2, SLE: 2, SOS: 2, SRD: 2, SSP: 2, STN: 2,
  SYP: 2, SZL: 2, THB: 2, TJS: 2, TMT: 2, TOP: 2, TRY: 2, TTD: 2,
  TWD: 2, TZS: 2, UAH: 2, USD: 2, USN: 2, UYU: 2, UZS: 2, VED: 2,
  VES: 2, WST: 2, XCD: 2, XCG: 2, YER: 2, ZAR: 2, ZIG: 2, ZMW: 2,
});

export function currencyExponent(currency) {
  if (typeof currency !== 'string') {
    fail('BAD_CURRENCY', `currency must be a string code, got ${typeof currency}`);
  }
  // ASCII letters only, checked before case folding: Unicode lookalikes
  // such as "uſd" (long s, U+017F) must not fold into a real code.
  if (!/^[A-Za-z]{3}$/.test(currency)) {
    fail('BAD_CURRENCY',
      `unsupported currency ${brief(currency)}; supported: ISO 4217 codes with a minor-unit exponent (see the CURRENCIES export)`);
  }
  const code = currency.toUpperCase();
  if (!Object.hasOwn(CURRENCIES, code)) {
    fail('BAD_CURRENCY',
      `unsupported currency ${brief(currency)}; supported: ISO 4217 codes with a minor-unit exponent (see the CURRENCIES export)`);
  }
  return CURRENCIES[code];
}

function normalizeCurrency(currency) {
  currencyExponent(currency); // validates
  return currency.toUpperCase();
}

// ------------------------------------------------------------------ rationals
// A rational is a frozen { num, den } pair of BigInts, den > 0, reduced.
function bgcd(a, b) {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

export function rational(num, den = 1n) {
  if (typeof num !== 'bigint' || typeof den !== 'bigint') {
    fail('BAD_RATIONAL', 'rational parts must be BigInt');
  }
  if (den === 0n) fail('BAD_RATIONAL', 'rational denominator must not be zero');
  if (den < 0n) { num = -num; den = -den; }
  if (num === 0n) return Object.freeze({ num: 0n, den: 1n });
  const g = bgcd(num, den);
  return Object.freeze({ num: num / g, den: den / g });
}

const R0 = rational(0n);
const rCmp = (a, b) => {
  const lhs = a.num * b.den, rhs = b.num * a.den;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
};
export const rationalToString = (r) => (r.den === 1n ? `${r.num}` : `${r.num}/${r.den}`);

// Floor division parts of a rational: q = floor(num/den), rem in [0, den).
function rFloorParts(r) {
  let q = r.num / r.den;
  let rem = r.num % r.den;
  if (rem !== 0n && r.num < 0n) { q -= 1n; rem += r.den; }
  return { q, rem };
}

// Round num/den to nearest integer, halves away from zero (symmetric
// for refunds). Works on unreduced shares over a common denominator.
function rRoundHalfAwayParts(num, den) {
  let q = num / den;
  let rem = num % den;
  if (rem !== 0n && num < 0n) { q -= 1n; rem += den; }
  const twice = rem * 2n;
  if (twice > den) return q + 1n;
  if (twice === den) return num >= 0n ? q + 1n : q;
  return q;
}
const rRoundHalfAway = (r) => rRoundHalfAwayParts(r.num, r.den);

// Divide a common denominator and all share numerators by their common
// factor — but only when the denominator is small enough that the gcds
// are cheap. With a hostile thousands-of-digits denominator this is
// exactly the per-person gcd work that must not happen; the shares
// stay unreduced (still exact) and the certificate records the common
// denominator once instead of repeating it per person.
function reduceCommonShares(nums, den) {
  if (den === 1n || approxDigits(den) > 64) return [nums, den];
  let g = den;
  for (const n of nums) {
    g = bgcd(g, n);
    if (g === 1n) break;
  }
  if (g <= 1n) return [nums, den];
  return [nums.map((n) => n / g), den / g];
}

const bitLength = (x) => (x === 0n ? 0 : (x < 0n ? -x : x).toString(2).length);
const approxDigits = (x) => Math.max(1, Math.ceil(bitLength(x) * 0.30103));

// -------------------------------------------------------------------- parsing
const MAX_INPUT_CHARS = 1000;
const MAX_DIGITS = 200;
// Hard magnitude cap so hostile input cannot force unbounded BigInt work.
// 10^60 minor units is far beyond any real bill. The cap applies to every
// amount, stage total, per-person total and grand total, not just inputs.
export const MAX_MINOR = 10n ** 60n;

function checkMagnitude(minor, what) {
  if (minor > MAX_MINOR || minor < -MAX_MINOR) {
    fail('TOO_BIG', `${what} exceeds the supported magnitude (10^60 minor units)`);
  }
}

// Strict decimal grammar. Deliberately rejects: exponent notation (1e100),
// NaN/Infinity, thousands separators (1,234 / 1.234 for a 2-exponent
// currency is excess precision, see parseMoney), leading +/zeros, ".5",
// "5.", hex, underscores, non-ASCII digits, embedded spaces, and "-0".
const DECIMAL_RE = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const FRACTION_RE = /^(-?(0|[1-9][0-9]*))\/([1-9][0-9]*)$/;

function checkStringShape(value, what) {
  if (typeof value !== 'string') {
    fail('BAD_TYPE',
      `${what} must be a string (numbers are rejected: floats cannot represent money exactly), got ${typeof value}`);
  }
  if (value.length === 0) fail('EMPTY', `${what} must not be empty`);
  if (value.length > MAX_INPUT_CHARS) {
    fail('TOO_LONG', `${what} is too long (${value.length} chars, max ${MAX_INPUT_CHARS})`);
  }
  if (value !== value.trim()) {
    fail('WHITESPACE', `${what} must not have leading/trailing whitespace: ${brief(value)}`);
  }
}

export function parseDecimalRational(value, what = 'value') {
  checkStringShape(value, what);
  const frac = FRACTION_RE.exec(value);
  if (frac) {
    if (frac[1].replace('-', '').length > MAX_DIGITS || frac[3].length > MAX_DIGITS) {
      fail('TOO_BIG', `${what} has too many digits (max ${MAX_DIGITS})`);
    }
    if (frac[1] === '-0') fail('NEGATIVE_ZERO', `${what} "-0" is ambiguous; write "0"`);
    return rational(BigInt(frac[1]), BigInt(frac[3]));
  }
  if (!DECIMAL_RE.test(value)) {
    fail('BAD_DECIMAL',
      `${what} ${brief(value)} is not a plain decimal; exponent notation, separators, ` +
      `NaN/Infinity, leading zeros, "+"/".5"/"5." forms and non-ASCII digits are rejected, never guessed`);
  }
  if (/^-0(\.0+)?$/.test(value)) {
    fail('NEGATIVE_ZERO', `${what} ${brief(value)} is negative zero; write "0"`);
  }
  const [intPart, fracPart = ''] = value.replace('-', '').split('.');
  if (intPart.length + fracPart.length > MAX_DIGITS) {
    fail('TOO_BIG', `${what} has too many digits (max ${MAX_DIGITS})`);
  }
  const scale = 10n ** BigInt(fracPart.length);
  const magnitude = BigInt(intPart) * scale + (fracPart ? BigInt(fracPart) : 0n);
  return rational(value.startsWith('-') ? -magnitude : magnitude, scale);
}

// Parse a money amount string into BigInt minor units. Excess precision
// for the currency exponent is rejected (e.g. "1.234" in USD, "100.5" in
// JPY) instead of being rounded — that ambiguity is exactly where cents
// get lost. Trailing zeros beyond the exponent are also rejected so the
// written amount always means exactly what it says.
export function parseMoney(value, currency) {
  const exp = currencyExponent(currency);
  const what = `amount (${currency.toUpperCase()})`;
  checkStringShape(value, what);
  if (value.includes('/')) {
    fail('BAD_DECIMAL', `${what} must be a decimal amount, not a fraction: ${brief(value)}`);
  }
  const r = parseDecimalRational(value, what);
  // Written precision must not exceed the currency exponent, even with
  // trailing zeros ("1.230" USD, "100.0" JPY): the amount as written must
  // be readable as minor units at a glance, with no hidden exactness.
  const writtenFractionDigits = value.includes('.') ? value.split('.')[1].length : 0;
  if (writtenFractionDigits > exp) {
    fail('EXCESS_PRECISION',
      `${what} ${brief(value)} is not an exact number of minor units as written: ` +
      `it writes ${writtenFractionDigits} decimal places but the currency exponent is ${exp}; ` +
      `refusing to round or reinterpret it silently`);
  }
  const minor = rational(r.num * 10n ** BigInt(exp), r.den);
  if (minor.den !== 1n) {
    fail('EXCESS_PRECISION',
      `${what} ${brief(value)} is not an exact number of minor units ` +
      `(currency exponent ${exp}); refusing to round it silently`);
  }
  checkMagnitude(minor.num, what);
  return minor.num;
}

export function formatMoney(minor, currency) {
  const exp = currencyExponent(currency);
  if (typeof minor !== 'bigint') fail('BAD_TYPE', `minor units must be BigInt, got ${typeof minor}`);
  checkMagnitude(minor, 'minor units');
  const sign = minor < 0n ? '-' : '';
  const digits = (minor < 0n ? -minor : minor).toString().padStart(exp + 1, '0');
  if (exp === 0) return sign + digits;
  return `${sign}${digits.slice(0, -exp)}.${digits.slice(-exp)}`;
}

// ------------------------------------------------------- hostile-shape guards
// Arrays must be dense (no holes), carry no extra/symbol properties, and
// objects must be plain with only enumerable data properties. Sparse or
// accessor-laden input gets a named error, never a raw TypeError or a
// certificate that cannot survive JSON serialization.
function checkDenseArray(arr, what, code = 'BAD_INPUT') {
  if (!Array.isArray(arr)) fail(code, `${what} must be an array`);
  if (Object.getPrototypeOf(arr) !== Array.prototype) {
    fail(code, `${what} must be a plain array`);
  }
  if (Object.getOwnPropertySymbols(arr).length > 0) {
    fail(code, `${what} must not carry symbol properties`);
  }
  // Key-count first: a dense plain array has exactly `length` enumerable
  // own keys. Validating every key string with Number()/String() cost
  // ~200ms+ on a 2M-entry sharedBy during verify recomputation; the
  // count plus the hasOwn hole scan below rejects the same shapes
  // (extra enumerable property, hole, non-enumerable index all break
  // one of the two). The key-by-key scan now runs only on the failure
  // path, to name the extra property.
  const keys = Object.keys(arr);
  // Count alone can be fooled by cancellation (one non-enumerable index
  // + one enumerable extra property); the last key cannot: index keys
  // sort first, so a dense enumerable array's last key is String(n-1),
  // and any extra property sorts after the indices.
  if (keys.length !== arr.length ||
      (arr.length > 0 && keys[keys.length - 1] !== String(arr.length - 1))) {
    for (let i = 0; i < arr.length; i++) {
      if (!Object.hasOwn(arr, i)) {
        fail(code, `${what} is a sparse array (hole at index ${i}); every entry must be present`);
      }
    }
    for (const key of keys) {
      const idx = Number(key);
      if (!Number.isInteger(idx) || idx < 0 || idx >= arr.length || String(idx) !== key) {
        fail(code, `${what} must not carry extra property ${brief(key)}`);
      }
    }
    fail(code, `${what} must be a dense plain array`);
  }
  // Success path needs no hasOwn scan: `length` distinct enumerable
  // own keys whose last is String(length-1) can only be exactly the
  // indices 0..length-1 (any extra property sorts after the indices
  // and would be the last key; any missing index breaks the count).
  return arr;
}

function checkPlainObject(obj, allowed, what) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    fail('BAD_INPUT', `${what} must be an object`);
  }
  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) {
    fail('BAD_INPUT', `${what} must be a plain object (inherited properties are not accepted)`);
  }
  if (Object.getOwnPropertySymbols(obj).length > 0) {
    fail('BAD_INPUT', `${what} must not carry symbol properties`);
  }
  // Key-count precheck before any descriptor work (hostile re-verify
  // 2026-12-20, §4): building descriptors for a 1M-key input object
  // cost 5.3s CPU before the first unknown key was rejected, while
  // Object.keys alone is ~0.5s. More enumerable keys than the schema
  // allows means an unknown key exists — among the first
  // allowed.length+1 keys, by pigeonhole — so name it and reject
  // without touching descriptors. Descriptor validation below then
  // only ever runs on schema-sized objects; a flood of
  // non-enumerable properties (invisible to Object.keys) is caught
  // by the own-names count, still far cheaper than descriptors.
  const keys = Object.keys(obj);
  if (keys.length > allowed.length) {
    const unknown = keys.slice(0, allowed.length + 1)
      .find((k) => !allowed.includes(k));
    fail('UNKNOWN_KEY',
      `${what} has unknown key ${brief(unknown)} (allowed: ${allowed.join(', ')}); refusing to guess`);
  }
  if (Object.getOwnPropertyNames(obj).length > allowed.length) {
    const unknown = keys.find((k) => !allowed.includes(k));
    if (unknown !== undefined) {
      fail('UNKNOWN_KEY',
        `${what} has unknown key ${brief(unknown)} (allowed: ${allowed.join(', ')}); refusing to guess`);
    }
    fail('BAD_INPUT', `${what} must carry only plain enumerable data properties`);
  }
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(obj))) {
    if (!desc.enumerable || !('value' in desc)) {
      fail('BAD_INPUT', `${what}.${key} must be a plain data property`);
    }
    if (!allowed.includes(key)) {
      fail('UNKNOWN_KEY',
        `${what} has unknown key ${brief(key)} (allowed: ${allowed.join(', ')}); refusing to guess`);
    }
  }
}

// Convert unexpected throws from hostile objects (throwing getters,
// proxies) into a named error at the public boundary.
function guard(fn, what) {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ExactSplitError) throw e;
    fail('BAD_INPUT', `${what} could not be read safely: ${brief(e && e.message ? e.message : String(e))}`);
  }
}

// ------------------------------------------------- aggregate complexity budget
// Exact arithmetic cost grows with the size of common denominators.
// Per-dimension caps alone let individually-legal inputs combine into
// minutes of BigInt work (e.g. 200 weights with coprime ~10^50
// denominators). These budgets bound the combined work; exceeding one is
// a named TOO_COMPLEX rejection, never a hang.
const WEIGHT_DIGIT_BUDGET = 6_000_000; // allocate: weights x common-denominator digits
// splitBill/verify do strictly more per digit than allocate (share
// numerators are materialized into the certificate and re-parsed on
// verify), so the split path gets its own, tighter budget, calibrated
// on the hostile cases: 200 weights 1/(10^60+i) — common denominator
// ~12,000 digits, product ~2.4M — split and verify each in well under
// a second; combinations past the budget reject TOO_COMPLEX instead
// of hanging (BUG-V2-1). Certificate share strings are bounded by the
// same product, so split can never issue a share verify would refuse.
const SPLIT_WEIGHT_DIGIT_BUDGET = 3_000_000;
const SHARE_WORK_BUDGET = 60_000_000; // grouped sharer entries x share-denominator digits
const MAX_SHARE_DENOMINATOR_DIGITS = 15_000;

// Scale rational weights to integers over their common denominator
// D = lcm of denominators: N_i = w_i * D. Allocation over integer
// weights needs no per-share gcd reductions, so even 200 weights with
// ~10^50 coprime denominators allocate in milliseconds; the budget
// only rejects combinations whose common denominator is so large that
// n x digits(D) of exact work (and certificate share strings) would
// explode. Returns { ints, sum, commonDenominatorDigits }.
function integerWeights(weights, what, budget = WEIGHT_DIGIT_BUDGET) {
  const n = weights.length;
  const limitDigits = Math.max(400, Math.floor(budget / n));
  let D = 1n;
  let approxBits = 0;
  for (const w of weights) {
    if (w.den === 1n) continue;
    const g = bgcd(D, w.den);
    const mult = w.den / g;
    if (mult === 1n) continue;
    approxBits += bitLength(mult);
    if (approxBits > limitDigits * 3.33 + 64) {
      // Approx tracking can drift; confirm exactly before rejecting.
      const exactDigits = approxDigits(D * mult);
      if (exactDigits > limitDigits) {
        fail('TOO_COMPLEX',
          `${what}: combined weight denominators exceed the exact-arithmetic budget ` +
          `(common denominator would exceed ${limitDigits} digits for ${n} weights); ` +
          `simplify the weights (shared/small denominators are always fine)`);
      }
      approxBits = bitLength(D * mult);
    }
    D *= mult;
  }
  const ints = weights.map((w) => w.num * (D / w.den));
  const sum = ints.reduce((a, b) => a + b, 0n);
  return { ints, sum, commonDenominatorDigits: approxDigits(D) };
}

// ------------------------------------------------------------------ allocation
// Allocate an integer total from exact rational shares. The shares sum
// to the total (subtotal) or to within half a unit of it (percent stage,
// whose total is the exact amount rounded half-away-from-zero).
//
// Method: round each share to its nearest integer (halves away from
// zero), then repair the sum by moving single units to/from the people
// harmed least (smallest resulting deviation). Every final allocation
// is floor or ceil of its share — or the share itself when integral —
// so |allocation - exact share| < 1 always, a zero share receives
// exactly 0, and for non-negative shares this is exactly classic
// largest-remainder (largest fractional remainder first).
// Tie-breaks, in order: least resulting deviation, then larger
// tie-weight (person weight for subtotal, |base| for percent stages),
// then lower index in the people list.
// Sign symmetry: negating every share and the total negates every
// allocation, person by person (orientation is canonicalized first),
// so a refund exactly undoes the original split.
// sumSign is the sign of the exact share sum (-1n, 0n or 1n), supplied
// by the caller so orientation never needs a costly rational re-sum.
function allocateFromShares(total, nums, den, tieWeights, sumSign) {
  const firstNonzero = nums.find((n) => n !== 0n);
  const flip = sumSign < 0n ||
    (sumSign === 0n && firstNonzero !== undefined && firstNonzero < 0n);
  if (flip) {
    const pos = allocateFromShares(
      -total, nums.map((n) => -n), den, tieWeights, -sumSign);
    return pos.map((a) => -a);
  }
  const allocations = nums.map((n) => rRoundHalfAwayParts(n, den));
  let diff = total - allocations.reduce((a, b) => a + b, 0n);
  if (diff === 0n) return allocations;
  const step = diff > 0n ? 1n : -1n;
  const eligible = [];
  nums.forEach((num, i) => {
    const a = allocations[i];
    // Moving by `step` keeps |a + step - share| < 1 only if a is
    // strictly on the opposite side of the share from the step.
    const movable = step > 0n ? a * den < num : a * den > num;
    if (!movable) return;
    // Resulting deviation |a + step - share| = errNum/den. The
    // denominator is common to everyone, so least-harm order is plain
    // errNum order — no cross-multiplication of huge denominators.
    const errNum = step > 0n
      ? (a + 1n) * den - num
      : num - (a - 1n) * den;
    eligible.push({ i, errNum, tie: tieWeights[i] });
  });
  const needed = diff > 0n ? diff : -diff;
  if (BigInt(eligible.length) < needed) {
    // Unreachable when shares sum to (within half a unit of) the total;
    // fail named rather than emit an allocation outside the bound.
    fail('INTERNAL', 'exact shares do not sum to the stage total');
  }
  eligible.sort((x, y) => {
    if (x.errNum !== y.errNum) return x.errNum < y.errNum ? -1 : 1; // least harm first
    if (x.tie !== y.tie) {
      // Adding a unit: larger tie-weight first. Removing: smaller first,
      // so the larger tie-weight keeps its unit (largest-remainder order).
      const cmp = x.tie < y.tie ? -1 : 1;
      return step > 0n ? -cmp : cmp;
    }
    return step > 0n ? x.i - y.i : y.i - x.i;
  });
  for (let k = 0; k < Number(needed); k++) {
    allocations[eligible[k].i] += step;
  }
  diff = total - allocations.reduce((a, b) => a + b, 0n);
  if (diff !== 0n) fail('INTERNAL', 'allocation does not sum to the stage total');
  return allocations;
}

// Largest-remainder allocation of an integer total across exact weights,
// computed over integer-scaled weights with a common denominator, so
// fractional remainders compare as plain BigInts.
// Invariants (all proven in the test suite):
//   sum(allocations) === total
//   |allocation_i - exactShare_i| < 1   for every i
//   a zero weight always receives exactly 0
//   deterministic: remainder desc, then weight desc, then index asc
//   sign-symmetric: allocate(-T, w) === -allocate(T, w) elementwise
function allocateInternal(totalMinor, weightStrings) {
  if (typeof totalMinor !== 'bigint') {
    fail('BAD_TYPE', `total must be BigInt minor units, got ${typeof totalMinor}`);
  }
  checkMagnitude(totalMinor, 'total');
  if (!Array.isArray(weightStrings) || weightStrings.length === 0) {
    fail('BAD_WEIGHTS', 'weights must be a non-empty array of decimal/fraction strings');
  }
  if (weightStrings.length > 10000) fail('TOO_MANY', 'at most 10000 weights');
  checkDenseArray(weightStrings, 'weights', 'BAD_WEIGHTS');
  const weights = weightStrings.map((w, i) => {
    const r = parseDecimalRational(w, `weight[${i}]`);
    if (r.num < 0n) fail('NEGATIVE_WEIGHT', `weight[${i}] must not be negative: ${brief(w)}`);
    return r;
  });
  if (weights.every((w) => w.num === 0n)) {
    fail('ZERO_WEIGHTS', 'all weights are zero; proportions are undefined even for a zero total');
  }
  if (totalMinor === 0n) return weights.map(() => 0n);
  if (totalMinor < 0n) {
    return allocateInternal(-totalMinor, weightStrings).map((a) => -a);
  }
  const { ints, sum } = integerWeights(weights, 'weights');
  const floors = new Array(ints.length);
  const rems = new Array(ints.length);
  let floorSum = 0n;
  ints.forEach((n, i) => {
    const prod = totalMinor * n;
    floors[i] = prod / sum;
    rems[i] = prod % sum;
    floorSum += floors[i];
  });
  let leftover = totalMinor - floorSum; // 0 <= leftover < n
  const order = ints.map((n, i) => ({ i, rem: rems[i], n }))
    .sort((a, b) => (a.rem !== b.rem ? (a.rem > b.rem ? -1 : 1)
      : a.n !== b.n ? (a.n > b.n ? -1 : 1)
      : a.i - b.i));
  const allocations = [...floors];
  for (const entry of order) {
    if (leftover === 0n) break;
    if (entry.rem === 0n) break; // integral/zero shares never receive a unit
    allocations[entry.i] += 1n;
    leftover -= 1n;
  }
  return allocations;
}

export function allocate(totalMinor, weightStrings) {
  return guard(() => allocateInternal(totalMinor, weightStrings), 'allocate input');
}

// ------------------------------------------------------------------ split bill
const MAX_PEOPLE = 10000;
const MAX_ITEMS = 10000;
const MAX_SHARED_BY_ENTRIES = 2_000_000;
const MAX_NAME_CHARS = 200;

// Format/invisible characters that make two different names look
// identical on a receipt (zero-width, bidi controls, line/paragraph
// separators, soft hyphen, interlinear annotation) are refused, as are
// lone surrogates, which cannot survive JSON round-trips faithfully.
const INVISIBLE_RE_V2 = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u180E\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\uFFF9-\uFFFB]/;
// v3 additions (hostile review v2, S2): combining grapheme joiner
// U+034F, Khmer inherent U+17B4/U+17B5, Mongolian variation selectors
// U+180B-U+180D, Hangul fillers U+115F/U+1160/U+FFA0, braille blank
// U+2800, variation selectors U+FE00-U+FE0F and U+E0100-U+E01EF, tag
// characters U+E0001/U+E0020-U+E007F, private-use areas (no legitimate
// receipt name needs them; they render as blank or arbitrary glyphs),
// and object-replacement/specials U+FFF0-U+FFFC.
const INVISIBLE_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060-\u2064\u2065-\u206F\u180F\u{E0000}\u{13430}-\u{13438}\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u2066-\u2069\u2800\uE000-\uF8FF\uFE00-\uFE0F\uFEFF\uFFA0\uFFF0-\uFFFC\u{E0001}\u{E0020}-\u{E007F}\u{E0100}-\u{E01EF}\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function checkName(name, what, legacy = false) {
  if (typeof name !== 'string') fail('BAD_NAME', `${what} must be a string, got ${typeof name}`);
  // Length gate first (hostile re-verify 2026-12-20, §4): the regexes
  // and especially [...trimmed] below made a 30M-char name cost ~0.6s
  // CPU +258MB before the 200-char cap fired. A trimmed name over
  // 2*MAX_NAME_CHARS UTF-16 units is over the cap in code points too
  // (each code point is at most 2 units), so reject on length alone.
  // Non-whitespace at both ends means trim() cannot shrink it (O(1)
  // reject); otherwise one native trim() decides. A heavily padded
  // short name still falls through to the full checks unchanged.
  if (name.length > MAX_NAME_CHARS * 2 &&
      (!/\s/.test(name[0]) && !/\s/.test(name[name.length - 1]) ||
        name.trim().length > MAX_NAME_CHARS * 2)) {
    fail('BAD_NAME', `${what} exceeds ${MAX_NAME_CHARS} characters`);
  }
  // Checked before trimming: trim() would silently strip some of these
  // (U+FEFF, U+2028/2029) and hide the impersonation attempt. `legacy`
  // applies the v2 list only, so a v2 certificate whose names were
  // legal when issued still verifies under v3.
  if ((legacy ? INVISIBLE_RE_V2 : INVISIBLE_RE).test(name) || LONE_SURROGATE_RE.test(name)) {
    fail('BAD_NAME',
      `${what} contains control, bidi-override, zero-width/invisible format characters, or lone surrogates`);
  }
  const trimmed = name.trim();
  // Internal no-break spaces look exactly like a regular space on a
  // receipt ("Ana\u00A0Ben" vs "Ana Ben"); edge ones were trimmed above.
  if (!legacy && /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/.test(trimmed)) {
    fail('BAD_NAME', `${what} contains an internal Unicode space that looks like a regular space`);
  }
  if (trimmed.length === 0) fail('BAD_NAME', `${what} must not be empty or all whitespace`);
  if (!legacy && /^[\p{M}\u200D]+$/u.test(trimmed)) {
    fail('BAD_NAME', `${what} contains only combining marks (nothing readable on a receipt)`);
  }
  if ([...trimmed].length > MAX_NAME_CHARS) {
    fail('BAD_NAME', `${what} exceeds ${MAX_NAME_CHARS} characters`);
  }
  return trimmed.normalize('NFC');
}

function parsePercent(value, what, max) {
  if (value === undefined) return R0;
  const r = parseDecimalRational(value, what);
  if (r.num < 0n) fail('BAD_PERCENT', `${what} must not be negative: ${brief(value)}`);
  if (rCmp(r, rational(BigInt(max))) > 0) {
    fail('BAD_PERCENT', `${what} ${brief(value)} exceeds the maximum of ${max}%`);
  }
  return r;
}

// Input shape:
// {
//   currency: 'USD',
//   people: [{ name: 'Ana', weight: '2' }, { name: 'Ben' }],   // weight default '1'
//   items: [{ label: 'Pizza', amount: '20.00', sharedBy: ['Ana','Ben'] }],
//     -- or --
//   subtotal: '42.50',
//   discountPercent: '10',   // 0..100, applied to subtotal
//   taxPercent: '8.25',      // 0..1000, applied after discount
//   tipPercent: '15',        // 0..1000
//   tipBase: 'pre-tax' | 'post-tax'   // default 'pre-tax' (after discount)
// }
// Stage order is fixed and documented: subtotal -> discount -> tax -> tip.
// Each person's exact share of the subtotal accumulates across items
// (amount x weight_i / sharer weights, summed exactly, allocated once),
// and each percent stage share is base_i x pct/100 for that person —
// so mixed-sign bills (a large order next to a large refund) get sane
// per-person tax/discount instead of a proportion of the net. Each stage
// total is the exact rational rounded half-away-from-zero to a whole
// minor unit (a bill total must be payable). The certificate records
// both the exact rational and the rounded value for every stage.
function splitBillInternal(input, { legacyNames = false, trustedSharedBy = false } = {}) {
  checkPlainObject(input,
    ['currency', 'people', 'items', 'subtotal', 'discountPercent', 'taxPercent', 'tipPercent', 'tipBase'],
    'input');
  const currency = normalizeCurrency(input.currency);

  if (!Array.isArray(input.people) || input.people.length === 0) {
    fail('BAD_PEOPLE', 'people must be a non-empty array');
  }
  if (input.people.length > MAX_PEOPLE) fail('TOO_MANY', `at most ${MAX_PEOPLE} people`);
  checkDenseArray(input.people, 'people', 'BAD_PEOPLE');
  const people = input.people.map((p, i) => {
    if (p === null || typeof p !== 'object' || Array.isArray(p)) {
      fail('BAD_PEOPLE', `people[${i}] must be an object {name, weight?}`);
    }
    checkPlainObject(p, ['name', 'weight'], `people[${i}]`);
    const name = checkName(p.name, `people[${i}].name`, legacyNames);
    const weight = p.weight === undefined ? rational(1n)
      : parseDecimalRational(p.weight, `people[${i}].weight`);
    if (weight.num < 0n) fail('NEGATIVE_WEIGHT', `people[${i}].weight must not be negative`);
    return { name, weight };
  });
  const seen = new Set();
  for (const p of people) {
    if (seen.has(p.name)) {
      fail('DUPLICATE_NAME',
        `duplicate person name ${brief(p.name)} (compared after trim + Unicode NFC); names must be unique`);
    }
    seen.add(p.name);
  }
  if (people.every((p) => p.weight.num === 0n)) {
    fail('ZERO_WEIGHTS', 'all weights are zero; proportions are undefined');
  }
  const indexByName = new Map(people.map((p, i) => [p.name, i]));
  const { ints: weightInts, sum: weightSum } =
    integerWeights(people.map((p) => p.weight), 'people weights', SPLIT_WEIGHT_DIGIT_BUDGET);

  const hasItems = input.items !== undefined;
  const hasSubtotal = input.subtotal !== undefined;
  if (hasItems === hasSubtotal) {
    fail('BAD_INPUT', 'provide exactly one of "items" or "subtotal"');
  }

  const discountPct = parsePercent(input.discountPercent, 'discountPercent', 100);
  const taxPct = parsePercent(input.taxPercent, 'taxPercent', 1000);
  const tipPct = parsePercent(input.tipPercent, 'tipPercent', 1000);
  const tipBase = input.tipBase === undefined ? 'pre-tax' : input.tipBase;
  if (tipBase !== 'pre-tax' && tipBase !== 'post-tax') {
    fail('BAD_INPUT', `tipBase must be "pre-tax" or "post-tax", got ${brief(tipBase)}`);
  }

  // ---- exact subtotal shares: numerators over one common denominator
  let subtotalNums;
  let subtotalDen;
  let subtotalTotal;
  let normalizedItems = null;
  let normalizedSubtotal = null;
  if (hasItems) {
    if (!Array.isArray(input.items) || input.items.length === 0) {
      fail('BAD_ITEMS', 'items must be a non-empty array');
    }
    if (input.items.length > MAX_ITEMS) fail('TOO_MANY', `at most ${MAX_ITEMS} items`);
    checkDenseArray(input.items, 'items', 'BAD_ITEMS');

    // Group items by sharer set: a group's exact contribution is
    // amountSum x N_i / W_group, so default-shared items (the common
    // case, and the 10,000-people x 100-items scale case) collapse to
    // one group instead of people x items work. The normalized input
    // omits sharedBy when it names everyone, so the certificate stays
    // O(people + items), never O(people x items).
    const groups = new Map(); // key -> { sharers: number[] | null(all), amountSum }
    let sharedByEntries = 0;
    normalizedItems = input.items.map((item, i) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        fail('BAD_ITEMS', `items[${i}] must be an object {label, amount, sharedBy?}`);
      }
      checkPlainObject(item, ['label', 'amount', 'sharedBy'], `items[${i}]`);
      const label = checkName(item.label, `items[${i}].label`, legacyNames);
      const amount = parseMoney(item.amount, currency);
      let sharers = null; // null = everyone
      if (item.sharedBy !== undefined) {
        if (!Array.isArray(item.sharedBy) || item.sharedBy.length === 0) {
          fail('BAD_ITEMS', `items[${i}].sharedBy must be a non-empty array of names`);
        }
        // Length cap BEFORE the dense-array scan: checkDenseArray is
        // O(length), so a 5M-entry sharedBy must die on this O(1)
        // length read, not after scanning every key (BUG-V4-3).
        sharedByEntries += item.sharedBy.length;
        if (sharedByEntries > MAX_SHARED_BY_ENTRIES) {
          fail('TOO_MANY',
            `at most ${MAX_SHARED_BY_ENTRIES} sharedBy entries in total across items`);
        }
        // trustedSharedBy is set only by verifyCertificate layer 3,
        // where the structural gate + assertJsonValue have already
        // proven every sharedBy array plain, dense, accessor-free and
        // without extra enumerable properties; re-proving it here
        // would repeat a 2M-key enumeration for no new information.
        // The public splitBill path always runs the full check.
        if (!trustedSharedBy) {
          checkDenseArray(item.sharedBy, `items[${i}].sharedBy`, 'BAD_ITEMS');
        }
        const local = new Set();
        sharers = item.sharedBy.map((n) => {
          // Entries may be person names or 0-based person indices
          // (the certificate normalizes to indices, so a long name is
          // stored once in people[], not copied into every item).
          let idx;
          if (typeof n === 'number') {
            if (!Number.isInteger(n) || n < 0 || n >= people.length) {
              fail('BAD_ITEMS',
                `items[${i}].sharedBy index ${brief(n)} is out of range (0..${people.length - 1})`);
            }
            idx = n;
          } else {
            // Fast path: an exact already-normalized name needs no re-check.
            idx = typeof n === 'string' ? indexByName.get(n) : undefined;
            if (idx === undefined) {
              const name = checkName(n, `items[${i}].sharedBy entry`, legacyNames);
              idx = indexByName.get(name);
              if (idx === undefined) {
                fail('UNKNOWN_PERSON', `items[${i}].sharedBy names unknown person ${brief(name)}`);
              }
            }
          }
          if (local.has(idx)) {
            fail('DUPLICATE_NAME', `items[${i}].sharedBy lists ${brief(people[idx].name)} twice`);
          }
          local.add(idx);
          return idx;
        }).sort((a, b) => a - b);
        if (sharers.length === people.length) sharers = null; // everyone
      }
      const sharerList = sharers ?? people.map((_, idx) => idx);
      if (amount !== 0n && sharerList.every((idx) => weightInts[idx] === 0n)) {
        fail('ZERO_WEIGHTS', `items[${i}] (${brief(label)}) is shared only by zero-weight people`);
      }
      const key = sharers === null ? 'ALL' : sharers.join(',');
      const group = groups.get(key);
      if (group) group.amountSum += amount;
      else groups.set(key, { sharers, amountSum: amount });
      return {
        label,
        amount: formatMoney(amount, currency),
        ...(sharers === null ? {} : { sharedBy: [...sharers] }),
      };
    });

    // Exact shares over one common denominator L = lcm of group weight
    // sums: share_i = N_i x T_i / L with T_i = sum over groups
    // containing i of amountSum x (L / W_group). Accumulating T_i is
    // integer addition, so thousands of items cannot make denominators
    // explode the way naive rational addition does; L itself is
    // budget-capped against the grouped sharer-entry count.
    const groupList = [...groups.values()].filter((g) => g.amountSum !== 0n);
    subtotalTotal = [...groups.values()].reduce((a, g) => a + g.amountSum, 0n);
    checkMagnitude(subtotalTotal, 'subtotal total');
    let groupedEntries = 0;
    for (const g of groupList) {
      g.sharerList = g.sharers ?? people.map((_, idx) => idx);
      g.weightSum = g.sharers === null
        ? weightSum
        : g.sharerList.reduce((a, idx) => a + weightInts[idx], 0n);
      groupedEntries += g.sharerList.length;
    }
    const limitDigits = Math.max(1, Math.min(MAX_SHARE_DENOMINATOR_DIGITS,
      Math.floor(SHARE_WORK_BUDGET / Math.max(1, groupedEntries))));
    let L = 1n;
    let approxBits = 0;
    for (const g of groupList) {
      const mult = g.weightSum / bgcd(L, g.weightSum);
      if (mult === 1n) continue;
      approxBits += bitLength(mult);
      if (approxBits > limitDigits * 3.33 + 64) {
        if (approxDigits(L * mult) > limitDigits) {
          fail('TOO_COMPLEX',
            'item sharer combinations exceed the exact-arithmetic budget ' +
            `(common share denominator would exceed ${limitDigits} digits across ` +
            `${groupedEntries} grouped sharer entries); simplify weights or sharer sets`);
        }
        approxBits = bitLength(L * mult);
      }
      L *= mult;
    }
    const tNumerators = people.map(() => 0n);
    for (const g of groupList) {
      const contribution = g.amountSum * (L / g.weightSum);
      for (const idx of g.sharerList) tNumerators[idx] += contribution;
    }
    // No per-person reduction: numerator_i / L is already exact.
    subtotalNums = people.map((_, i) => weightInts[i] * tNumerators[i]);
    subtotalDen = L;
  } else {
    const subtotal = parseMoney(input.subtotal, currency);
    normalizedSubtotal = formatMoney(subtotal, currency);
    subtotalTotal = subtotal;
    subtotalNums = weightInts.map((n) => subtotal * n);
    subtotalDen = weightSum;
  }

  [subtotalNums, subtotalDen] = reduceCommonShares(subtotalNums, subtotalDen);
  const subtotalPer = allocateFromShares(subtotalTotal, subtotalNums, subtotalDen, weightInts,
    subtotalTotal > 0n ? 1n : subtotalTotal < 0n ? -1n : 0n);
  subtotalPer.forEach((a, i) => checkMagnitude(a, `subtotal allocation for ${brief(people[i].name)}`));

  if (subtotalTotal < 0n &&
      (discountPct.num !== 0n || taxPct.num !== 0n || tipPct.num !== 0n)) {
    fail('NEGATIVE_SUBTOTAL',
      'net-refund bill (negative subtotal) with discount/tax/tip percent is not supported; ' +
      'split the refund without percents so every cent stays explainable');
  }

  // ---- staged percents: share_i = base_i x pct/100, exactly
  function stage(name, basePer, pct) {
    const baseTotal = basePer.reduce((a, b) => a + b, 0n);
    const exact = rational(baseTotal * pct.num, pct.den * 100n);
    const rounded = rRoundHalfAway(exact);
    checkMagnitude(rounded, `${name} total`);
    const [shareNums, shareDen] = reduceCommonShares(
      basePer.map((b) => b * pct.num), pct.den * 100n);
    const allocations = allocateFromShares(
      rounded, shareNums, shareDen, basePer.map((b) => (b < 0n ? -b : b)),
      exact.num > 0n ? 1n : exact.num < 0n ? -1n : 0n);
    allocations.forEach((a, i) =>
      checkMagnitude(a, `${name} allocation for ${brief(people[i].name)}`));
    return {
      name,
      baseMinor: baseTotal.toString(),
      percent: rationalToString(pct),
      exactAmount: rationalToString(exact),
      roundedMinor: rounded.toString(),
      allocationWeights: basePer.map(String),
      exactShareDenominator: shareDen.toString(),
      exactShareNumerators: shareNums.map(String),
      allocationsMinor: allocations.map(String),
      _allocations: allocations,
    };
  }

  const subtotalStage = {
    name: 'subtotal',
    baseMinor: subtotalTotal.toString(),
    percent: null,
    exactAmount: subtotalTotal.toString(),
    roundedMinor: subtotalTotal.toString(),
    allocationWeights: people.map((p) => rationalToString(p.weight)),
    // Always present, itemized included: exact share_i =
    // exactShareNumerators[i] / exactShareDenominator, the accumulated
    // share each allocation is within <1 minor unit of. The common
    // denominator is recorded once, never repeated per person.
    exactShareDenominator: subtotalDen.toString(),
    exactShareNumerators: subtotalNums.map(String),
    allocationsMinor: subtotalPer.map(String),
    _allocations: subtotalPer,
  };

  const discount = stage('discount', subtotalPer, discountPct);
  const afterDiscountPer = subtotalPer.map((s, i) => s - discount._allocations[i]);
  const tax = stage('tax', afterDiscountPer, taxPct);
  const tipBasePer = tipBase === 'pre-tax'
    ? afterDiscountPer
    : afterDiscountPer.map((s, i) => s + tax._allocations[i]);
  const tip = stage('tip', tipBasePer, tipPct);

  const totalsPer = people.map((_, i) =>
    subtotalPer[i] - discount._allocations[i] + tax._allocations[i] + tip._allocations[i]);
  totalsPer.forEach((a, i) => checkMagnitude(a, `total for ${brief(people[i].name)}`));
  const grandTotal = totalsPer.reduce((a, b) => a + b, 0n);
  checkMagnitude(grandTotal, 'grand total');

  const stages = [subtotalStage, discount, tax, tip].map(({ _allocations, ...rest }) => rest);

  const result = {
    currency,
    exponent: CURRENCIES[currency],
    people: people.map((p, i) => ({
      name: p.name,
      weight: rationalToString(p.weight),
      subtotalMinor: subtotalPer[i].toString(),
      discountMinor: discount._allocations[i].toString(),
      taxMinor: tax._allocations[i].toString(),
      tipMinor: tip._allocations[i].toString(),
      totalMinor: totalsPer[i].toString(),
      total: formatMoney(totalsPer[i], currency),
    })),
    stages,
    grandTotalMinor: grandTotal.toString(),
    grandTotal: formatMoney(grandTotal, currency),
  };

  const normalizedInput = {
    currency,
    people: people.map((p) => ({ name: p.name, weight: rationalToString(p.weight) })),
    ...(hasItems ? { items: normalizedItems } : { subtotal: normalizedSubtotal }),
    discountPercent: rationalToString(discountPct),
    taxPercent: rationalToString(taxPct),
    tipPercent: rationalToString(tipPct),
    tipBase,
  };

  result.certificate = makeCertificate(normalizedInput, result);
  return result;
}

export function splitBill(input) {
  return guard(() => splitBillInternal(input), 'split input');
}

// ----------------------------------------------------------------- certificate
// Strict JSON-value validation: only values that survive JSON
// serialization unchanged are accepted. NaN/Infinity/-0, BigInt,
// functions, symbols (as values or keys), sparse arrays, extra array
// properties, accessor/non-enumerable properties, non-plain objects,
// lone surrogates, excessive depth/node count all fail closed. This
// closes the canonicalization collisions where NaN masqueraded as null
// or an extra array property vanished from the checksum.
const MAX_CERT_DEPTH = 64;
const MAX_CERT_NODES = 5_000_000;
// Total string characters (values + keys): a certificate past the byte
// cap is refused before canonicalization builds a giant string.
const MAX_CERT_STRING_CHARS = 40_000_000;

function assertJsonValue(root) {
  let nodes = 0;
  let stringChars = 0;
  const stack = [[root, 0]];
  // Scalar validation shared by the stack walk and the large-array fast
  // path. Returns true for a valid JSON scalar, false for an object
  // (caller walks it), and fails named on any non-JSON value.
  const checkScalar = (value) => {
    if (value === null) return true;
    const type = typeof value;
    if (type === 'string') {
      stringChars += value.length;
      if (stringChars > MAX_CERT_STRING_CHARS) {
        fail('BAD_CERTIFICATE', 'certificate strings exceed the size cap');
      }
      if (LONE_SURROGATE_RE.test(value)) {
        fail('BAD_CERTIFICATE', 'certificate contains a lone surrogate string');
      }
      return true;
    }
    if (type === 'number') {
      if (!Number.isFinite(value) || Object.is(value, -0)) {
        fail('BAD_CERTIFICATE', 'certificate contains a non-JSON number (NaN/Infinity/-0)');
      }
      return true;
    }
    if (type === 'boolean') return true;
    if (type !== 'object') {
      fail('BAD_CERTIFICATE', `certificate contains a non-JSON value of type ${type}`);
    }
    return false;
  };
  while (stack.length > 0) {
    const [value, depth] = stack.pop();
    if (++nodes > MAX_CERT_NODES) fail('BAD_CERTIFICATE', 'certificate has too many values');
    if (depth > MAX_CERT_DEPTH) fail('BAD_CERTIFICATE', 'certificate is nested too deeply');
    if (checkScalar(value)) continue;
    if (Object.getOwnPropertySymbols(value).length > 0) {
      fail('BAD_CERTIFICATE', 'certificate contains symbol-keyed properties');
    }
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        fail('BAD_CERTIFICATE', 'certificate contains a non-plain array');
      }
      if (value.length > 64) {
        // Fast path for arrays beyond trivial size post-gate
        // (sharedBy up to 2M entries in one array, or spread across
        // 10,000 items; people/items/stage arrays up to 10,000). The
        // descriptor-object
        // walk below cost 4.1s CPU +767MB on a maximum sharedBy —
        // ~80% of verify — re-proving what the structural gate already
        // bounded (hostile re-verify 2026-12-20, §3). Here: enumerable
        // key count + last key reject extra enumerable properties,
        // holes, and non-enumerable indices (index keys sort first,
        // so cancellation cannot hide an extra property past the last
        // key); then a direct index loop validates scalars inline
        // without stack churn. Per-index descriptor checks were
        // measured at 0.32-0.50s CPU per 2M entries — a third of the
        // whole verify budget, pushing cold runs over 1s — so accessor
        // detection is NOT retained at this size, and neither is
        // detection of a non-enumerable extra property (a full
        // own-names enumeration is ~1s/2M). Both are inert here: the
        // gate already read every entry, canonical JSON and
        // recomputation read the same indices, so a consistent getter
        // materializes exactly the values that were checksummed and
        // an inconsistent/throwing one fails checksum/recomputation;
        // a non-enumerable extra is never read by any layer. Arrays
        // of at most 64 entries below keep the exact descriptor
        // validation, so ordinary certificates are checked exactly
        // as before.
        const keys = Object.keys(value);
        if (keys.length !== value.length ||
            keys[keys.length - 1] !== String(value.length - 1)) {
          fail('BAD_CERTIFICATE',
            'certificate array is sparse or carries an extra property');
        }
        if (depth + 1 > MAX_CERT_DEPTH) {
          fail('BAD_CERTIFICATE', 'certificate is nested too deeply');
        }
        for (let i = 0; i < value.length; i++) {
          const entry = value[i];
          if (checkScalar(entry)) {
            if (++nodes > MAX_CERT_NODES) {
              fail('BAD_CERTIFICATE', 'certificate has too many values');
            }
          } else {
            stack.push([entry, depth + 1]);
          }
        }
        continue;
      }
      const descriptors = Object.getOwnPropertyDescriptors(value);
      // Descriptor count first, before pushing any element: a dense
      // plain array has exactly length+1 own descriptors (indices +
      // length). Extra properties (where a giant structure could
      // hide off-schema) and holes both break the count, and are
      // rejected here without walking the hidden value (BUG-V4-3).
      if (Object.keys(descriptors).length !== value.length + 1) {
        fail('BAD_CERTIFICATE',
          'certificate array is sparse or carries an extra property');
      }
      for (const [key, desc] of Object.entries(descriptors)) {
        if (key === 'length') continue;
        if (!desc.enumerable || !('value' in desc)) {
          fail('BAD_CERTIFICATE', 'certificate array carries a non-data property');
        }
        stack.push([desc.value, depth + 1]);
      }
    } else {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        fail('BAD_CERTIFICATE', 'certificate contains a non-plain object');
      }
      // Own-names vs enumerable-keys count first: post-gate objects
      // have at most 11 enumerable keys, but a flood of
      // non-enumerable properties would otherwise force a descriptor
      // object for every one before rejection. A count mismatch is
      // exactly "a non-enumerable property exists".
      if (Object.getOwnPropertyNames(value).length !== Object.keys(value).length) {
        fail('BAD_CERTIFICATE', 'certificate contains a non-data property');
      }
      const descriptors = Object.getOwnPropertyDescriptors(value);
      for (const [key, desc] of Object.entries(descriptors)) {
        stringChars += key.length;
        if (stringChars > MAX_CERT_STRING_CHARS) {
          fail('BAD_CERTIFICATE', 'certificate strings exceed the size cap');
        }
        if (!desc.enumerable || !('value' in desc)) {
          fail('BAD_CERTIFICATE', 'certificate contains a non-data property');
        }
        stack.push([desc.value, depth + 1]);
      }
    }
  }
}

// Callers validate with assertJsonValue first (verify) or construct the
// value themselves (makeCertificate/recomputation), so encoding does
// not re-validate on every pass.
function canonicalJson(value) {
  const encode = (v) => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) {
      // Large scalar arrays (a maximum sharedBy is 2M indices):
      // JSON.stringify is byte-identical to per-element encoding for
      // null/string/number/boolean elements, and ~10x cheaper than
      // map(encode).join(',') at that size. Any object element falls
      // back to the recursive path (key sorting still applies).
      if (v.length > 1024) {
        let scalar = true;
        for (let i = 0; i < v.length; i++) {
          const e = v[i];
          if (e !== null && typeof e !== 'string' &&
              typeof e !== 'number' && typeof e !== 'boolean') {
            scalar = false;
            break;
          }
        }
        if (scalar) return JSON.stringify(v);
      }
      return `[${v.map(encode).join(',')}]`;
    }
    const keys = Object.keys(v).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${encode(v[k])}`).join(',')}}`;
  };
  return encode(value);
}

function checksumOf(objWithoutChecksum) {
  return createHash('sha256').update(canonicalJson(objWithoutChecksum), 'utf8').digest('hex');
}

// A certificate is a proof artifact people attach and forward; its
// size is capped by name. With sharedBy as indices and the share
// denominator recorded once, every combination inside the other caps
// that a real bill could produce is far below this; only contrived
// maxima-stacking (10,000 long names x 10,000 long labels x millions
// of sharer entries x huge-denominator weights) reaches it, and then
// the split rejects TOO_COMPLEX instead of emitting a giant artifact.
const MAX_CERT_BYTES = 32 * 1024 * 1024;
const certByteLength = (canonical) => new TextEncoder().encode(canonical).length;

function makeCertificate(normalizedInput, result) {
  // Deep copies: mutating the result must never mutate the certificate.
  const deepCopy = (v) => JSON.parse(JSON.stringify(v));
  const cert = {
    version: 3,
    kind: 'exactsplit-certificate',
    input: deepCopy(normalizedInput),
    currency: result.currency,
    exponent: result.exponent,
    stages: deepCopy(result.stages),
    people: deepCopy(result.people),
    grandTotalMinor: result.grandTotalMinor,
    grandTotal: result.grandTotal,
    invariants: [
      'sum of each stage allocations == that stage rounded total',
      'every stage allocation is within <1 minor unit of its exact rational share',
      'grand total == subtotal - discount + tax + tip, exactly, in minor units',
      'sum of per-person totals == grand total',
    ],
  };
  const canonical = canonicalJson(cert);
  const bytes = certByteLength(canonical);
  if (bytes > MAX_CERT_BYTES) {
    fail('TOO_COMPLEX',
      `certificate would be ${bytes} bytes, exceeding the ${MAX_CERT_BYTES}-byte cap; ` +
      'reduce people/items/sharedBy entries or simplify weights');
  }
  cert.checksum = createHash('sha256').update(canonical, 'utf8').digest('hex');
  return cert;
}

// Independent verification (certificate versions 3 and 2; v2 bodies
// are compared semantically against a v3 recomputation — exact shares
// as rationals, sharedBy names mapped to indices — so certificates
// issued before the v3 format change still verify). Layers, none of
// which trusts the others:
//  0. strict JSON schema (non-JSON values fail closed before checksum);
//  1. checksum over the canonical certificate body;
//  2. arithmetic checks directly on the certificate's own numbers
//     (sums, <1-minor-unit bounds via cross-multiplication);
//  3. full recomputation from cert.input and field-by-field comparison.
// Changing any single digit anywhere breaks at least one layer.
// Note: this proves the split is internally exact and untampered since
// issuance; it is not a signature — someone who rewrites the input AND
// every derived field AND the checksum has simply issued a new certificate
// for a different bill (documented in README).
// Hostile certificates fail closed with named reasons and never throw;
// the error list is capped so verification cannot flood output.
const MAX_VERIFY_ERRORS = 20;

export function verifyCertificate(cert) {
  const errors = [];
  let suppressed = 0;
  const bad = (msg) => {
    if (errors.length < MAX_VERIFY_ERRORS) errors.push(msg);
    else suppressed++;
  };
  try {
    verifyCertificateInner(cert, bad);
  } catch (e) {
    bad(`certificate could not be verified safely: ${brief(e && e.message ? e.message : String(e))}`);
  }
  if (suppressed > 0) errors.push(`... and ${suppressed} more errors (truncated)`);
  return { ok: errors.length === 0, errors };
}


// Semantic body comparison for version-2 certificates against a fresh
// v3 recomputation of the same input. Exact shares compare as
// rationals (v2 stored reduced "num/den" per person; v3 stores
// numerators over one common denominator), sharedBy names map to the
// indices v3 normalizes to, and the key sets must match exactly so
// added fields cannot hide.
function verifyV2Body(cert, recomputed, bad) {
  const eq = (a, b) => {
    if (a === b) return true;
    if (typeof a !== typeof b || a === null || b === null ||
        typeof a !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
      return a.length === b.length && a.every((v, i) => eq(v, b[i]));
    }
    const ka = Object.keys(a); const kb = Object.keys(b);
    return ka.length === kb.length &&
      ka.every((k) => Object.hasOwn(b, k) && eq(a[k], b[k]));
  };
  const topKeys = ['version', 'kind', 'input', 'currency', 'exponent', 'stages',
    'people', 'grandTotalMinor', 'grandTotal', 'invariants', 'checksum'];
  if (!eq(Object.keys(cert).sort(), [...topKeys].sort())) {
    bad('recomputation from certificate input does not match certificate body (top-level keys)');
  }
  for (const field of ['kind', 'currency', 'exponent', 'people',
    'grandTotalMinor', 'grandTotal', 'invariants']) {
    if (!eq(cert[field], recomputed[field])) {
      bad(`recomputation from certificate input does not match certificate body (${field})`);
    }
  }
  // Input: map v2 sharedBy names to v3 indices, then compare exactly.
  try {
    const input = JSON.parse(JSON.stringify(cert.input));
    const nameIndex = new Map();
    (input.people ?? []).forEach((person, i) => {
      if (!nameIndex.has(person?.name)) nameIndex.set(person?.name, i);
    });
    if (Array.isArray(input.items)) {
      for (const item of input.items) {
        if (Array.isArray(item?.sharedBy)) {
          item.sharedBy = item.sharedBy.map((entry) =>
            (typeof entry === 'string' ? (nameIndex.get(entry) ?? -1) : entry));
        }
      }
    }
    if (!eq(input, recomputed.input)) {
      bad('recomputation from certificate input does not match certificate body (input)');
    }
  } catch {
    bad('recomputation from certificate input does not match certificate body (input)');
  }
  if (!Array.isArray(cert.stages) || cert.stages.length !== 4) return;
  const stageKeys = ['name', 'baseMinor', 'percent', 'exactAmount', 'roundedMinor',
    'allocationWeights', 'exactShares', 'allocationsMinor'];
  const shareRe = /^(0|-?[1-9][0-9]*)(\/([1-9][0-9]*))?$/;
  cert.stages.forEach((st, si) => {
    const expected = recomputed.stages[si];
    if (st === null || typeof st !== 'object' ||
        !eq(Object.keys(st).sort(), [...stageKeys].sort())) {
      bad(`recomputation mismatch in stage ${brief(st?.name)} (keys)`);
      return;
    }
    for (const field of ['name', 'baseMinor', 'percent', 'exactAmount',
      'roundedMinor', 'allocationWeights', 'allocationsMinor']) {
      if (!eq(st[field], expected[field])) {
        bad(`recomputation mismatch in stage ${brief(st.name)} (${field})`);
      }
    }
    const shares = st.exactShares;
    const nums = expected.exactShareNumerators;
    if (!Array.isArray(shares) || shares.length !== nums.length) {
      bad(`recomputation mismatch in stage ${brief(st.name)} (exactShares)`);
      return;
    }
    const den = BigInt(expected.exactShareDenominator);
    shares.forEach((shareStr, i) => {
      const m = typeof shareStr === 'string' && shareStr.length <= 50_000
        ? shareRe.exec(shareStr) : null;
      if (!m || BigInt(m[1]) * den !== BigInt(nums[i]) * (m[3] ? BigInt(m[3]) : 1n)) {
        bad(`recomputation mismatch in stage ${brief(st.name)} exactShares[${i}]`);
      }
    });
  });
}

// Structural gate before the JSON-value walk (BUG-V4-3, the fourth
// verify-DoS of the same class). Per-field pre-caps kept losing to
// the next placement: a giant array under an unknown field, inside
// people[0], or as an item's sharedBy forced assertJsonValue to walk
// millions of nodes before any schema check rejected it. The gate
// closes the class instead of the list. In O(people + items) reads
// that never touch a leaf value's contents, it proves the
// certificate has exactly the schema's shape for its version: exact
// key sets at every object level, every array length-capped
// (sharedBy summed across items), and every leaf a bounded scalar.
// After the gate there is nowhere for extra nodes to hide — the
// assertJsonValue walk is bounded by the schema caps themselves
// (~2.3M nodes worst case: a genuine maximum-size certificate), and
// extra array properties are rejected there by descriptor count
// before any hidden value is walked. Unknown keys are detected from
// the key list alone; their values are never read, and untrusted
// values are never echoed into error messages.
const MAX_CERT_STRING_FIELD = 100_000; // genuine fields are far below:
  // names/labels <= 400 UTF-16 units, share strings <= 40k (layer-2 caps)
const CERT_TOP_KEYS = ['version', 'kind', 'input', 'currency', 'exponent',
  'stages', 'people', 'grandTotalMinor', 'grandTotal', 'invariants', 'checksum'];
const CERT_PEOPLE_KEYS = ['name', 'weight', 'subtotalMinor', 'discountMinor',
  'taxMinor', 'tipMinor', 'totalMinor', 'total'];
const CERT_STAGE_KEYS_V3 = ['name', 'baseMinor', 'percent', 'exactAmount',
  'roundedMinor', 'allocationWeights', 'exactShareDenominator',
  'exactShareNumerators', 'allocationsMinor'];
const CERT_STAGE_KEYS_V2 = ['name', 'baseMinor', 'percent', 'exactAmount',
  'roundedMinor', 'allocationWeights', 'exactShares', 'allocationsMinor'];
const CERT_INPUT_BASE_KEYS = ['currency', 'people', 'discountPercent',
  'taxPercent', 'tipPercent', 'tipBase'];

function certStructuralGate(cert, bad) {
  const fail = (msg) => { bad(msg); return false; };
  const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const keysAre = (obj, allowed) => {
    const keys = Object.keys(obj);
    return keys.length === allowed.length &&
      keys.every((k) => allowed.includes(k));
  };
  const stringField = (v, what) => typeof v !== 'string'
    ? `${what} must be a string`
    : v.length > MAX_CERT_STRING_FIELD
      ? `${what} exceeds the ${MAX_CERT_STRING_FIELD}-char field cap` : null;
  const stringArray = (v, what, cap) => {
    if (!Array.isArray(v)) return `${what} must be an array`;
    if (v.length > cap) return `${what} exceeds the ${cap}-entry cap`;
    for (let i = 0; i < v.length; i++) {
      const err = stringField(v[i], `${what}[${i}]`);
      if (err) return err;
    }
    return null;
  };
  // Objects whose every field is a bounded string (people entries).
  const stringObject = (v, what, keys) => {
    if (!isObject(v) || !keysAre(v, keys)) {
      return `${what} must be an object with exactly the keys ${keys.join(', ')}`;
    }
    for (const k of keys) {
      const err = stringField(v[k], `${what}.${k}`);
      if (err) return err;
    }
    return null;
  };
  let err;

  if (!keysAre(cert, CERT_TOP_KEYS)) {
    return fail('certificate must have exactly the top-level keys ' +
      CERT_TOP_KEYS.join(', '));
  }
  if (cert.version !== 2 && cert.version !== 3) {
    return fail('unsupported certificate version (only 2 and 3 verify)');
  }
  if (cert.kind !== 'exactsplit-certificate') {
    return fail('kind must be "exactsplit-certificate"');
  }
  for (const k of ['currency', 'grandTotalMinor', 'grandTotal', 'checksum']) {
    if ((err = stringField(cert[k], k))) return fail(err);
  }
  if (typeof cert.exponent !== 'number') return fail('exponent must be a number');
  if ((err = stringArray(cert.invariants, 'invariants', 100))) return fail(err);

  if (!Array.isArray(cert.people)) return fail('people must be an array');
  if (cert.people.length > MAX_PEOPLE) {
    return fail(`people exceeds the ${MAX_PEOPLE}-person cap`);
  }
  for (let i = 0; i < cert.people.length; i++) {
    if ((err = stringObject(cert.people[i], `people[${i}]`, CERT_PEOPLE_KEYS))) {
      return fail(err);
    }
  }

  if (!Array.isArray(cert.stages) || cert.stages.length !== 4) {
    return fail('stages must be an array of 4 (subtotal, discount, tax, tip)');
  }
  const stageKeys = cert.version === 3 ? CERT_STAGE_KEYS_V3 : CERT_STAGE_KEYS_V2;
  for (let i = 0; i < 4; i++) {
    const st = cert.stages[i];
    const what = `stages[${i}]`;
    if (!isObject(st) || !keysAre(st, stageKeys)) {
      return fail(`${what} must be an object with exactly the keys ` +
        stageKeys.join(', '));
    }
    for (const k of ['name', 'baseMinor', 'exactAmount', 'roundedMinor']) {
      if ((err = stringField(st[k], `${what}.${k}`))) return fail(err);
    }
    if (st.percent !== null && (err = stringField(st.percent, `${what}.percent`))) {
      return fail(err);
    }
    if ((err = stringArray(st.allocationWeights, `${what}.allocationWeights`, MAX_PEOPLE))) {
      return fail(err);
    }
    if ((err = stringArray(st.allocationsMinor, `${what}.allocationsMinor`, MAX_PEOPLE))) {
      return fail(err);
    }
    if (cert.version === 3) {
      if ((err = stringField(st.exactShareDenominator, `${what}.exactShareDenominator`))) {
        return fail(err);
      }
      if ((err = stringArray(st.exactShareNumerators, `${what}.exactShareNumerators`, MAX_PEOPLE))) {
        return fail(err);
      }
    } else if ((err = stringArray(st.exactShares, `${what}.exactShares`, MAX_PEOPLE))) {
      return fail(err);
    }
  }

  const input = cert.input;
  if (!isObject(input) ||
      !(keysAre(input, [...CERT_INPUT_BASE_KEYS, 'items']) ||
        keysAre(input, [...CERT_INPUT_BASE_KEYS, 'subtotal']))) {
    return fail('input must be an object with exactly the keys ' +
      `${CERT_INPUT_BASE_KEYS.join(', ')}, plus one of items/subtotal`);
  }
  for (const k of ['currency', 'discountPercent', 'taxPercent', 'tipPercent', 'tipBase']) {
    if ((err = stringField(input[k], `input.${k}`))) return fail(err);
  }
  if (!Array.isArray(input.people)) return fail('input.people must be an array');
  if (input.people.length > MAX_PEOPLE) {
    return fail(`input.people exceeds the ${MAX_PEOPLE}-person cap`);
  }
  for (let i = 0; i < input.people.length; i++) {
    if ((err = stringObject(input.people[i], `input.people[${i}]`, ['name', 'weight']))) {
      return fail(err);
    }
  }
  if (Object.hasOwn(input, 'subtotal')) {
    if ((err = stringField(input.subtotal, 'input.subtotal'))) return fail(err);
  } else {
    if (!Array.isArray(input.items)) return fail('input.items must be an array');
    if (input.items.length > MAX_ITEMS) {
      return fail(`input.items exceeds the ${MAX_ITEMS}-item cap`);
    }
    // First pass reads only item shapes and sharedBy LENGTHS, summed
    // in O(items): an over-cap total dies before any sharedBy entry
    // is touched. Entries (v3 indices, v2 names) are checked second.
    const sharedBys = [];
    let sharedByEntries = 0;
    for (let i = 0; i < input.items.length; i++) {
      const item = input.items[i];
      const what = `input.items[${i}]`;
      if (!isObject(item) ||
          !(keysAre(item, ['label', 'amount']) ||
            keysAre(item, ['label', 'amount', 'sharedBy']))) {
        return fail(`${what} must be an object with exactly the keys ` +
          'label, amount, and optionally sharedBy');
      }
      if ((err = stringField(item.label, `${what}.label`))) return fail(err);
      if ((err = stringField(item.amount, `${what}.amount`))) return fail(err);
      if (Object.hasOwn(item, 'sharedBy')) {
        if (!Array.isArray(item.sharedBy)) {
          return fail(`${what}.sharedBy must be an array`);
        }
        sharedByEntries += item.sharedBy.length;
        if (sharedByEntries > MAX_SHARED_BY_ENTRIES) {
          return fail(`input sharedBy exceeds the ${MAX_SHARED_BY_ENTRIES}-entry cap`);
        }
        sharedBys.push(item.sharedBy);
      }
    }
    for (const sharedBy of sharedBys) {
      for (let i = 0; i < sharedBy.length; i++) {
        const entry = sharedBy[i];
        if (typeof entry !== 'number' &&
            (err = stringField(entry, 'input sharedBy entry'))) return fail(err);
      }
    }
  }
  return true;
}

function verifyCertificateInner(cert, bad) {
  if (cert === null || typeof cert !== 'object' || Array.isArray(cert)) {
    bad('certificate must be a JSON object');
    return;
  }
  if (!certStructuralGate(cert, bad)) return;
  try {
    assertJsonValue(cert);
  } catch (e) {
    bad(e.message);
    return; // non-JSON values: nothing downstream can be trusted
  }
  let bodyCanonical = null;
  if (typeof cert.checksum !== 'string' || !/^[0-9a-f]{64}$/.test(cert.checksum)) {
    bad('checksum missing or not a sha256 hex string');
  } else {
    const { checksum, ...body } = cert;
    let canonical = null;
    try { canonical = canonicalJson(body); } catch { bad('certificate body is not canonically serializable'); }
    if (canonical !== null) {
      // v3 issuance caps certificate bytes; a larger v3 body cannot be
      // genuine. (v2 had no cap, so v2 bodies are bounded only by the
      // string-char cap in assertJsonValue.)
      if (cert.version === 3 && certByteLength(canonical) > MAX_CERT_BYTES) {
        bad(`certificate exceeds the ${MAX_CERT_BYTES}-byte cap`);
        return;
      }
      bodyCanonical = canonical;
      const actual = createHash('sha256').update(canonical, 'utf8').digest('hex');
      if (actual !== checksum) {
        bad('checksum mismatch: certificate body was modified after issuance');
      }
    }
  }

  // Layer 2: arithmetic on the certificate's own numbers. Minor-unit
  // strings are length-capped before BigInt() so a multi-megabyte digit
  // string cannot force unbounded work or flood the error output.
  const intRe = /^(0|-?[1-9][0-9]*)$/;
  const asBig = (v) =>
    (typeof v === 'string' && v.length <= 80 && intRe.test(v) ? BigInt(v) : null);
  // Exact-share strings: per-string and aggregate caps consistent with
  // what split can issue under its complexity budgets (numerators over
  // a common denominator, total bounded by the digit budgets), so a
  // genuine certificate always passes and a hostile one cannot force
  // unbounded BigInt parsing across stages.
  const MAX_SHARE_CHARS_TOTAL = 10_000_000;
  let shareChars = 0;
  const shareRe = /^(0|-?[1-9][0-9]*)(\/([1-9][0-9]*))?$/;
  const asShareV2 = (v) => {
    if (typeof v !== 'string' || v.length > 50_000) return null;
    shareChars += v.length;
    if (shareChars > MAX_SHARE_CHARS_TOTAL) return null;
    const m = shareRe.exec(v);
    if (!m) return null;
    return { num: BigInt(m[1]), den: m[3] ? BigInt(m[3]) : 1n };
  };
  const asShareV3 = (st, allocCount) => {
    const denStr = st?.exactShareDenominator;
    const nums = st?.exactShareNumerators;
    if (typeof denStr !== 'string' || denStr.length > 40_000 ||
        denStr.length * Math.max(allocCount, 1) > 40_000_000 ||
        !/^[1-9][0-9]*$/.test(denStr) ||
        !Array.isArray(nums) || nums.length !== allocCount) return null;
    shareChars += denStr.length;
    for (const n of nums) {
      if (typeof n !== 'string' || n.length > 40_000 || !intRe.test(n)) return null;
      shareChars += n.length;
    }
    if (shareChars > MAX_SHARE_CHARS_TOTAL) return null;
    return { den: BigInt(denStr), nums: nums.map(BigInt) };
  };
  try {
    if (!Array.isArray(cert.stages) || cert.stages.length !== 4) {
      bad('stages must be an array of 4 (subtotal, discount, tax, tip)');
    } else {
      for (const st of cert.stages) {
        // Genuine certificates carry at most MAX_PEOPLE allocations per
        // stage; cap before any per-allocation BigInt work so a forged
        // certificate cannot multiply a huge share denominator by an
        // unbounded allocation count (hostile v3, BUG-V3-1).
        if (Array.isArray(st?.allocationsMinor) &&
            st.allocationsMinor.length > MAX_PEOPLE) {
          bad(`stage ${brief(st?.name)}: allocationsMinor exceeds the ${MAX_PEOPLE}-person cap`);
          continue;
        }
        const rounded = asBig(st?.roundedMinor);
        const allocs = Array.isArray(st?.allocationsMinor) ? st.allocationsMinor.map(asBig) : null;
        if (rounded === null || !allocs || allocs.some((a) => a === null)) {
          bad(`stage ${brief(st?.name)}: non-integer minor units`);
          continue;
        }
        const sum = allocs.reduce((a, b) => a + b, 0n);
        if (sum !== rounded) {
          bad(`stage ${brief(st.name)}: allocations sum to ${sum}, stage total is ${rounded} (difference ${sum - rounded})`);
        }
        if (cert.version === 3) {
          const share = asShareV3(st, allocs.length);
          if (share === null) {
            bad(`stage ${brief(st.name)}: exactShareNumerators/exactShareDenominator missing, malformed, or over the size cap`);
            continue;
          }
          share.nums.forEach((num, i) => {
            // |alloc - num/den| < 1  <=>  |alloc*den - num| < den
            const diff = allocs[i] * share.den - num;
            if (!(diff > -share.den && diff < share.den)) {
              bad(`stage ${brief(st.name)}: allocation[${i}]=${allocs[i]} is >=1 minor unit from its exact share`);
            }
          });
        } else {
          if (!Array.isArray(st.exactShares) || st.exactShares.length !== allocs.length) {
            bad(`stage ${brief(st.name)}: exactShares must be an array with one exact share per allocation`);
            continue;
          }
          st.exactShares.forEach((shareStr, i) => {
            const share = asShareV2(shareStr);
            if (share === null) {
              bad(`stage ${brief(st.name)}: exactShares[${i}] unparsable or over the size cap`);
              return;
            }
            const diff = allocs[i] * share.den - share.num;
            if (!(diff > -share.den && diff < share.den)) {
              bad(`stage ${brief(st.name)}: allocation[${i}]=${allocs[i]} is >=1 minor unit from exact share ${brief(shareStr)}`);
            }
          });
        }
      }
      const [sub, disc, tax, tip] = cert.stages.map((s) => asBig(s?.roundedMinor));
      const grand = asBig(cert.grandTotalMinor);
      if ([sub, disc, tax, tip, grand].some((v) => v === null)) {
        bad('stage/grand totals must be integer minor-unit strings');
      } else if (sub - disc + tax + tip !== grand) {
        bad(`grand total ${grand} != subtotal - discount + tax + tip = ${sub - disc + tax + tip}`);
      }
    }
    if (!Array.isArray(cert.people) || cert.people.length === 0) {
      bad('people must be a non-empty array');
    } else if (cert.people.length > MAX_PEOPLE) {
      bad(`people exceeds the ${MAX_PEOPLE}-person cap`);
    } else {
      let peopleSum = 0n;
      for (const p of cert.people) {
        const parts = [p?.subtotalMinor, p?.discountMinor, p?.taxMinor, p?.tipMinor, p?.totalMinor].map(asBig);
        if (parts.some((v) => v === null)) {
          bad(`person ${brief(p?.name)}: non-integer minor units`);
          continue;
        }
        if (parts[0] - parts[1] + parts[2] + parts[3] !== parts[4]) {
          bad(`person ${brief(p.name)}: total != subtotal - discount + tax + tip`);
        }
        peopleSum += parts[4];
      }
      const grand = asBig(cert.grandTotalMinor);
      if (grand !== null && peopleSum !== grand) {
        bad(`per-person totals sum to ${peopleSum}, grand total is ${grand}`);
      }
    }
  } catch (e) {
    bad(`arithmetic check failed to run: ${brief(e.message)}`);
  }

  // Layer 3: recompute from the embedded input. v2 inputs recompute
  // under the name rules that were in force when they were issued.
  if (cert.version !== 2 && cert.version !== 3) return;
  try {
    const recomputed = splitBillInternal(cert.input,
      { legacyNames: cert.version === 2, trustedSharedBy: true }).certificate;
    if (cert.version === 3) {
      const { checksum: _a, ...expected } = recomputed;
      const { checksum: _b, ...actualBody } = cert;
      // Reuse the layer-1 canonical body instead of re-serializing a
      // potentially 12MB certificate a second time; identical string
      // comparison, computed once. (bodyCanonical is null only when
      // the checksum field itself was malformed.)
      if (canonicalJson(expected) !== (bodyCanonical ?? canonicalJson(actualBody))) {
        bad('recomputation from certificate input does not match certificate body');
      }
    } else {
      verifyV2Body(cert, recomputed, bad);
    }
  } catch (e) {
    bad(`recomputation from certificate input failed: ${brief(e.message)}`);
  }
}
