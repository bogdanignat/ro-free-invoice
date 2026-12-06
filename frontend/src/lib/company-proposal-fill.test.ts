import assert from "node:assert/strict"
import test from "node:test"

import { decodeProposal, decodeSuggestions } from "./company-lookup-model.ts"
import { customerFill, issuerFill, oneTimeBuyerFill } from "./company-proposal-fill.ts"
import { proposalHeadline, proposalIdentityLine, proposalVatLine, proposalWarnings, suggestionLabel } from "./company-proposal-view.ts"
import { newCustomerForm } from "./customer-form.ts"
import { issuerFormOf } from "./issuer-form.ts"
import type { DocumentAuthoringForm } from "./document-authoring-form-model.ts"
import { COUNTIES } from "./romanian-counties.test-support.ts"

// The two shapes the backend answers (cubes/invoicing/company-lookup/domain/proposal.ts).
const anaf = decodeProposal({
  name: "Exemplu Construct SRL", cui: "13548146", vatRegistered: true, tradeRegisterNumber: "J40/1234/2001",
  inactive: false, deregistered: false,
  address: { county: "RO-B", sector: 6, city: "București", street: "Str. Exemplu nr. 1", postalCode: "060787" },
})
const openapi = decodeProposal({
  name: "Exemplu Nord SRL", cui: "14399840", vatRegistered: false, deregistered: true,
  address: { county: "RO-CJ", postalCode: "400001", original: "Cluj-Napoca, Str. Lungă 2" },
})

const typedCustomer = { ...newCustomerForm(), city: "Iași", street: "Str. Veche 3", county: "RO-IS", postalCode: "700001" }

const buyer: DocumentAuthoringForm = {
  buyerMode: "one-time", customerId: "", partyType: "company", name: "", companyTaxIdentifier: "", individualTaxIdentifier: "",
  vatRegistered: false, countryCode: "RO", city: "Iași", street: "Str. Veche 3", county: "RO-IS", sector: undefined, postalCode: "",
  series: "FCT", issueDate: "2026-10-19", dueDate: "2026-11-03", dueDateEdited: false, supplyDate: "", notes: "",
}

void test("decoding keeps only what arrived; a malformed answer is refused", () => {
  assert.deepEqual(openapi.address, { county: "RO-CJ", postalCode: "400001", original: "Cluj-Napoca, Str. Lungă 2" })
  assert.equal("inactive" in openapi, false)
  assert.throws(() => decodeProposal({ name: "X", cui: 1 }))
  assert.deepEqual(decodeSuggestions({ items: [{ cui: "13548146", name: "Exemplu", county: "RO-B" }] }),
    [{ cui: "13548146", name: "Exemplu", county: "RO-B" }])
})

void test("registry customer: identity, suggested VAT flag and the whole ANAF address, sector included", () => {
  assert.deepEqual(customerFill(typedCustomer, anaf), {
    name: "Exemplu Construct SRL", fiscalIdentifier: "13548146", vatRegistered: true,
    county: "RO-B", sector: "6", city: "București", street: "Str. Exemplu nr. 1", postalCode: "060787",
  })
})

void test("registry customer from openapi.ro: county and postal code only, city and street stay as typed", () => {
  const patch = customerFill({ ...typedCustomer, vatRegistered: true }, openapi)
  assert.deepEqual(patch, {
    name: "Exemplu Nord SRL", fiscalIdentifier: "14399840", vatRegistered: false, county: "RO-CJ", sector: "", postalCode: "400001",
  })
  assert.deepEqual({ ...typedCustomer, ...patch }.street, "Str. Veche 3")
})

void test("the sector follows the county: kept in Bucharest without a proposed one, dropped when moving there", () => {
  const noSector = decodeProposal({ name: "B", cui: "13548146", vatRegistered: false, deregistered: false, address: { county: "RO-B" } })
  assert.equal(customerFill({ ...typedCustomer, county: "RO-B", sector: "3" }, noSector).sector, "3")
  assert.equal(customerFill(typedCustomer, noSector).sector, "")
  assert.equal(oneTimeBuyerFill({ ...buyer, county: "RO-B", sector: 3 }, noSector).sector, 3)
  assert.equal(oneTimeBuyerFill(buyer, noSector).sector, undefined)
})

void test("companies only: an individual customer or buyer is never filled", () => {
  assert.deepEqual(customerFill({ ...typedCustomer, partyType: "individual" }, anaf), {})
  assert.deepEqual(oneTimeBuyerFill({ ...buyer, partyType: "individual" }, anaf), {})
})

