# ExactSplit

**Code Olympics Winter Championship 2026 — lane: Precision.**

Split a bill — items, weights, discount, tax, tip, refunds, currencies with
0, 2, 3 or 4 decimal places — and get a **proof certificate** that anyone can
verify independently. Change one digit of the certificate and verification
rejects it, naming exactly which invariant broke.

The problem is old and small and real: splitting money with floats and
ad-hoc rounding loses cents, and nobody can explain who was supposed to
absorb the last one. ExactSplit never loses one, and can prove it.

- No floating point anywhere: money is `BigInt` minor units, proportions
  are exact `BigInt` rationals.
- Nothing is rounded silently. An amount that is not an exact number of
  minor units for its currency (`1.234` USD, `100.5` JPY, `0.005` USD) is
  rejected with a named error, never guessed.
- Allocation is largest-remainder with a documented deterministic
  tie-break, so the odd cent always lands on the same person for the same
  input — and a refund exactly undoes the original split.
- Zero dependencies. Node ≥ 20 standard library only.

## Run it (under a minute, no install)

```sh
node --test            # the whole suite: 635 named tests, ~14 s on a shared 1.5-core VM
node src/cli.js demo   # itemized split + certificate self-check + tamper demo
```

```console
$ node src/cli.js split --currency USD --total 10.00 --people Ana,Ben,Citra --cert cert.json
USD split (exponent 2)
  Ana: 3.34 USD  (subtotal 334, discount -0, tax +0, tip +0 minor units)
  Ben: 3.33 USD  (subtotal 333, discount -0, tax +0, tip +0 minor units)
  Citra: 3.33 USD  (subtotal 333, discount -0, tax +0, tip +0 minor units)
  TOTAL: 10.00 USD (1000 minor units, exact)
  certificate written to cert.json — check it with: node src/cli.js verify cert.json

$ node src/cli.js verify cert.json
VALID: certificate is internally exact — every stage sums to its total,
every allocation is within <1 minor unit of its exact share, checksum matches.
Grand total 10.00 USD across 3 people.
```

Now attack it — give Ana one extra cent in the certificate:

```console
$ node src/cli.js verify cert-tampered.json   # people[0].totalMinor 334 -> 335
INVALID: certificate failed verification:
  - checksum mismatch: certificate body was modified after issuance
  - person "Ana": total != subtotal - discount + tax + tip
  - per-person totals sum to 1001, grand total is 1000
  - recomputation from certificate input does not match certificate body
(exit code 1)
```

Itemized bills, weights, percents (JSON input; amounts are strings on
purpose — JSON numbers are floats and cannot represent money):

```sh
node src/cli.js split --input bill.json --cert cert.json
```

```json
{"currency":"USD",
 "people":[{"name":"Ana","weight":"2"},{"name":"Ben"},{"name":"Citra"}],
 "items":[{"label":"Pizza","amount":"20.00"},
          {"label":"Salad (Ana only)","amount":"9.99","sharedBy":["Ana"]}],
 "discountPercent":"10","taxPercent":"8.25","tipPercent":"15"}
```

→ Ana 22.18, Ben 5.55, Citra 5.54, total 33.27 USD, with a per-stage audit
trail (`discount: base 2999 x 10% = 2999/10 -> 300 minor units`).

As a library: `import { splitBill, verifyCertificate, allocate, parseMoney, formatMoney } from './src/exact.js'`.
In library/JSON input, `sharedBy` entries may be person names or
0-based person indices.

## Design decisions

1. **Exact rationals, not decimal floats.** Weights and percents parse to
   reduced `BigInt` fractions (`8.25` → `33/4`, `1/3` stays `1/3`), so
   `0.1 + 0.2` class errors cannot exist.
2. **Allocation from accumulated exact shares.** Each person's exact
   rational share of a stage is computed first — for an itemized
   subtotal it accumulates across items (`amount × weight_i / sharer
   weights`, summed exactly, allocated once, never rounded per item);
   for a percent stage it is `base_i × pct`. Shares are rounded to the
   nearest minor unit and the sum repaired by moving single units to
   the people harmed least, which for non-negative shares is exactly
   classic largest-remainder. Tie-break, in order: least resulting
   deviation → larger weight (subtotal) or larger |base| (percent
   stages) → lower index in the people list. Guarantees, all
   property-tested: allocations sum to the total exactly; every
   allocation is within < 1 minor unit of its exact share, in
   aggregate, with no itemized exception (3 items of 0.01 among 3
   people give 1 cent each, not 3/0/0; 100 such items give 34/33/33);
   a zero weight / zero base receives exactly 0.
