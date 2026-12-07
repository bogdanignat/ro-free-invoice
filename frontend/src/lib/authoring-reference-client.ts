import {
  decodeCustomerPage, decodeDocumentSeriesList, decodeIssuer, decodeProductPresetPage,
  decodeReferenceData, decodeUnitOfMeasures, decodeVatCatalogue, type ReferenceData,
} from "./authoring-reference-decoders.ts"
import { decodeCustomer } from "./registry-decoders.ts"
import { encoded, paged } from "./client-paths.ts"
import { ApiFailure } from "./api-errors.ts"
import type { BrowserTransport } from "./browser-transport.ts"
import type {
  Customer, Issuer, ListedDocumentSeries, ProductPreset, UnitOfMeasure, VatCatalogue,
} from "./draft-models.ts"
import type { Page, PageRequest } from "./model-decoder.ts"

/**
 * The reference data an authoring session reads: issuer, series, units, VAT
 * catalogue, and the cursor-paged customer and product registries.
 *
 * The issuer answers `404` until it has been configured, and that is a state
 * ("configure the issuer first"), not a failure, so it is turned into `null`
 * here — the one place that knows the status code — instead of letting every
 * caller re-classify an error.
 */
export interface AuthoringReferenceClient {
  readonly getIssuer: (signal: AbortSignal) => Promise<Issuer | null>
  readonly listDocumentSeries: (signal: AbortSignal) => Promise<ReadonlyArray<ListedDocumentSeries>>
  readonly listUnitOfMeasures: (signal: AbortSignal) => Promise<ReadonlyArray<UnitOfMeasure>>
  readonly getVatCatalogue: (signal: AbortSignal) => Promise<VatCatalogue>
  /** The cube's county list and text limits: the forms offer and cap what the server accepts. */
  readonly getReferenceData: (signal: AbortSignal) => Promise<ReferenceData>
  readonly listCustomers: (page: PageRequest | undefined, signal: AbortSignal) => Promise<Page<Customer>>
  readonly getCustomer: (id: string, signal: AbortSignal) => Promise<Customer>
  readonly listProductPresets: (page: PageRequest | undefined, signal: AbortSignal) => Promise<Page<ProductPreset>>
  /** The first page matching `q` (the server trims it and refuses more than 100 characters). */
  readonly searchCustomers: (q: string, signal: AbortSignal) => Promise<Page<Customer>>
  readonly searchProductPresets: (q: string, signal: AbortSignal) => Promise<Page<ProductPreset>>
}

const searched = (path: string, q: string): string => `${path}?${new URLSearchParams({ q }).toString()}`

export const createAuthoringReferenceClient = (transport: BrowserTransport): AuthoringReferenceClient => ({
  getIssuer: async (signal) => {
    try {
      return decodeIssuer(await transport.json("/api/issuer", { signal }))
    } catch (error) {
      if (error instanceof ApiFailure && error.status === 404) return null
      throw error
    }
  },
  listDocumentSeries: async (signal) =>
    decodeDocumentSeriesList(await transport.json("/api/document-series", { signal })),
  listUnitOfMeasures: async (signal) =>
    decodeUnitOfMeasures(await transport.json("/api/unit-of-measures", { signal })),
  getVatCatalogue: async (signal) =>
    decodeVatCatalogue(await transport.json("/api/vat-regimes", { signal })),
  getReferenceData: async (signal) =>
    decodeReferenceData(await transport.json("/api/reference-data", { signal })),
  listCustomers: async (page, signal) =>
    decodeCustomerPage(await transport.json(paged("/api/customers", page), { signal })),
  getCustomer: async (id, signal) =>
    decodeCustomer(await transport.json(`/api/customers/${encoded(id)}`, { signal })),
  listProductPresets: async (page, signal) =>
    decodeProductPresetPage(await transport.json(paged("/api/product-presets", page), { signal })),
  searchCustomers: async (q, signal) =>
    decodeCustomerPage(await transport.json(searched("/api/customers", q), { signal })),
  searchProductPresets: async (q, signal) =>
    decodeProductPresetPage(await transport.json(searched("/api/product-presets", q), { signal })),
})
