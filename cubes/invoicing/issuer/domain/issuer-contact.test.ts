import assert from "node:assert/strict"
import test from "node:test"

import { ValidationFailure } from "../../contracts/failures.ts"
import { normalizeIssuerContact } from "./issuer-details.ts"

const refusal = (contact: Parameters<typeof normalizeIssuerContact>[0]): string | undefined => {
  try {
    normalizeIssuerContact(contact)
    return undefined
  } catch (error) {
    assert.ok(error instanceof ValidationFailure)
    return error.details[0]?.code
  }
}

void test("each invalid contact is refused with the code of its field", () => {
  const phone = (value: string) => refusal({ phone: value })
  for (const value of ["123456", "1234567890123456", "0232-abc-123", "0232 123 456;0744", "+40 232\n123 456", "07​44123456", `0${"1".repeat(100)}`]) {
    assert.equal(phone(value), "issuer_phone_invalid", JSON.stringify(value))
  }
  const email = (value: string) => refusal({ email: value })
  for (const value of ["exemplu.ro", "a@b", "a@b.", "a@@b.ro", "a b@exemplu.ro", "a@exemplu.ro, b@exemplu.ro", "a@exemplu.ro;b@exemplu.ro",
    "<a@exemplu.ro>", "a@.ro", "a@exemplu..ro", "a@exemplu\n.ro", `${"a".repeat(96)}@b.ro`]) {
    assert.equal(email(value), "issuer_email_invalid", JSON.stringify(value))
  }
  const web = (value: string) => refusal({ web: value })
  for (const value of ["exemplu.ro", "javascript:alert(1)", "ftp://exemplu.ro", "data:text/html,x", "https://", "https:// exemplu.ro",
    "https://user:pass@exemplu.ro", "https://exemplu.ro@evil.ro", "https://exemplu.ro\\@evil.ro", "//exemplu.ro", "https://exemplu.ro/a\u2028b", "https://exemplu.ro/@evil.ro", "https://exemplu.ro/?u=a@b", 'https://a"<b>', 'https://a/"<b>', "https://a:b:c", "https://exemplu.ro:123456", `https://${"a".repeat(100)}.ro`]) {
    assert.equal(web(value), "issuer_web_invalid", JSON.stringify(value))
  }
})

void test("a contact that is not a string is refused", () => {
  assert.notEqual(refusal({ phone: 123 as unknown as string }), undefined)
})
