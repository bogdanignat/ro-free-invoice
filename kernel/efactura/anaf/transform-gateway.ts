import { Data, Effect } from "effect"

import type { AnafEnvironment } from "../../../cubes/invoicing/efactura/connection/index.ts"
import { send, type Transport } from "../../outbound/send.ts"
import { ANAF_HTTP, anafApi } from "./endpoints.ts"

/**
 * No PDF: transport failure, a status other than 200, a body that is not a PDF, or the organization already has
 * its PDF requests in flight (`busy`, see `pdf-limit.ts`). Nothing of ANAF's answer is kept.
 */
export class ReceivedPdfUnavailable extends Data.TaggedError("ReceivedPdfUnavailable")<{ readonly reason: "transport" | "status" | "not_pdf" | "busy" }> {}

const PDF_MAGIC = Buffer.from("%PDF-")

/**
 * The PDF of a received invoice from ANAF's public transformation service, without a token (see `endpoints.ts`).
 * Only a 200 whose body starts with `%PDF-` is a PDF: ANAF's JSON errors come back inside other statuses and bodies.
 */
export const transformToPdf = (environment: AnafEnvironment, transport: Transport) =>
  (standard: "FACT1" | "FCN", xml: Uint8Array): Effect.Effect<Uint8Array, ReceivedPdfUnavailable> =>
    send({ transport, timeoutMs: ANAF_HTTP.timeoutMs, maxBodyBytes: ANAF_HTTP.maxBodyBytes, decode: "bytes" }, anafApi(environment).transform(standard),
      { method: "POST", headers: { "content-type": "text/plain" }, body: xml }).pipe(
      Effect.mapError(() => new ReceivedPdfUnavailable({ reason: "transport" })),
      Effect.flatMap((reply) => {
        if (reply.status !== 200) return Effect.fail(new ReceivedPdfUnavailable({ reason: "status" }))
        const isPdf = Buffer.from(reply.body.subarray(0, PDF_MAGIC.length)).equals(PDF_MAGIC)
        return isPdf ? Effect.succeed(reply.body) : Effect.fail(new ReceivedPdfUnavailable({ reason: "not_pdf" }))
      }))
