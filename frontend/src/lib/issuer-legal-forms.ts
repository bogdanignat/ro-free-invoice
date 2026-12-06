/**
 * The legal forms an issuer can be, with the two rules that follow from the form.
 * The server's (`cubes/invoicing/issuer/domain/issuer-details.ts`), held equal by
 * `probes/frontend-cube-parity.test.mjs`.
 */
export const LEGAL_FORMS = ["srl", "sa", "sca", "snc", "scs", "pfa", "ii", "if", "other"] as const
export type LegalForm = typeof LEGAL_FORMS[number]

export const LEGAL_FORM_OPTIONS: ReadonlyArray<{ readonly value: LegalForm; readonly label: string }> = [
  { value: "srl", label: "SRL – societate cu răspundere limitată" },
  { value: "sa", label: "SA – societate pe acțiuni" },
  { value: "sca", label: "SCA – societate în comandită pe acțiuni" },
  { value: "snc", label: "SNC – societate în nume colectiv" },
  { value: "scs", label: "SCS – societate în comandită simplă" },
  { value: "pfa", label: "PFA – persoană fizică autorizată" },
  { value: "ii", label: "II – întreprindere individuală" },
  { value: "if", label: "IF – întreprindere familială" },
  { value: "other", label: "Altă formă (profesie liberală, ONG, instituție)" },
]

export const isLegalForm = (value: unknown): value is LegalForm => LEGAL_FORMS.some((form) => form === value)

/** The short name printed on documents; `other` has none. Takes the frozen snapshot's string too. */
export const legalFormShortName = (form: string): string => form === "other" ? "" : form.toUpperCase()

/** Legea 31/1990 art. 74: the company types with share capital state it on every document. */
export const capitalRequired = (form: LegalForm | ""): boolean => form === "srl" || form === "sa" || form === "sca"

/** Professions, NGOs and institutions (`other`) may have no trade registry number. */
export const tradeRegistryRequired = (form: LegalForm | ""): boolean => form !== "other"

/** For SA and SCA the capital is the subscribed and paid-in one (art. 74). */
export const capitalName = (form: string): string =>
  form === "sa" || form === "sca" ? "Capital social subscris și vărsat" : "Capital social"

export const capitalLabel = (form: LegalForm | ""): string => `${capitalName(form)} (RON)`

const TRADE_REGISTRY_FORMAT = "J40/1234/2020 sau J urmat de 13 cifre"
const CAPITAL_FORMS = LEGAL_FORMS.filter(capitalRequired).map(legalFormShortName).join(", ")

export const tradeRegistryHint = (form: LegalForm | ""): string => tradeRegistryRequired(form)
  ? `Necesar la emitere: ${TRADE_REGISTRY_FORMAT}`
  : `Opțional la această formă; dacă îl completezi: ${TRADE_REGISTRY_FORMAT}`

/** Before a form is chosen the hint names every form that needs the capital. */
export const capitalHint = (form: LegalForm | ""): string => form === "" || capitalRequired(form)
  ? `Necesar la emitere pentru ${CAPITAL_FORMS}`
  : "Opțional la această formă"