3. **Sign symmetry.** Allocating −T exactly negates allocating +T, person
   by person, so refunding a split never moves the odd cent to someone
   else. (Plain floor-based largest-remainder fails this; there is a test.)
4. **Staged percents, fixed order:** subtotal → discount (on subtotal) →
   tax (on discounted) → tip (on discounted pre-tax by default;
   `tipBase: "post-tax"` available). Each stage total is the exact
   rational rounded half-away-from-zero to a whole minor unit — a bill
   total must be payable — and the certificate records both the exact
   rational and the rounded value. Each stage is then allocated in
   proportion to each person's base for that stage, so someone who
   ordered nothing pays no tax or tip, and a 90/10 order split gets a
   90/10 discount split.
5. **Strict parsing, named rejections.** Plain decimal grammar only.
   Exponent notation (`1e100`), `NaN`, `Infinity`, thousands separators,
   leading zeros/`+`, `.5`, `5.`, hex, underscores, non-ASCII digits,
   `-0`, embedded whitespace, and excess written precision for the
   currency exponent are all rejected with a specific error code and
   message. Amounts must be strings; numbers are refused because they
   are already floats. Unknown object keys are refused (typo guard).
   Duplicate names are detected after trimming and Unicode NFC
   normalization; control, bidi-override, zero-width and other invisible
   format characters in names are refused (so `Ana` and `Ana\u200b`
   cannot impersonate each other on a receipt) — including combining
   grapheme joiner, variation selectors, tag characters, private-use
   areas, braille blank, Hangul fillers, and internal no-break spaces —
   as are lone surrogates;
   name length counts code points; emoji and other Unicode names are
   welcome (except sequences built from variation selectors or tag
   characters, which are refused as invisible-format risks). Library inputs must be plain dense data: sparse arrays,
   enumerable extra/symbol properties and inherited properties are
   rejected with named errors, never raw TypeErrors. One measured
   exception: in arrays longer than 64 entries, accessor and
   non-enumerable extra properties are not individually inspected
   (per-index descriptors cost seconds at certificate scale); every
   value read is still type- and range-checked, and a certificate is
   only ever issued as plain data. If you verify an untrusted
   in-memory object rather than parsed JSON, serialize it and
   re-verify the parsed result — the JSON/CLI/demo paths cannot
   carry getters at all.
6. **Currencies by ISO 4217 exponent:** every current alphabetic code
   that has a minor unit — 0 (JPY, KRW, VND, CLP, PYG, UGX, XAF, XOF,
   ISK, …), 2 (USD, EUR, ARS, PKR, BDT, VES, …), 3 (KWD, BHD, OMR, JOD,
   IQD, LYD, TND), and CLF's exceptional 4. Codes with no minor unit
   (XAU gold, XDR, XTS, XXX) are rejected rather than guessed, as are
   unknown codes. Codes must be three ASCII letters before
   case-folding, so lookalikes like `uſd` (long s) cannot fold into USD.
7. **Proof certificate (version 3).** JSON containing the normalized
   input (sharedBy normalized to person indices and omitted when an
   item is shared by everyone, so a long name is stored once, not
   copied into every item), every stage (base, percent, exact rational
   amount, rounded total, allocation weights, exact shares as
   numerators over one common denominator recorded once — always
   present, never null — allocations),
   per-person breakdown, grand total, the invariant list, and a SHA-256
   checksum over the canonical body. `verifyCertificate` checks, in
   order: strict JSON schema (NaN/Infinity/−0, BigInt, symbol keys,
   extra array properties, sparse arrays, non-plain objects all fail
   closed before the checksum, so nothing can masquerade as `null`);
   checksum; arithmetic directly on the certificate's own numbers
   (stage sums, <1-minor-unit bounds by cross-multiplication,
   grand-total identity); and full recomputation from the embedded
   input compared field by field. Hostile certificates — including
   throwing getters and proxies — fail closed with named reasons,
   never throw, and the error list is capped (20 + summary) with
   hostile values truncated, so verification cannot flood output.
   Version-2 certificates still verify: their bodies are compared
   semantically against a v3 recomputation (exact shares as rationals,
   sharedBy names mapped to indices, name rules as of issuance).
   Certificate size is capped at 32 MB by name (`TOO_COMPLEX`).
   The CLI parses bill/certificate files with a strict JSON parser
   that also rejects duplicate object keys and `-0` (a UTF-8 BOM is
   stripped), caps file size at 32 MB, accepts `--flag=value`, and
   rejects duplicate flags, bill flags combined with `--input`,
   flag-like flag values, extra `demo` arguments, a `--cert` path
   that would overwrite `--input`, and `--cert` overwriting any
   existing file without an explicit `--force` — nothing is silently
   ignored.
