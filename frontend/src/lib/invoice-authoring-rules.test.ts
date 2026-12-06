import assert from "node:assert/strict"
import test from "node:test"

import { authoringAccess, authoringReadiness } from "./invoice-authoring-readiness.ts"
import {
  authoringDocumentPayload, authoringPayloadMatchesDraft, createDraftPayload, updateDraftPayload,
} from "./invoice-authoring-payload.ts"
import { draftDeletionState, invoiceDueDateIssue } from "./invoice-authoring-workflow.ts"
import { DERIVED_DRAFT_DELETE_REFUSED } from "./draft-save-types.ts"
import { authoringSeriesOptions } from "./document-authoring-options.ts"
import { documentNotesIssue } from "./invoice-notes-validation.ts"
import { positiveInvoiceRequiresDueDate } from "./invoice-positive-total.ts"
import { formFromDraft } from "./document-authoring-transitions.ts"
import { periodOn, presetVatCode } from "./vat-defaults.ts"
import { hasStaleDraftTax, issuerForIssueDate, staleDraftLineIds } from "./vat-snapshots.ts"
import { vatPeriod } from "./vat-periods.test-support.ts"
import type { DraftInvoice, Issuer, VatCatalogue, VatConfiguration, VatPeriod, VatRate } from "./draft-models.ts"
import type { InvoiceAuthoringForm } from "./invoice-authoring-model.ts"

const unit = { code: "C62", name: "unitate" }

const catalogue = (): VatCatalogue => ({
  rates: [
    { code: "RO_STANDARD", rate: "21.00", vatCategoryCode: "S", vatExemptionReason: null, kind: "standard", label: "TVA 21%", effectiveFrom: "2026-01-01" },
    { code: "RO_REDUCED", rate: "9.00", vatCategoryCode: "S", vatExemptionReason: null, kind: "reduced", label: "TVA 9%", effectiveFrom: "2026-01-01" },
    { code: "RO_NON_VAT", rate: "0.00", vatCategoryCode: "O", vatExemptionReason: "Regim special de scutire conform art. 310 din Codul fiscal", kind: "non_vat", label: "Scutit", effectiveFrom: "2026-01-01" },
  ],
})

const configuration = (code: string, rate: string, vatCategoryCode: "S" | "O", from: string, to?: string): VatConfiguration => ({
  code, rate, vatCategoryCode,
  vatExemptionReason: vatCategoryCode === "O" ? "Regim special de scutire conform art. 310 din Codul fiscal" : null,
  effectiveFrom: from, ...(to === undefined ? {} : { effectiveTo: to }),
})

const issuer = (configurations: ReadonlyArray<VatConfiguration>, periods: ReadonlyArray<VatPeriod>): Issuer => ({
  organizationId: "org", name: "Beta", fiscalIdentifier: "321",
  address: { countryCode: "RO", city: "B", street: "s", county: "RO-B", sector: 1 },
  legalForm: "srl", tradeRegistryNumber: "J40/1/2020", iban: "RO00XXXX0000000000", bankName: "Banca",
  socialCapital: "100.00", phone: "", email: "", web: "", defaultCurrency: "RON", defaultPaymentTermDays: 14,
  vatConfigurations: configurations, currentVat: null, vatPeriods: periods, branding: null,
})

const [standardRate, reducedRate, nonVatRate] = catalogue().rates as [VatRate, VatRate, VatRate]

// Registered up to 30 June 2026, under Article 310 from 1 July.
const switching = (): Issuer => issuer([
  configuration("RO_STANDARD", "21.00", "S", "2026-01-01", "2026-06-30"),
  configuration("RO_REDUCED", "9.00", "S", "2026-01-01", "2026-06-30"),
  configuration("RO_NON_VAT", "0.00", "O", "2026-07-01"),
], [
  vatPeriod("2026-01-01", "2026-06-30", true, [standardRate, reducedRate]),
  vatPeriod("2026-07-01", undefined, false, [nonVatRate]),
])

const draftLine = (vatRateCode: string, vatRate: string, id: string): DraftInvoice["lines"][number] => ({
  id, description: "Consultanță", quantity: "1", unitPrice: "100.00", unitOfMeasure: unit,
  vatRateCode, vatRate, vatCategoryCode: vatRate === "0.00" ? "O" : "S",
  vatExemptionReason: vatRate === "0.00" ? "Regim special de scutire conform art. 310 din Codul fiscal" : null,
  totalExcludingVat: "100.00", vatAmount: "0.00", totalIncludingVat: "100.00",
})

