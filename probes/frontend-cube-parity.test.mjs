import assert from "node:assert/strict"
import test from "node:test"

import * as cubeMoney from "../cubes/invoicing/money/index.ts"
import { negateDecimal } from "../cubes/invoicing/corrections/index.ts"
import { characterCount, normalizeSpace } from "../cubes/invoicing/efactura/decimals.ts"
import { ROMANIAN_COUNTIES, addressCountyName } from "../cubes/invoicing/index.ts"
import { ciusTextLength, validateVatTreatment } from "../cubes/invoicing/domain/validation.ts"
import { LEGAL_FORMS as CUBE_LEGAL_FORMS, normalizeIssuerContact, normalizeIssuerDetails, validateIssuerForIssuance } from "../cubes/invoicing/issuer/index.ts"
import { LEGAL_FORMS } from "../frontend/src/lib/issuer-legal-forms.ts"
import { romanianVatRates } from "../cubes/invoicing/issuer/domain/vat-catalogue.ts"
import { canonicalVatTreatment } from "../frontend/src/lib/draft-decoders.ts"
import * as pdfFormat from "../kernel/documents/pdf-format.ts"
import { issuerIssuanceWarning } from "../frontend/src/lib/invoice-authoring-workflow.ts"
import { contactValue } from "../frontend/src/lib/issuer-contact.ts"
import { socialCapitalValue } from "../frontend/src/lib/issuer-legal.ts"
import * as frontendMoney from "../frontend/src/lib/money.ts"
import { addressCountyName as frontendAddressCountyName } from "../frontend/src/lib/romanian-counties.ts"
import { vatTreatmentLabel } from "../frontend/src/lib/vat-snapshots.ts"
import { normalizeItemCode, validateBarcode } from "../cubes/invoicing/items/index.ts"
import { barcodeIssue, itemCodeIssue } from "../frontend/src/lib/item-identifiers.ts"
import { issueTemplates } from "../cubes/invoicing/issues/index.ts"
import { issueMessages } from "../frontend/src/lib/issue-messages.ts"

// The frontend mirrors these rules instead of importing the cube. Nothing else
// notices when one side changes alone (T-1651), so this probe holds them equal.

void test("the browser leaves the county out of an address exactly when the PDF does", () => {
  const cities = [...ROMANIAN_COUNTIES.map((county) => county.name), "Bucuresti", "BISTRITA NASAUD", "Satu  Mare", "Cluj-Napoca", "RO-XX", ""]
  for (const code of ROMANIAN_COUNTIES.map((county) => county.code)) {
    for (const city of cities) {
      assert.equal(frontendAddressCountyName(city, code, ROMANIAN_COUNTIES), addressCountyName(city, code), `${city} @ ${code}`)
    }
  }
  // The one difference, kept on purpose: an unknown code (never valid in a party)
  // is left off the PDF, while the document view shows it as stored (T-1400).
  for (const city of cities) {
    assert.equal(addressCountyName(city, "RO-XX"), undefined, city)
    assert.equal(frontendAddressCountyName(city, "RO-XX", ROMANIAN_COUNTIES), city === "RO-XX" ? undefined : "RO-XX", city)
  }
})

void test("the cube counts a text the way the e-Factura export counts it", () => {
  const samples = ["", "a", " a ", "\ta\r\n b\t", "a ", " a ", "﻿a", "😀😀", "  ș  ț  ", "a   b"]
  for (const sample of samples) {
    assert.equal(ciusTextLength(sample), characterCount(normalizeSpace(sample)), JSON.stringify(sample))
  }
})

void test("the browser knows exactly the legal forms the cube accepts", () => {
  assert.deepEqual([...LEGAL_FORMS], [...CUBE_LEGAL_FORMS])
})

void test("the editor warns about the issuer exactly when issuance would refuse it", () => {
  const complete = { legalForm: "srl", tradeRegistryNumber: "J40/123/2020", socialCapital: "200.00", iban: "", bankName: "" }
  const cases = [
    complete,
    { ...complete, socialCapital: "" },
    { ...complete, legalForm: "pfa", socialCapital: "" },
    { ...complete, tradeRegistryNumber: "" },
    ...LEGAL_FORMS.flatMap((legalForm) => [
      { ...complete, legalForm }, { ...complete, legalForm, socialCapital: "" }, { ...complete, legalForm, tradeRegistryNumber: "" },
    ]),
  ]
  for (const issuer of cases) {
    let refused = false
    try { validateIssuerForIssuance(issuer) } catch { refused = true }
    assert.equal(issuerIssuanceWarning(issuer) !== undefined, refused, JSON.stringify(issuer))
  }
})

const decimals = ["0", "-0", "-0.00", "0.00", "-0.05", "12.30", "01.00", "-02.0000", "2.5000", "0.001", "12.3", "-12.34", "007.50", "2.5", "-0.0001", "1.2345", "-1.23456",
  "90071992547409.93", "-90071992547409.93", "9223372036854775807.0000", "", " 1", "1 ", "+1", "--1", "1e2", ".5", "5.",
  "1,5", "abc", "NaN", "1.2.3"]
