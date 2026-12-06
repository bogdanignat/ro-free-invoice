/**
 * The optional contact of the issuer, each field as a value or the sentence that
 * refuses it. The rules mirror `normalizeIssuerContact` in the cube; the parity
 * probe holds the two equal.
 */
import { issuerContactMessages } from "./issue-messages-records.ts"

export type ContactField = "phone" | "email" | "web"
export type ContactValue =
  | { readonly kind: "ready"; readonly value: string }
  | { readonly kind: "issue"; readonly message: string }

export const CONTACT_MAX_CODE_POINTS = 100

const patterns: Readonly<Record<ContactField, RegExp>> = {
  phone: /^[0-9 +./()-]+$/u,
  email: /^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/u,
  web: /^https?:\/\/[\p{L}\p{N}][\p{L}\p{N}.-]*(?::\d{1,5})?(?:[/?#][^\s@"<>\\]*)?$/iu,
}
const digitCount = (value: string): number => value.replace(/\D/gu, "").length

export const contactValue = (field: ContactField, input: string): ContactValue => {
  const value = input.trim()
  if (value === "") return { kind: "ready", value }
  const refused = Array.from(value).length > CONTACT_MAX_CODE_POINTS || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)
    || !patterns[field].test(value) || (field === "phone" && (digitCount(value) < 7 || digitCount(value) > 15))
  return refused ? { kind: "issue", message: issuerContactMessages[field] } : { kind: "ready", value }
}
