import type { CompanyProposal, CompanySuggestion } from "./company-lookup-model.ts"
import { LEGAL_FORM_OPTIONS } from "./issuer-legal-forms.ts"
import { romanianCountyName, type RomanianCounty } from "./romanian-counties.ts"

/**
 * The words of the proposal card and of a suggestion, in Romanian.
 *
 * `vat` says what the form does with the provider's VAT status: a customer gets
 * it as a suggestion it can change, the issuer only reads it — its own VAT
 * regime is the settings' VAT section and is never changed from here.
 */
export type ProposalVatUse = "suggested" | "informative"

type Counties = ReadonlyArray<RomanianCounty>

const withCounty = (name: string, county: string | undefined, counties: Counties): string =>
  county === undefined ? name : `${name}, ${romanianCountyName(county, counties)}`

export const proposalHeadline = (proposal: CompanyProposal, counties: Counties): string =>
  `Am găsit: ${withCounty(proposal.name, proposal.address.county, counties)}`

export const suggestionLabel = (suggestion: CompanySuggestion, counties: Counties): string =>
  withCounty(suggestion.name, suggestion.county, counties)

/** What makes the company a doubtful party; empty when nothing does. */
export const proposalWarnings = (proposal: CompanyProposal): ReadonlyArray<string> => [
  ...(proposal.deregistered ? ["Atenție: firma figurează ca radiată."] : []),
  ...(proposal.inactive === true ? ["Atenție: firma este declarată inactivă fiscal."] : []),
]

export const proposalVatLine = (proposal: CompanyProposal, use: ProposalVatUse): string => {
  const status = proposal.vatRegistered ? "înregistrată în scopuri de TVA" : "neînregistrată în scopuri de TVA"
  return use === "suggested"
    ? `Furnizorul o arată ${status}; bifa se completează și o poți schimba.`
    : `Furnizorul o arată ${status}. Regimul TVA din setări nu se schimbă.`
}

/** openapi.ro's address line, for the user to copy the city and street from. */
export const proposalAddressReference = (proposal: CompanyProposal): string | undefined =>
  proposal.address.original === undefined ? undefined : `Adresa la furnizor: ${proposal.address.original}`

/** The issuer's own data the provider also states: "Formă juridică: … · Telefon: …", each part only when present. */
export const proposalIdentityLine = (proposal: CompanyProposal): string | undefined => {
  const parts = [
    proposal.legalForm === undefined ? undefined
      : `Formă juridică: ${LEGAL_FORM_OPTIONS.find((option) => option.value === proposal.legalForm)?.label ?? proposal.legalForm}`,
    proposal.phone === undefined ? undefined : `Telefon: ${proposal.phone}`,
  ].filter((part) => part !== undefined)
  return parts.length === 0 ? undefined : parts.join(" · ")
}
