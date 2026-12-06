import assert from "node:assert/strict"
import { setImmediate } from "node:timers/promises"
import test from "node:test"

import { Effect, Either, Fiber } from "effect"

import type { Transport } from "../../outbound/send.ts"
import { FAKE_PDF } from "./fake-anaf.test-support.ts"
import { pdfLimit } from "./pdf-limit.ts"
import { transformToPdf } from "./transform-gateway.ts"

const XML = new TextEncoder().encode("<Invoice/>")

/** A transport that keeps each call open until the test answers it. */
const heldTransport = () => {
  const open: Array<(reply: Response) => void> = []
  const transport: Transport = () => new Promise((resolve) => { open.push(resolve) })
  const answer = (index: number) => { open[index]?.(new Response(FAKE_PDF, { status: 200 })) }
  return { transport, open, answer }
}

void test("a third PDF of one organization is refused at once with no call to ANAF, and passes again once one ends", async () => {
  const anaf = heldTransport()
  const toPdf = transformToPdf("test", anaf.transport)
  const limited = pdfLimit(2)
  const pdf = (organizationId: string) => Effect.runPromise(Effect.either(limited(organizationId, toPdf("FACT1", XML))))

  const first = pdf("org-a")
  const second = pdf("org-a")
  await setImmediate()
  assert.equal(anaf.open.length, 2)

  const third = await pdf("org-a")
  assert.ok(Either.isLeft(third))
  assert.deepEqual([third.left._tag, third.left.reason], ["ReceivedPdfUnavailable", "busy"])
  assert.equal(anaf.open.length, 2, "the refused one never reached ANAF")

  const other = pdf("org-b")
  await setImmediate()
  assert.equal(anaf.open.length, 3, "another organization has its own slots")

  anaf.answer(0)
  assert.ok(Either.isRight(await first))
  const again = pdf("org-a")
  await setImmediate()
  assert.equal(anaf.open.length, 4, "a slot given back is taken again")
  for (const index of [1, 2, 3]) anaf.answer(index)
  for (const reply of await Promise.all([second, other, again])) assert.ok(Either.isRight(reply))
})

void test("a slot is given back when the work fails or is interrupted", async () => {
  const limited = pdfLimit(1)
  await Effect.runPromise(Effect.either(limited("org-a", Effect.fail("boom"))))
  const held = Effect.runFork(limited("org-a", Effect.never))
  await setImmediate()
  assert.ok(Either.isLeft(await Effect.runPromise(Effect.either(limited("org-a", Effect.void)))), "the held one fills the slot")
  await Effect.runPromise(Fiber.interrupt(held))
  assert.ok(Either.isRight(await Effect.runPromise(Effect.either(limited("org-a", Effect.void)))))
})