const units = [0n, 1n, -1n, 5n, -5n, 1234n, -1234n, 9007199254740993n, -9007199254740993n, 10n ** 25n]

void test("the browser's money arithmetic is the cube's: parse, sign, format, half up and compare", () => {
  const labels = ["formatAmount", "formatRate", "money"]
  assert.deepEqual(Object.keys(frontendMoney).filter((name) => !labels.includes(name)).sort(), Object.keys(cubeMoney).filter((name) => name !== "cube").sort())
  for (const scale of [0, 2, 4]) {
    for (const value of decimals) {
      assert.deepEqual(frontendMoney.parseDecimal(value, scale), cubeMoney.parseDecimal(value, scale), `${value} @ ${String(scale)}`)
      assert.deepEqual(frontendMoney.parseUnsignedDecimal(value, scale), cubeMoney.parseUnsignedDecimal(value, scale), value)
      assert.equal(frontendMoney.isCanonicalDecimal(value, scale), cubeMoney.isCanonicalDecimal(value, scale), value)
    }
    for (const value of units) {
      assert.equal(frontendMoney.formatDecimal(value, scale), cubeMoney.formatDecimal(value, scale), String(value))
      assert.equal(frontendMoney.formatDecimal(-value, scale), cubeMoney.formatDecimal(-value, scale), String(-value))
    }
  }
  for (const numerator of [...units, 4999n, 5000n, 5001n, -4999n, -5000n, -5001n]) {
    for (const denominator of [2n, 3n, 10_000n]) {
      assert.equal(frontendMoney.divideHalfUp(numerator, denominator), cubeMoney.divideHalfUp(numerator, denominator))
    }
  }
  assert.throws(() => frontendMoney.divideHalfUp(1n, 0n), RangeError)
  for (const left of decimals) {
    for (const right of ["0", "-0.00", "12.30", "-90071992547409.93", "abc"]) {
      assert.equal(frontendMoney.compareDecimal(left, right), cubeMoney.compareDecimal(left, right), `${left} ? ${right}`)
    }
  }
})

void test("the browser labels an amount and a VAT rate exactly as the PDF prints them", () => {
  const amounts = ["0", "0.00", "-0", "-0.00", "-0.0000", "7", "999", "999.99", "-999.99", "1000", "1000.00", "-1000.00",
    "6600.00", "-1250000.00", "4800.0000", "12345678.9", "90071992547409.93", "9007199254740993.0000", "-24851819463866056.53",
    "007.50", "", " 1", "abc", "1,5", "1.2.3"]
  for (const value of amounts) assert.equal(frontendMoney.formatAmount(value), pdfFormat.formatAmount(value), JSON.stringify(value))
  assert.deepEqual(["6600.00", "-1250000.00", "0.00", "-0.00", "4800.0000", "1000", "999.99", "9007199254740993.0000"].map(pdfFormat.formatAmount),
    ["6,600.00", "-1,250,000.00", "0.00", "0.00", "4,800.0000", "1,000", "999.99", "9,007,199,254,740,993.0000"])
  for (const rate of ["21.00", "21", "20.50", "9.5", "0.00", "0", "100.00", "10.0", "11"]) {
    assert.equal(frontendMoney.formatRate(rate), pdfFormat.formatRate(rate), rate)
  }
  assert.deepEqual(["21.00", "20.50", "0.00", "100.00", "10.0"].map(pdfFormat.formatRate), ["21", "20.5", "0", "100", "10"])
  assert.equal(frontendMoney.money("6600.00", "RON"), `${pdfFormat.formatAmount("6600.00")} RON`)
})

void test("a storno amount negates to the opposite sign at the same scale, read alike on both sides", () => {
  for (const value of ["151.25", "-151.25", "0.00", "-0.00", "1.2500", "-2.5000", "-0.0000", "90071992547409.93"]) {
    const negated = negateDecimal(value)
    assert.equal(negated.split(".")[1]?.length, value.split(".")[1]?.length, value)
    assert.equal(negateDecimal(negated), value.replace(/^-(?=[0.]+$)/u, ""), value)
    for (const money of [cubeMoney, frontendMoney]) {
      // Opposite signs add up to zero, and zero stays zero.
      assert.equal(money.compareDecimal(negated, "0") + money.compareDecimal(value, "0"), 0, value)
    }
  }
})

void test("the browser admits a VAT rate exactly when the cube does", () => {
  const article310 = "Regim special de scutire conform art. 310 din Codul fiscal"
  const accepts = (run) => { try { run(); return true } catch { return false } }
  for (const rate of ["0", "0.0", "0.00", "0.01", "1", "9.5", "21", "21.00", "99.99", "100", "100.00", "100.01", "101",
    "021", "21.000", " 21", "+21", "-21", "-0", "1e1", ".5", "21.", "", "abc"]) {
    for (const [code, category, reason] of [["RO_STANDARD", "S", null], ["RO_NON_VAT", "O", article310]]) {
      assert.equal(accepts(() => { canonicalVatTreatment(code, rate, category, reason) }),
        accepts(() => { validateVatTreatment(code, rate, category, reason) }), `${code} ${JSON.stringify(rate)}`)
    }
  }
})

