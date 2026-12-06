import { useMutation } from "@tanstack/react-query"

import { useAuth } from "./auth-context.ts"
import { downloadBlob } from "../lib/browser-download.ts"
import type { EFacturaReceivedClient } from "../lib/efactura-received-client.ts"
import { efacturaFailure } from "../lib/efactura-feedback.ts"

export interface ReceivedPdfModel {
  /** The message id of the download in flight, so only its row reads as pending. */
  readonly pendingId: string | undefined
  readonly failure: Error | undefined
  readonly download: (messageId: string) => void
}

/**
 * ANAF's PDF of one received invoice from the list, one at a time. Like
 * `useDocumentDownload`, the bytes are saved only if the session that asked
 * for them is still in place.
 */
export const useReceivedPdf = (client: EFacturaReceivedClient): ReceivedPdfModel => {
  const { epoch, ownsEpoch } = useAuth()
  const mutation = useMutation({
    mutationFn: async (messageId: string) => {
      const started = epoch()
      return { blob: await client.pdf(messageId), started, messageId }
    },
    onSuccess: ({ blob, started, messageId }) => {
      if (ownsEpoch(started)) downloadBlob(blob, `efactura-primita-${messageId}.pdf`)
    },
  })
  return {
    pendingId: mutation.isPending ? mutation.variables : undefined,
    failure: efacturaFailure(mutation.error),
    download: (messageId) => { if (!mutation.isPending) mutation.mutate(messageId) },
  }
}
