import assert from "node:assert/strict"
import test from "node:test"

import { Effect } from "effect"

import { invoicingPermissions } from "../../cubes/invoicing/index.ts"
import type { RequestAuthenticator } from "../auth/auth.ts"
import { withMigrated } from "../storage/postgres-rig.test-support.ts"
import { createApiHandler } from "./api.ts"

/** The issuer contact on `PUT /api/issuer`: optional keys, stored as given, refused when invalid. */

const authenticate: RequestAuthenticator = () => ({ current: Effect.succeed({
  identity: { id: "user-1", username: "owner", roles: ["admin"], permissions: Object.values(invoicingPermissions("invoicing")) },
  organization: { id: "org-1" },
}) })
const issuer = {
  name: "Furnizor SRL", fiscalIdentifier: "12345674",
  address: { countryCode: "RO", city: "Iași", street: "Strada 1", county: "RO-IS" }, legalForm: "srl",
  tradeRegistryNumber: "J22/123/2020", iban: "RO49AAAA1B31007593840000", bankName: "Banca",
  socialCapital: "1000", defaultCurrency: "RON", defaultPaymentTermDays: 15,
  vatChange: { registered: true, effectiveFrom: "2025-08-01" }, branding: null,
}

void test("PUT /api/issuer keeps the contact keys optional, stores them trimmed and refuses an invalid one with its code", async () => {
  await withMigrated("issuer_contact_api", async ({ pool, dataDirectory }) => {
    const handler = createApiHandler({ authenticate, pool, dataDirectory,
      plugins: { payments: false, efactura: false, "company-lookup": false }, now: () => new Date("2026-09-01T10:00:00.000Z") })
    const call = async (method: string, body?: unknown) => {
      const response = await handler.handle(new Request("http://rfi.local/api/issuer", { method,
        headers: { "content-type": "application/json", authorization: "Bearer x" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
      return { status: response.status, body: await response.json() as Record<string, unknown> }
    }
    try {
      const bare = await call("PUT", issuer)
      assert.equal(bare.status, 200, JSON.stringify(bare.body))
      assert.deepEqual([bare.body.phone, bare.body.email, bare.body.web], ["", "", ""])
      const saved = await call("PUT", { ...issuer, phone: " 0232 123 456 ", email: "contact@exemplu.ro", web: "https://exemplu.ro" })
      assert.equal(saved.status, 200, JSON.stringify(saved.body))
      const read = (await call("GET")).body
      assert.deepEqual([read.phone, read.email, read.web], ["0232 123 456", "contact@exemplu.ro", "https://exemplu.ro"])
      for (const [field, value] of [["phone", "12"], ["email", "a@b.ro, c@d.ro"], ["web", "javascript:alert(1)"], ["web", "x".repeat(1001)]] as const) {
        const refused = await call("PUT", { ...issuer, [field]: value })
        assert.equal(refused.status, 400, field)
        assert.ok((refused.body.issues as ReadonlyArray<string>).some((issue) => issue.startsWith(field)), field)
      }
      const unchanged = (await call("GET")).body
      assert.deepEqual([unchanged.phone, unchanged.email, unchanged.web], ["0232 123 456", "contact@exemplu.ro", "https://exemplu.ro"])
    } finally { await handler.dispose() }
  })
})
