import { Effect } from "effect"

import { ReceivedPdfUnavailable } from "./transform-gateway.ts"

/**
 * At most `max` received-invoice PDFs in flight per organization, in this process: each one holds a ZIP in memory
 * and a request open to ANAF. One over the limit fails at once, before its work starts; a slot is given back
 * however the work ends (success, failure or interruption).
 */
export const pdfLimit = (max: number) => {
  const inFlight = new Map<string, number>()
  const enter = (organizationId: string): boolean => {
    const current = inFlight.get(organizationId) ?? 0
    if (current >= max) return false
    inFlight.set(organizationId, current + 1)
    return true
  }
  const leave = (organizationId: string) => {
    const left = (inFlight.get(organizationId) ?? 1) - 1
    if (left > 0) inFlight.set(organizationId, left)
    else inFlight.delete(organizationId)
  }
  return <A, E, R>(organizationId: string, work: Effect.Effect<A, E, R>): Effect.Effect<A, E | ReceivedPdfUnavailable, R> =>
    Effect.acquireUseRelease(
      Effect.sync(() => enter(organizationId)),
      (admitted): Effect.Effect<A, E | ReceivedPdfUnavailable, R> => admitted ? work : Effect.fail(new ReceivedPdfUnavailable({ reason: "busy" })),
      (admitted) => admitted ? Effect.sync(() => { leave(organizationId) }) : Effect.void)
}