const draftOf = (patch: Partial<DraftInvoice> = {}): DraftInvoice => ({
  id: "draft-1", organizationId: "org",
  customer: { partyType: "company", name: "Alfa", fiscalIdentifier: "123", vatRegistered: false,
    address: { countryCode: "RO", city: "B", street: "s", county: "RO-B", sector: 1 } },
  sourceProformaId: null, series: "FCT", issueDate: "2026-01-01", dueDate: null, currency: "RON",
  notes: null, status: "draft", lines: [draftLine("RO_STANDARD", "21.00", "line-1")],
  vatBreakdown: [], totalExcludingVat: "100.00", vatTotal: "0.00", totalIncludingVat: "100.00",
  ...patch,
})

const payloadLine = { description: "Consultanță", quantity: "1", unitPrice: "100.00", unitOfMeasure: unit, vatRateCode: "RO_STANDARD" }

const payloadOf = (patch: {
  readonly issueDate?: string
  readonly dueDate?: string | null
  readonly supplyDate?: string
  readonly notes?: string | null
  readonly lines?: ReadonlyArray<DraftInvoice["lines"][number] extends never ? never : Parameters<typeof authoringPayloadMatchesDraft>[0]["lines"][number]>
} = {}): Parameters<typeof authoringPayloadMatchesDraft>[0] => ({
  customer: { partyType: "company", name: "Alfa", fiscalIdentifier: "123", vatRegistered: false,
    address: { countryCode: "RO", city: "B", street: "s", county: "RO-B", sector: 1 } },
  series: "FCT", issueDate: "2026-01-01", currency: "RON", dueDate: null, notes: null,
  lines: [payloadLine],
  ...patch,
})

void test("a due date is required only when the fiscal total rounds positive", () => {
  // 0.006 × 1.00 rotunjit half-up la cenți = 0.01: pozitiv; 0.004 × 1.00 = 0.00: zero.
  assert.equal(positiveInvoiceRequiresDueDate(null, undefined, [{ quantity: "0.006", unitPrice: "1.00" }]), true)
  assert.equal(positiveInvoiceRequiresDueDate(null, undefined, [{ quantity: "0.004", unitPrice: "1.00" }]), false)
  assert.equal(positiveInvoiceRequiresDueDate(null, "100.00", []), true)
  assert.equal(positiveInvoiceRequiresDueDate(null, "0.00", []), false)
  assert.equal(positiveInvoiceRequiresDueDate("", "100.00", []), true)
  assert.equal(positiveInvoiceRequiresDueDate("2026-02-01", "100.00", []), false)
})

void test("the server total decides by its sign at any precision; an unreadable one defers to the lines", () => {
  for (const [total, required] of [["0.001", true], [" 0.01 ", true], ["-0.01", false], ["-0.00", false], ["0", false],
    ["000.000", false], ["90071992547409.93", true], ["-90071992547409.93", false]] as const) {
    assert.equal(positiveInvoiceRequiresDueDate(null, total, [{ quantity: "1", unitPrice: "1.00" }]), required, total)
  }
  for (const total of ["abc", "1e2", "+1", ".5", "1.", ""]) {
    assert.equal(positiveInvoiceRequiresDueDate(null, total, [{ quantity: "1", unitPrice: "1.00" }]), true, total)
    assert.equal(positiveInvoiceRequiresDueDate(null, total, [{ quantity: "1", unitPrice: "0.00" }]), false, total)
  }
  // Each edited line rounds on its own, half up at the half cent; a line that does not parse adds nothing.
  for (const [quantity, unitPrice, required] of [["0.4999", "0.01", false], ["0.5", "0.01", true], [" 0.5 ", " 0.01 ", true],
    ["0.00001", "1000.00", false], ["1", "0.001", false], ["-1", "1.00", false], ["1", "-1.00", false], ["1.0000", "007", true]] as const) {
    assert.equal(positiveInvoiceRequiresDueDate(null, undefined, [{ quantity, unitPrice }]), required, `${quantity} × ${unitPrice}`)
  }
})

void test("the issuance comparison catches a concurrent change on any sealed field", () => {
  const draft = draftOf()
  assert.equal(authoringPayloadMatchesDraft(payloadOf(), draft), true)
  assert.equal(authoringPayloadMatchesDraft(payloadOf({ issueDate: "2026-03-03" }), draft), false)
  assert.equal(authoringPayloadMatchesDraft(payloadOf({ dueDate: "2026-02-01" }), draft), false)
  assert.equal(authoringPayloadMatchesDraft(payloadOf({ notes: "nou" }), draft), false)
  assert.equal(authoringPayloadMatchesDraft(
    payloadOf({ lines: [{ ...payloadLine, unitPrice: "999.00" }] }), draft), false)
  const savedCustomerPayload: Parameters<typeof authoringPayloadMatchesDraft>[0] = {
    customerId: "client-1", series: "FCT", issueDate: "2026-01-01", currency: "RON",
    dueDate: null, notes: null, lines: [payloadLine],
  }
  assert.equal(authoringPayloadMatchesDraft(savedCustomerPayload, draftOf({ customerId: "client-1" })), true)
})

