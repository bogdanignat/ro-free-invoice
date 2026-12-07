import { array, boolean, integer, nullableText, object, optionalText, text, type Decoder } from "./model-decoder.ts"
import { decodeAddress, decodeUnitOfMeasure, decodeVatCategoryCode } from "./document-snapshot-decoders.ts"
import { decodeIssuerBranding } from "./branding-decoder.ts"
import type {
  DocumentSeries, Issuer, ListedDocumentSeries, ProductPreset, VatCatalogue, VatConfiguration, VatPeriod, VatRate, VatRegistration,
} from "./draft-models.ts"
import { canonicalVatTreatment } from "./draft-decoders.ts"
import { isLegalForm } from "./issuer-legal-forms.ts"
import type { RomanianCounty } from "./romanian-counties.ts"

/** Decoders for the reference data an authoring session reads: registries, catalogues and the issuer profile. */

/**
 * The two registry records are decoded in `registry-decoders.ts`: the writes
 * need them too. They are re-exported here so the reference client keeps its
 * single import.
 */
export { decodeCustomerPage, decodeProductPresetPage } from "./registry-decoders.ts"

export const decodeDocumentSeries: Decoder<DocumentSeries> = (input) => {
  const value = object(input)
  const documentType = text(value.documentType, "documentType")
  if (documentType !== "invoice" && documentType !== "proforma") throw new Error("invalid documentType")
  return {
    organizationId: text(value.organizationId, "organizationId"), documentType, series: text(value.series, "series"),
    archived: boolean(value.archived, "archived"),
  }
}

const decodeListedDocumentSeries: Decoder<ListedDocumentSeries> = (input) =>
  ({ ...decodeDocumentSeries(input), nextNumber: integer(object(input).nextNumber, "nextNumber") })

export const decodeDocumentSeriesList: Decoder<ReadonlyArray<ListedDocumentSeries>> = (input) =>
  array(input, decodeListedDocumentSeries, "documentSeries")

export const decodeUnitOfMeasures: Decoder<ReadonlyArray<ProductPreset["unitOfMeasure"]>> = (input) =>
  array(input, decodeUnitOfMeasure, "unitOfMeasures")

export const decodeIssuer: Decoder<Issuer> = (input) => {
  const value = object(input)
  const legalForm = text(value.legalForm, "legalForm")
  if (!isLegalForm(legalForm)) throw new Error("invalid legalForm")
  const vatConfigurations: ReadonlyArray<VatConfiguration> = array(value.vatConfigurations, decodeVatConfiguration, "vatConfigurations")
  const currentVat: VatRegistration | null = value.currentVat === null ? null : decodeVatRegistration(value.currentVat)
  return {
    organizationId: text(value.organizationId, "organizationId"),
    name: text(value.name, "name"),
    fiscalIdentifier: text(value.fiscalIdentifier, "fiscalIdentifier"),
    address: decodeAddress(value.address),
    legalForm,
    tradeRegistryNumber: text(value.tradeRegistryNumber, "tradeRegistryNumber"),
    iban: text(value.iban, "iban"),
    bankName: text(value.bankName, "bankName"),
    socialCapital: text(value.socialCapital, "socialCapital"),
    phone: text(value.phone, "phone"),
    email: text(value.email, "email"),
    web: text(value.web, "web"),
    defaultCurrency: text(value.defaultCurrency, "defaultCurrency"),
    defaultPaymentTermDays: integer(value.defaultPaymentTermDays, "defaultPaymentTermDays"),
    vatConfigurations,
    currentVat,
    vatPeriods: array(value.vatPeriods, decodeVatPeriod, "vatPeriods"),
    // Branding is decoded in `branding-decoder.ts`: the settings screen edits it,
    // and an answer that omits the field is a contract error, not a logo-less issuer.
    branding: decodeIssuerBranding(value.branding),
  }
}

export const decodeVatConfiguration: Decoder<VatConfiguration> = (input) => {
  const value = object(input)
  const effectiveTo = optionalText(value.effectiveTo, "effectiveTo")
  const configuration = {
    code: text(value.code, "code"),
    rate: text(value.rate, "rate"),
    vatCategoryCode: decodeVatCategoryCode(value.vatCategoryCode),
    vatExemptionReason: nullableText(value.vatExemptionReason, "vatExemptionReason"),
    effectiveFrom: text(value.effectiveFrom, "effectiveFrom"),
    ...(effectiveTo === undefined ? {} : { effectiveTo }),
  }
  canonicalVatTreatment(
    configuration.code, configuration.rate,
    configuration.vatCategoryCode, configuration.vatExemptionReason,
  )
  return configuration
}

