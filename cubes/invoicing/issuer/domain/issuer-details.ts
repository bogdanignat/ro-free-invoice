import { validationFailure } from "../../contracts/failures.ts"
import * as issue from "../../issues/index.ts"
import { formatDecimal, parseUnsignedDecimal } from "../../money/index.ts"
import type { IssuerCompanySnapshot, LegalForm } from "../../domain/invoice.ts"

type CompanyDetails = Pick<IssuerCompanySnapshot, "legalForm" | "tradeRegistryNumber" | "iban" | "bankName" | "socialCapital">
export const LEGAL_FORMS = ["srl", "sa", "sca", "snc", "scs", "pfa", "ii", "if", "other"] as const satisfies ReadonlyArray<LegalForm>
export const isLegalForm = (value: unknown): value is LegalForm => LEGAL_FORMS.some((form) => form === value)
// Legea 31/1990 art. 74: the company types with share capital state it on every document.
const capitalRequired = (form: LegalForm): boolean => form === "srl" || form === "sa" || form === "sca"
const fail = (detail: issue.IssueDetail): never => { throw validationFailure([detail]) }

const text = (value: unknown, field: string): string => typeof value === "string" ? value : fail(issue.invalidInput(field))

export const normalizeIssuerDetails = (input: CompanyDetails): CompanyDetails => {
  const legalForm: unknown = input.legalForm
  if (!isLegalForm(legalForm)) return fail(issue.legalFormInvalid())
  const tradeRegistryNumber = text(input.tradeRegistryNumber, "tradeRegistryNumber").trim().toUpperCase()
  if (tradeRegistryNumber !== "" && (tradeRegistryNumber.length > 32
    || !/^(?:[JF]\d{1,2}\/\d+\/\d{4}|[JF]\d{13})$/.test(tradeRegistryNumber))) {
    return fail(issue.tradeRegistryInvalid())
  }
  const bankName = text(input.bankName, "bankName").trim()
  if (Array.from(bankName).length > 120 || /[\p{C}\p{Zl}\p{Zp}]/u.test(bankName)) {
    return fail(issue.bankNameInvalid())
  }
  const rawCapital = text(input.socialCapital, "socialCapital").trim()
  let socialCapital = ""
  if (rawCapital !== "") {
    const parsed = parseUnsignedDecimal(rawCapital, 2)
    if (!parsed.ok || (rawCapital.split(".")[0] ?? "").length > 16) {
      return fail(issue.socialCapitalInvalid())
    }
    socialCapital = formatDecimal(parsed.units, 2)
  }
  const iban = text(input.iban, "iban").replace(/\s/gu, "").toUpperCase()
  if (iban !== "") {
    if (iban.length < 15 || iban.length > 34 || !/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban)
      || (iban.startsWith("RO") && iban.length !== 24)) return fail(issue.ibanInvalid())
    let remainder = 0
    for (const character of `${iban.slice(4)}${iban.slice(0, 4)}`) {
      const digits = character >= "A" && character <= "Z" ? String(character.charCodeAt(0) - 55) : character
      for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97
    }
    if (remainder !== 1) return fail(issue.ibanChecksum())
  }
  return { legalForm, tradeRegistryNumber, iban, bankName, socialCapital }
}

type Contact = Pick<IssuerCompanySnapshot, "phone" | "email" | "web">
const CONTACT_MAX = 100
const contactPatterns = {
  phone: /^[0-9 +./()-]+$/u,
  email: /^[^\s@,;<>]+@[^\s@,;<>.]+(?:\.[^\s@,;<>.]+)+$/u,
  web: /^https?:\/\/[\p{L}\p{N}][\p{L}\p{N}.-]*(?::\d{1,5})?(?:[/?#][^\s@"<>\\]*)?$/iu,
}
const contactIssues = { phone: issue.phoneInvalid, email: issue.emailInvalid, web: issue.webInvalid }
const digitCount = (value: string): number => value.replace(/\D/gu, "").length

/** Written only through the profile save: stored and issued snapshots are never re-checked, so old documents keep reading. */
export const normalizeIssuerContact = (input: Partial<Contact>): Contact => {
  const normalized = { phone: "", email: "", web: "" }
  for (const field of ["phone", "email", "web"] as const) {
    const value = text(input[field] ?? "", field).trim()
    if (value === "") continue
    if (Array.from(value).length > CONTACT_MAX || /[\p{C}\p{Zl}\p{Zp}]/u.test(value) || !contactPatterns[field].test(value)
      || (field === "phone" && (digitCount(value) < 7 || digitCount(value) > 15))) return fail(contactIssues[field]())
    normalized[field] = value
  }
  return normalized
}

// Validate the stored snapshot itself; never substitute today's issuer when
// converting a proforma or correcting a previously issued invoice.
export const validateIssuerForIssuance = (issuer: CompanyDetails): void => {
  const normalized = normalizeIssuerDetails(issuer)
  const issues: Array<issue.IssueDetail> = []
  for (const field of Object.keys(normalized) as (keyof CompanyDetails)[]) {
    if (issuer[field] !== normalized[field]) issues.push(issue.notCanonical(field))
  }
  if (normalized.legalForm !== "other" && normalized.tradeRegistryNumber === "") issues.push(issue.requiredForIssuance("tradeRegistryNumber"))
  if (capitalRequired(normalized.legalForm) && normalized.socialCapital === "") issues.push(issue.socialCapitalRequired())
  if (issues.length > 0) throw validationFailure(issues)
}