8. **Caps and aggregate complexity budgets against hostile scale:**
   ≤ 10,000 people/items, ≤ 2,000,000 sharedBy entries in total,
   ≤ 200-digit numbers, ≤ 10⁶⁰ minor units for every amount, stage
   total, per-person total and grand total. Per-dimension caps alone
   let individually-legal inputs combine into minutes of exact
   arithmetic, so combined work is budgeted too — per path, calibrated
   on measured cost: weights are scaled to integers over their common
   denominator and exact shares are kept as numerators over that one
   denominator, never reduced person-by-person (200 weights
   `1/(10^60+i)`: split ~0.3 s, verify ~0.4 s, certificate ~2.4 MB on
   the shared VM above; `1/(10^100+i)` rejects `TOO_COMPLEX` in
   ~10 ms), itemized shares accumulate as integers over one common
   denominator grouped by sharer set, and combinations beyond a
   budget are rejected with a named `TOO_COMPLEX` error instead of
   hanging. Timing assertions in the test suite are anti-hang bounds
   (10 s) only, so a loaded machine cannot turn the suite red.

## Edge cases → where they are proven

| Case | Test |
|---|---|
| 1 cent among 3 people | `allocate golden: 1 across [1, 1, 1]`, `split golden: one cent…` |
| 3× / 100× 1-cent items (aggregate bias) | `regression BUG-1: …` (1/1/1 and 34/33/33 cents) |
| Mixed-sign bases, near-zero net, 50% tax | `regression BUG-2: Ana 100.00 / Ben -99.99…` |
| 200 weights, ~10⁵⁰ coprime denominators | `regression BUG-3: 200 weights…` |
| 200 weights 1/(10²⁰/10³⁰/10⁶⁰+i), split + verify | `regression BUG-V2-1: …` |
| Beyond-budget denominators | `regression BUG-V2-1: … reject TOO_COMPLEX fast` |
| 2,000 items × 199 long-named sharers, cert size | `regression BUG-V2-3: …` |
| Version-2 certificate still verifies; tampered v2 rejected | `regression: version-2 certificate…` |
| Invisible names (U+034F, U+FE0F, tags, PUA, NBSP…) | `regression S2: …` |
| `--flag=value`, `--cert` overwrite refusal, BOM JSON | `cli: --flag=value…`, `cli: --cert refuses…`, `cli: BOM…` |
| 10,000 people × 100 items; cert size | `regression BUG-3: 10000 people x 100…` |
| NaN/Infinity/extra-prop/symbol cert bypass | `regression BUG-5: …` |
| Sparse people/items/sharedBy/weights | `regression BUG-7: …` |
| Zero-width duplicate name, `uſd` currency | `regression BUG-8: …` |
| CLI flag conflicts/duplicates, duplicate JSON keys | `regression BUG-9: …`, `regression BUG-5: duplicate JSON key…` |
| Refund undoes split exactly | `allocate golden: -100…`, property fuzz sign-symmetry assertion |
| JPY (0 dp) / KWD (3 dp) | `split golden: JPY…`, `split golden: KWD…`, money roundtrip per currency |
| `1.234` USD, `100.5` JPY, `0.005` USD | `parseMoney hostile rejects…` (EXCESS_PRECISION) |
| `1e100`, `NaN`, `Infinity`, `-0`, separators, Unicode digits | `parseMoney hostile rejects…` |
| Amount given as JSON number | `parseMoney rejects non-string amount…`, CLI hostile table |
| Zero weight / all-zero weights | allocate golden + hostile; bill fuzz zero-weight assertion |
| Discount > 100%, negative percents, tip cap | `split hostile: discount over 100%…` etc. |
| Duplicate names (trim/NFC), emoji names, control chars | `split hostile: duplicate…`, `split golden: emoji…` |
| Item shared only by zero-weight person | `split hostile: item shared only by zero-weight person` |
| Net refund with percents | `split hostile: net refund with tax percent` |
| Half-cent stage rounding | `split golden: stage rounding is half away from zero` |
| Certificate changed by one digit (32 fields) | `certificate tamper rejected: …` |
| Hostile/malformed certificates | `certificate hostile: … fails closed` |
| 10,000 people; 10³⁰ minor units | `allocate scale…`, `split scale…`, `allocate huge…` |
| Allocation correctness vs a second implementation | `oracle agreement fuzz seed 1..20` (naive oracle in test file) |
| Invariants over random bills | `property fuzz…`, `bill fuzz…`, `itemized fuzz…` (seeded, reproducible) |