void test("an article 310 treatment is labelled as the catalogue names it", () => {
  const exemption = romanianVatRates.find(({ code }) => code === "RO_NON_VAT")
  assert.equal(vatTreatmentLabel({ vatCategoryCode: "O", rate: exemption.rate }), exemption.label)
})

void test("the browser normalizes a social capital to what the cube stores", () => {
  const issuer = { legalForm: "srl", tradeRegistryNumber: "", iban: "", bankName: "" }
  for (const raw of ["", " 5 ", "0", "00", "0.5", "007.10", "9".repeat(16), `0${"9".repeat(15)}.99`, "9".repeat(17), "1.001",
    "-1", "+1", "1e3", ".5", "1.", "1,00"]) {
    let cube
    try { cube = { kind: "ready", value: normalizeIssuerDetails({ ...issuer, socialCapital: raw }).socialCapital } } catch { cube = { kind: "issue" } }
    const browser = socialCapitalValue(raw)
    assert.deepEqual(browser.kind === "ready" ? browser : { kind: "issue" }, cube, JSON.stringify(raw))
  }
})

const accepts = (check) => { try { check(); return true } catch { return false } }

void test("the browser refuses an article code or an EAN exactly when the cube would", () => {
  // A blank code is left out: on a line it means "no code", and the product form requires one before asking.
  const char = (point) => String.fromCodePoint(point)
  const codes = ["A", " A ", "SRB-M6", "SRB/M6 #1 (v2.0)", "~!@{}", "a b", "x".repeat(50), "x".repeat(51), "A\tB", `A${char(0x7f)}`,
    `A${char(0x85)}B`, `A${char(0xa0)}B`, `A${char(0x2028)}B`, "ȘURUB", "café", `Cafe${char(0x301)}`, "😀"]
  for (const code of codes) {
    assert.equal(itemCodeIssue(code) === null, accepts(() => normalizeItemCode(code, "code")), JSON.stringify(code))
  }
  for (const barcode of ["96385074", "036000291452", "4006381333931", "00012345600012", "4006381333932", "1234567", "400638133393a", "123456789012345"]) {
    assert.equal(barcodeIssue(barcode) === null, accepts(() => { validateBarcode(barcode) }), barcode)
  }
})

void test("every issue code of the cube has a Romanian message, and the table holds no other code", () => {
  assert.deepEqual(Object.keys(issueMessages).sort(), Object.keys(issueTemplates).sort())
  // A Romanian sentence may drop a parameter (or the field), never ask for one the code does not carry.
  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/gu)].map((match) => match[1])
  for (const [code, template] of Object.entries(issueTemplates)) {
    const carried = ["field", ...placeholders(template)]
    for (const name of placeholders(issueMessages[code])) assert.ok(carried.includes(name), `${code} {${name}}`)
  }
})

void test("the browser admits an issuer contact exactly when the cube does, with the same code", () => {
  const samples = {
    phone: ["", "  ", "+40 722 000 000", " +40 (232) 123.456 ", "123456", "1234567890123456", "0232-abc-123", "0232;0744", "07\u200b44123456", `0${"1".repeat(100)}`],
    email: ["", "contact@firma.ro", " a@b.ro ", "exemplu.ro", "a@b", "a@@b.ro", "a b@exemplu.ro", "a@exemplu.ro,b@exemplu.ro", "<a@exemplu.ro>", "a@exemplu..ro", `${"a".repeat(96)}@b.ro`],
    web: ["", "https://firma.ro", "HTTP://exemplu.ro:8080", "https://exemplu.ro:8443/ro/contact?a=1#x", "exemplu.ro", "javascript:alert(1)", "ftp://exemplu.ro",
      "https://", "https://exemplu.ro@evil.ro", "https://exemplu.ro/@evil.ro", "https://exemplu.ro/?u=a@b", "https://exemplu.ro\\@evil.ro", 'https://a"<b>', 'https://a/"<b>', "https://a:b:c",
      "https://exemplu.ro:123456", "https://exemplu.ro/a\u2028b", `https://${"a".repeat(100)}.ro`, "https://ex ample.ro", "https://țară.ro/ș"],
  }
  for (const [field, values] of Object.entries(samples)) {
    for (const value of values) {
      let cube = "ready"
      try { normalizeIssuerContact({ [field]: value }) } catch (error) { cube = error.details[0].code }
      const browser = contactValue(field, value)
      assert.equal(browser.kind === "ready" ? "ready" : `issuer_${field}_invalid`, cube, `${field} ${JSON.stringify(value)}`)
      if (browser.kind === "ready") assert.equal(browser.value, normalizeIssuerContact({ [field]: value })[field], `${field} ${JSON.stringify(value)}`)
    }
  }
})