void test("a form rebuilt from a draft matches that draft's header", async () => {
  const { headerMatchesDraft } = await import("./invoice-authoring-readiness.ts")
  const draft = draftOf({ notes: "notă", dueDate: "2026-02-01" })
  const form: InvoiceAuthoringForm = formFromDraft(draft)
  assert.equal(headerMatchesDraft({ ...form, notes: "notă" }, draft), true)
  assert.equal(headerMatchesDraft({ ...form, notes: "alta" }, draft), false)
})

void test("an empty supply date is sent as null, a typed one as itself", () => {
  const form = formFromDraft(draftOf())
  assert.equal(form.supplyDate, "")
  assert.equal(createDraftPayload(form).supplyDate, null)
  assert.equal(updateDraftPayload(form).supplyDate, null)
  assert.equal("supplyDate" in authoringDocumentPayload(form, []), false)
  const dated = { ...form, supplyDate: "2025-12-20" }
  assert.equal(createDraftPayload(dated).supplyDate, "2025-12-20")
  assert.equal(updateDraftPayload(dated).supplyDate, "2025-12-20")
  assert.equal(authoringDocumentPayload(dated, []).supplyDate, "2025-12-20")
})

void test("a saved supply date reloads into the form and takes part in the draft comparisons", async () => {
  const { headerMatchesDraft } = await import("./invoice-authoring-readiness.ts")
  const draft = draftOf({ supplyDate: "2025-12-20" })
  const form = formFromDraft(draft)
  assert.equal(form.supplyDate, "2025-12-20")
  assert.equal(headerMatchesDraft(form, draft), true)
  assert.equal(headerMatchesDraft({ ...form, supplyDate: "" }, draft), false)
  assert.equal(authoringPayloadMatchesDraft(payloadOf({ supplyDate: "2025-12-20" }), draft), true)
  assert.equal(authoringPayloadMatchesDraft(payloadOf(), draft), false)
  assert.equal(authoringPayloadMatchesDraft(payloadOf({ supplyDate: "2025-12-20" }), draftOf()), false)
})

void test("a new document with a supply date is issued directly, the date in the payload", () => {
  const form = { ...formFromDraft(draftOf()), supplyDate: "2025-12-20" }
  const lines = [{ key: "line-1", ...payloadLine }]
  assert.equal(authoringReadiness(form, lines, undefined, false).canIssue, true)
  assert.equal(authoringDocumentPayload(form, lines).supplyDate, "2025-12-20")
})

void test("a locked draft points at the registry it belongs to, not always at the invoices one", () => {
  assert.equal(authoringAccess("draft").editable, true)
  const issued = authoringAccess("issued")
  assert.equal(issued.editable, false)
  assert.equal(issued.registryHref, "/invoices")
  const proforma = authoringAccess("proforma_issued")
  assert.equal(proforma.editable, false)
  // The document is a proforma: sending the user to the invoice register would
  // be sending them to a list it is not in.
  assert.equal(proforma.registryHref, "/proformas")
  assert.match(proforma.registryLabel, /proforme/)
  assert.ok(!proforma.notice.includes("aplicația existentă"))
})

void test("a derived draft cannot be deleted, but stays editable and issuable", () => {
  assert.equal(draftDeletionState(undefined).kind, "hidden")
  assert.equal(draftDeletionState(draftOf()).kind, "available")
  const derived = draftDeletionState(draftOf({ sourceProformaId: "prof 1" }))
  assert.equal(derived.kind, "derived")
  assert.ok(derived.notice.message.includes("Nu poate fi șters"))
  // The notice names the proforma that owns it, and the id is encoded once.
  assert.equal(derived.notice.proformaHref, "/proformas/prof%201")
  assert.ok(!derived.notice.message.includes("aplicația existentă"))
})

void test("the refusal to delete a derived draft names the source proforma", () => {
  assert.ok(DERIVED_DRAFT_DELETE_REFUSED.includes("proforma sursă"))
  assert.ok(!DERIVED_DRAFT_DELETE_REFUSED.includes("aplicația existentă"))
})