export const decodeVatRegistration: Decoder<VatRegistration> = (input) => {
  const value = object(input)
  if (typeof value.registered !== "boolean") throw new Error("invalid registered")
  const effectiveTo = optionalText(value.effectiveTo, "effectiveTo")
  const period = { effectiveFrom: text(value.effectiveFrom, "effectiveFrom") }
  if (value.registered) {
    if (Object.hasOwn(value, "nonVatBasis")) throw new Error("invalid nonVatBasis")
    return { registered: true, ...period, ...(effectiveTo === undefined ? {} : { effectiveTo }) }
  }
  if (value.nonVatBasis !== "article_310") throw new Error("invalid nonVatBasis")
  return { registered: false, nonVatBasis: "article_310", ...period, ...(effectiveTo === undefined ? {} : { effectiveTo }) }
}

const decodeVatRate: Decoder<VatRate> = (input) => {
  const value = object(input)
  const kind = text(value.kind, "kind")
  if (kind !== "standard" && kind !== "reduced" && kind !== "non_vat") throw new Error("invalid VAT kind")
  const configuration = decodeVatConfiguration(value)
  if ((kind === "non_vat") !== (configuration.vatCategoryCode === "O")) {
    throw new Error("invalid VAT kind treatment")
  }
  if ((kind === "standard") !== (configuration.code === "RO_STANDARD")
    || (kind === "reduced") !== ["RO_REDUCED", "RO_REDUCED_5"].includes(configuration.code)) {
    throw new Error("invalid VAT kind code")
  }
  return { ...configuration, kind, label: text(value.label, "label") }
}

const decodeVatPeriod: Decoder<VatPeriod> = (input) => {
  const value = object(input)
  const effectiveFrom = text(value.effectiveFrom, "effectiveFrom")
  const effectiveTo = optionalText(value.effectiveTo, "effectiveTo")
  const registered = value.registered === null ? null : boolean(value.registered, "registered")
  const rates = array(value.rates, decodeVatRate, "rates")
  const defaultCode = nullableText(value.defaultCode, "defaultCode")
  // The server offers no rate for a regime it cannot name, and its default is always one it offers.
  if (registered === null && rates.length > 0) throw new Error("invalid VAT period rates")
  if (defaultCode === null ? rates.length > 0 : !rates.some(({ code }) => code === defaultCode)) {
    throw new Error("invalid VAT period defaultCode")
  }
  return { effectiveFrom, ...(effectiveTo === undefined ? {} : { effectiveTo }), registered, rates, defaultCode }
}

export const decodeVatCatalogue: Decoder<VatCatalogue> = (input) => {
  const value = object(input)
  return { rates: array(value.rates, decodeVatRate, "rates") }
}

export interface TextLimits {
  readonly partyName: number
  readonly street: number
  readonly city: number
  readonly postalCode: number
  readonly lineDescription: number
  readonly documentNotes: number
}

/** The server's county list and text limits, so the forms never hold a copy of them. */
export interface ReferenceData {
  readonly counties: ReadonlyArray<RomanianCounty>
  readonly textLimits: TextLimits
}

const decodeCounty: Decoder<RomanianCounty> = (input) => {
  const value = object(input)
  return { code: text(value.code, "code"), name: text(value.name, "name") }
}

export const decodeReferenceData: Decoder<ReferenceData> = (input) => {
  const value = object(input)
  const limits = object(value.textLimits)
  const limit = (field: keyof TextLimits): number => {
    const value = integer(limits[field], field)
    if (value < 1) throw new Error(`invalid ${field}`)
    return value
  }
  return {
    counties: array(value.counties, decodeCounty, "counties"),
    textLimits: {
      partyName: limit("partyName"), street: limit("street"), city: limit("city"),
      postalCode: limit("postalCode"), lineDescription: limit("lineDescription"), documentNotes: limit("documentNotes"),
    },
  }
}