void test("one-time buyer: the company CUI field, a numeric sector, the suggested VAT flag", () => {
  assert.deepEqual(oneTimeBuyerFill(buyer, anaf), {
    name: "Exemplu Construct SRL", companyTaxIdentifier: "13548146", vatRegistered: true, county: "RO-B", sector: 6,
    city: "București", street: "Str. Exemplu nr. 1", postalCode: "060787",
  })
  const fromOpenapi = oneTimeBuyerFill(buyer, openapi)
  assert.equal("city" in fromOpenapi || "street" in fromOpenapi, false)
  assert.equal(fromOpenapi.individualTaxIdentifier, undefined)
})

void test("issuer: identity, trade register and address; the VAT regime is never touched", () => {
  const issuer = { ...issuerFormOf(null, { registered: false, effectiveFrom: "2026-01-01" }), tradeRegistryNumber: "J12/1/2020" }
  const patch = issuerFill(issuer, anaf)
  assert.deepEqual(patch, {
    name: "Exemplu Construct SRL", fiscalIdentifier: "13548146", tradeRegistryNumber: "J40/1234/2001",
    county: "RO-B", sector: "6", city: "București", street: "Str. Exemplu nr. 1", postalCode: "060787",
  })
  assert.equal("vatRegistered" in patch || "vatEffectiveFrom" in patch, false)
  const filled = { ...issuer, ...issuerFill(issuer, openapi) }
  assert.equal(filled.tradeRegistryNumber, "J12/1/2020", "a register number the provider does not state is kept")
  assert.deepEqual([filled.vatRegistered, filled.vatEffectiveFrom], [false, "2026-01-01"])
})

void test("the card's words: county name, warnings, VAT suggested or informative", () => {
  assert.equal(proposalHeadline(anaf, COUNTIES), "Am găsit: Exemplu Construct SRL, București")
  assert.equal(suggestionLabel({ cui: "1", name: "Exemplu" }, COUNTIES), "Exemplu")
  assert.deepEqual(proposalWarnings(anaf), [])
  assert.deepEqual(proposalWarnings(openapi), ["Atenție: firma figurează ca radiată."])
  assert.deepEqual(proposalWarnings({ ...anaf, inactive: true }), ["Atenție: firma este declarată inactivă fiscal."])
  assert.match(proposalVatLine(anaf, "suggested"), /o poți schimba/u)
  assert.match(proposalVatLine(anaf, "informative"), /nu se schimbă/u)
})

const anafIdentity = decodeProposal({
  name: "Exemplu Construct SA", cui: "13548146", vatRegistered: true, deregistered: false, legalForm: "sa", phone: "0700000000",
  address: { county: "RO-B", sector: 6 },
})

void test("issuer: the legal form is written; the phone only while the form has none", () => {
  const issuer = issuerFormOf(null, { registered: false, effectiveFrom: "2026-01-01" })
  const patch = issuerFill(issuer, anafIdentity)
  assert.equal(patch.legalForm, "sa")
  assert.equal(patch.phone, "0700000000")
  assert.equal(issuerFill({ ...issuer, phone: "   " }, anafIdentity).phone, "0700000000", "a blank phone counts as empty")
  assert.equal("phone" in issuerFill({ ...issuer, phone: "0711111111" }, anafIdentity), false, "a typed phone is kept")
  assert.equal("legalForm" in issuerFill(issuer, anaf) || "phone" in issuerFill(issuer, anaf), false, "a proposal without them leaves the form alone")
})

void test("customers and one-time buyers never receive the legal form or the phone", () => {
  const patches = [customerFill(typedCustomer, anafIdentity), oneTimeBuyerFill(buyer, anafIdentity)]
  for (const patch of patches) assert.equal("legalForm" in patch || "phone" in patch, false)
})

void test("the decoder refuses a legal form it does not know and a phone that is no text", () => {
  const base = { name: "X", cui: "13548146", vatRegistered: false, deregistered: false, address: {} }
  assert.throws(() => decodeProposal({ ...base, legalForm: "gmbh" }))
  assert.throws(() => decodeProposal({ ...base, legalForm: 1 }))
  assert.throws(() => decodeProposal({ ...base, phone: 700000000 }))
  assert.equal("legalForm" in decodeProposal(base) || "phone" in decodeProposal(base), false)
})

void test("the card's identity line names the form and the phone, each only when present", () => {
  assert.equal(proposalIdentityLine(anafIdentity), "Formă juridică: SA – societate pe acțiuni · Telefon: 0700000000")
  assert.equal(proposalIdentityLine(decodeProposal({ ...anafIdentity, phone: undefined })), "Formă juridică: SA – societate pe acțiuni")
  assert.equal(proposalIdentityLine(decodeProposal({ ...anafIdentity, legalForm: undefined })), "Telefon: 0700000000")
  assert.equal(proposalIdentityLine(anaf), undefined)
})
