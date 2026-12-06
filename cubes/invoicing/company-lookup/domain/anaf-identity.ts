import { LEGAL_FORMS, normalizeIssuerContact } from "../../issuer/index.ts"
import { present } from "./address.ts"

export type ProposedLegalForm = typeof LEGAL_FORMS[number]

/** By ending, without diacritics; the first match wins (SCA before SA, which it also ends in). */
const LEGAL_FORM_ENDINGS: ReadonlyArray<readonly [string, ProposedLegalForm]> = [
  ["CU RASPUNDERE LIMITATA", "srl"],
  ["IN COMANDITA PE ACTIUNI", "sca"],
  ["PE ACTIUNI", "sa"],
  ["IN NUME COLECTIV", "snc"],
  ["IN COMANDITA SIMPLA", "scs"],
  ["PERSOANA FIZICA AUTORIZATA", "pfa"],
  ["INTREPRINDERE INDIVIDUALA", "ii"],
  ["INTREPRINDERE FAMILIALA", "if"],
]

/** Absent for a blank form; text that matches no ending is `other`. */
export const legalFormOf = (value: string | null | undefined): ProposedLegalForm | undefined => {
  const form = present(value)?.toUpperCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/\s+/gu, " ")
  if (form === undefined) return undefined
  return LEGAL_FORM_ENDINGS.find(([ending]) => form.endsWith(ending))?.[1] ?? "other"
}

/** ANAF's phone is free text: kept only when it can be a full number the issuer's contact rule also accepts, without its spaces. */
export const phoneOf = (value: string | null | undefined): string | undefined => {
  const phone = value?.replace(/\s/gu, "") ?? ""
  if (!/^[\d+./()-]+$/u.test(phone) || phone.replace(/\D/gu, "").length < 10) return undefined
  try {
    return normalizeIssuerContact({ phone }).phone
  } catch {
    return undefined
  }
}
