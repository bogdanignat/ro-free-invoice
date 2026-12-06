import { Field } from "../ui/Field.tsx"
import { FormGrid } from "../ui/FormGrid.tsx"
import { FieldIssue } from "../registry/FieldIssue.tsx"
import { Input } from "../ui/Input.tsx"
import { ISSUER_FORM, type RegistryFieldAria } from "../../lib/registry-fields.ts"
import type { IssuerField } from "../../lib/issuer-payload.ts"
import type { IssuerSettingsForm } from "../../lib/issuer-form.ts"
import type { RegistryEditorIssue } from "../../hooks/use-registry-editor.ts"

interface IssuerContactFieldsProps {
  readonly form: IssuerSettingsForm
  readonly disabled: boolean
  readonly issue: RegistryEditorIssue<IssuerField> | undefined
  readonly aria: (field: IssuerField) => RegistryFieldAria
  readonly onChange: (patch: Partial<IssuerSettingsForm>) => void
}

/** How the issuer can be reached: optional, printed on the PDF and the document only when filled. */
export const IssuerContactFields = ({ form, disabled, issue, aria, onChange }: IssuerContactFieldsProps) => <FormGrid>
  <Field label="Telefon" optional>
    <Input type="tel" autoComplete="tel" disabled={disabled} value={form.phone} {...aria("phone")}
      placeholder="+40 722 000 000" onChange={(event) => { onChange({ phone: event.currentTarget.value }) }} />
    <FieldIssue issue={issue} field="phone" form={ISSUER_FORM} />
  </Field>
  <Field label="Email" optional>
    <Input type="email" autoComplete="email" disabled={disabled} value={form.email} {...aria("email")}
      placeholder="contact@firma.ro" onChange={(event) => { onChange({ email: event.currentTarget.value }) }} />
    <FieldIssue issue={issue} field="email" form={ISSUER_FORM} />
  </Field>
  <Field label="Site web" optional className="col-span-full">
    <Input type="url" autoComplete="url" disabled={disabled} value={form.web} {...aria("web")}
      placeholder="https://firma.ro" onChange={(event) => { onChange({ web: event.currentTarget.value }) }} />
    <FieldIssue issue={issue} field="web" form={ISSUER_FORM} />
  </Field>
</FormGrid>
