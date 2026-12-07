import { useQuery, type FetchStatus } from "@tanstack/react-query"

import { useAuth } from "./auth-context.ts"
import { documentSeriesQuery } from "./reference-queries.ts"
import { useInvoicingClients } from "./use-invoicing-clients.ts"
import type { DocumentType, ListedDocumentSeries } from "../lib/draft-models.ts"

interface SeriesRead {
  readonly data: ReadonlyArray<ListedDocumentSeries> | undefined
  readonly fetchStatus: FetchStatus
  readonly isError: boolean
}

/** Nothing while the list is being re-read or after that failed: a cached number may already be taken. */
export const previewedNextNumber = (read: SeriesRead, documentType: DocumentType, series: string): number | undefined =>
  read.fetchStatus !== "idle" || read.isError
    ? undefined
    : read.data?.find((item) => item.documentType === documentType && item.series === series && !item.archived)?.nextNumber

export const useNextNumber = (documentType: DocumentType, series: string): number | undefined => {
  const { status } = useAuth()
  const clients = useInvoicingClients()
  const read = useQuery(documentSeriesQuery(clients.reference, status === "authenticated"))
  return previewedNextNumber(read, documentType, series)
}