## What is NOT handled (honest list)

- **Currency conversion / exchange rates.** One bill, one currency.
- **The certificate is not a signature.** Verification proves the split
  is internally exact and untampered since issuance. Someone who rewrites
  the input *and* every derived field *and* the checksum has issued a
  new certificate for a different bill; proving *who* issued it would
  need a signing key, which is out of scope.
- **Net-refund bills with discount/tax/tip percents** are rejected with a
  named error rather than given invented semantics; split the refund
  without percents. (Refund *items* inside a normal bill work.)
- **Per-item tax rates** (e.g. alcohol taxed differently) — one tax
  percent per bill.
- **Quantities** — fold them into the item amount or repeat the item.
- Currencies with no ISO minor unit (XAU, XDR, XTS, XXX) and unknown
  codes are rejected, not approximated.
- **Homoglyph names** (`Ana` with a Cyrillic а) are not detected;
  invisible-format impersonation is refused, lookalike letters are not.
- CLI `--people` is comma-separated, so names containing commas need the
  JSON input form; CLI flag values starting with `--` likewise.
- **Exotic exact-arithmetic combinations beyond the complexity budget**
  (e.g. 10,000 weights with distinct large denominators whose common
  denominator would run to tens of thousands of digits) are rejected
  with `TOO_COMPLEX` rather than computed slowly; shared or small
  denominators are always fine.
- Certificate version 1 (pre-renovation) is not accepted by
  `verifyCertificate`; re-issue by re-splitting the embedded input.
  Version 2 certificates verify (see design decision 7).

## AI disclosure

This project was built with AI assistance (an AI coding agent working
under human direction): the agent researched the lane, proposed the
concept, wrote the code and tests, and drafted this README. The human
owner set the direction and constraints and reviews the result; every
design decision above is documented so it can be explained and defended
without the agent. Test counts and outputs quoted here are from actually
running the suite, not estimates.

## Layout

```
src/exact.js   core: rationals, parser, allocation, stages, certificate, verify
src/cli.js     split / verify / demo commands (exit 0 ok, 1 invalid, 2 input error)
demo/          live demo page (index.html) running the same core in the
               browser; exact-browser.js is generated from src/exact.js by
               demo/build-demo.mjs (only node:crypto is shimmed)
test/          money · allocate (oracle + property fuzz) · split · certificate · cli · regression (hostile-review bugs)
```

No dependencies, no build step, no network. `node --test` from a clean
checkout is the whole setup.

## Live demo

**https://exactsplit.pages.dev/** — no account needed. Or serve the folder statically (e.g. `npx serve demo` or
`python3 -m http.server -d demo`), then open the page in any browser —
ES modules do not load from `file://` in Chrome:
edit the bill, split it, then change one digit of the certificate —
or press the tamper button — and verify. The page runs the identical
core (`src/exact.js`) via a generated browser bundle; certificates
issued in the browser verify in the CLI and vice versa (identical
checksums, tested).

Notes on names and legacy certificates: emoji ZWJ sequences and
keycaps are rejected as names (their joiners/variation selectors are
invisible-format characters — a deliberate trade-off against receipt
impersonation). Version-2 certificates verify semantically: exact
shares compare as rationals, so an unreduced share (`2x/2y`) or an
index-form `sharedBy` with a recomputed checksum also verifies. That
is semantic equivalence, not forgery — every derived value must still
be exact — but it means v2 verification accepts forms v2 never issued.
