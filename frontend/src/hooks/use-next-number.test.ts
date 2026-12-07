import assert from "node:assert/strict"
import test from "node:test"

import { previewedNextNumber } from "./use-next-number.ts"
import { decodeDocumentSeriesList } from "../lib/authoring-reference-decoders.ts"

const row = { organizationId: "org", documentType: "invoice", series: "FCT", archived: false } as const
const data = [{ ...row, nextNumber: 5 }, { ...row, documentType: "proforma" as const, nextNumber: 2 },
  { ...row, series: "OLD", archived: true, nextNumber: 9 }]
const read = { data, fetchStatus: "idle" as const, isError: false }

void test("the preview is the chosen series' number of its own document type", () => {
  assert.equal(previewedNextNumber(read, "invoice", "FCT"), 5)
  assert.equal(previewedNextNumber(read, "proforma", "FCT"), 2)
  assert.equal(previewedNextNumber(read, "invoice", "OLD"), undefined)
})

void test("no cached number is shown while the list is re-read or after the re-read failed", () => {
  assert.equal(previewedNextNumber({ ...read, fetchStatus: "fetching" }, "invoice", "FCT"), undefined)
  assert.equal(previewedNextNumber({ ...read, isError: true }, "invoice", "FCT"), undefined)
})

void test("the list refuses a row without its next number", () => {
  assert.deepEqual(decodeDocumentSeriesList([{ ...row, nextNumber: 5 }]), [{ ...row, nextNumber: 5 }])
  assert.throws(() => decodeDocumentSeriesList([row]))
})