void test("a screen offers the series of the document it authors, never the other family's", () => {
  const series = [
    { documentType: "invoice", series: "FCT", archived: false },
    { documentType: "proforma", series: "PRO", archived: false },
    { documentType: "invoice", series: "FCT2", archived: false },
  ] as const
  assert.deepEqual(authoringSeriesOptions(series, "invoice"), ["FCT", "FCT2"])
  assert.deepEqual(authoringSeriesOptions(series, "proforma"), ["PRO"])
  assert.deepEqual(authoringSeriesOptions([], "proforma"), [])
})

void test("notes validation mirrors the server rules", () => {
  assert.equal(documentNotesIssue("text simplu", 300), null)
  assert.ok(documentNotesIssue("tab\taici", 300) !== null)
  assert.ok(documentNotesIssue("a".repeat(301), 300) !== null)
  assert.equal(documentNotesIssue("a".repeat(300), 300), null)
})

void test("the effective VAT rates follow the issuer's registrations on the document date", () => {
  const registered = issuer([configuration("RO_STANDARD", "21.00", "S", "2026-01-01")],
    [vatPeriod("2026-01-01", undefined, true, [standardRate])])
  const nonVat = issuer([configuration("RO_NON_VAT", "0.00", "O", "2026-01-01")],
    [vatPeriod("2026-01-01", undefined, false, [nonVatRate])])
  assert.equal(issuerForIssueDate(registered, "2026-05-05").vatRegistered, true)
  assert.equal(issuerForIssueDate(nonVat, "2026-05-05").vatRegistered, false)
  assert.equal(issuerForIssueDate(switching(), "2026-05-05").vatRegistered, true)
  assert.equal(issuerForIssueDate(switching(), "2026-08-08").vatRegistered, false)
  // Without a preference a line gets the period's default.
  assert.equal(presetVatCode(undefined, periodOn(switching().vatPeriods, "2026-05-05")), "RO_STANDARD")
  assert.equal(presetVatCode(undefined, periodOn(switching().vatPeriods, "2026-08-08")), "RO_NON_VAT")
  // A product's preferred rate wins only while the issuer can charge it.
  assert.equal(presetVatCode("RO_REDUCED", periodOn(switching().vatPeriods, "2026-05-05")), "RO_REDUCED")
  assert.equal(presetVatCode("RO_REDUCED", periodOn(switching().vatPeriods, "2026-08-08")), "RO_NON_VAT")
})

void test("lines saved under a rate the issuer can no longer charge are stale until re-saved", () => {
  const draft = draftOf({
    issueDate: "2026-08-08",
    lines: [draftLine("RO_STANDARD", "21.00", "line-1"), draftLine("RO_NON_VAT", "0.00", "line-2")],
  })
  assert.equal(hasStaleDraftTax(draft.issueDate, draft.lines, switching()), true)
  assert.deepEqual(staleDraftLineIds(draft.issueDate, draft.lines, switching()), ["line-1"])
  const sameDate = draftOf({ issueDate: "2026-05-05", lines: [draftLine("RO_STANDARD", "21.00", "line-1")] })
  assert.equal(hasStaleDraftTax(sameDate.issueDate, sameDate.lines, switching()), false)
})

void test("a period the server reports with no regime offers no rate, so every line is stale", () => {
  const inconsistent = issuer([
    configuration("RO_STANDARD", "21.00", "S", "2026-01-01"),
    configuration("RO_NON_VAT", "0.00", "O", "2026-01-01"),
  ], [vatPeriod("2026-01-01", undefined, null)])
  const lines = [draftLine("RO_STANDARD", "21.00", "line-1"), draftLine("RO_NON_VAT", "0.00", "line-2")]
  assert.deepEqual(periodOn(inconsistent.vatPeriods, "2026-05-05")?.rates, [])
  assert.equal(presetVatCode("RO_STANDARD", periodOn(inconsistent.vatPeriods, "2026-05-05")), "")
  assert.equal(issuerForIssueDate(inconsistent, "2026-05-05").vatRegistered, false)
  assert.equal(hasStaleDraftTax("2026-05-05", lines, inconsistent), true)
  assert.deepEqual(staleDraftLineIds("2026-05-05", lines, inconsistent), ["line-1", "line-2"])
})

void test("the due-date issue names the requirement without blocking a draft save", () => {
  assert.equal(invoiceDueDateIssue(true), "Data scadenței este obligatorie pentru o factură cu total pozitiv.")
  assert.equal(invoiceDueDateIssue(false), null)
})
