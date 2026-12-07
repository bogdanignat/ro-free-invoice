import { useState } from "react"

import { useAuthoringRecovery } from "./use-authoring-recovery.ts"
import { useInvoiceAuthoringEditorActions } from "./use-invoice-authoring-editor-actions.ts"
import { useNextNumber } from "./use-next-number.ts"
import { useProformaSave } from "./use-proforma-save.ts"
import type {
  ProformaAuthoringSession, ProformaAuthoringSessionInput,
} from "./proforma-authoring-session-types.ts"
import { newAuthoringForm } from "../lib/document-authoring-transitions.ts"
import { ORGANIZATION_TIME_ZONE, todayIn } from "../lib/format.ts"
import {
  newEditableInvoiceLine, preferredUnitOfMeasure, type EditableInvoiceLine,
} from "../lib/invoice-authoring-model.ts"
import { issuerIssuanceWarning } from "../lib/invoice-authoring-workflow.ts"
import { knownResultNotice } from "../lib/operation-recovery-view.ts"
import { proformaAuthoringPayload } from "../lib/proforma-authoring-payload.ts"
import { proformaSaveReadiness } from "../lib/proforma-authoring-readiness.ts"
import { countyRequiresSector } from "../lib/romanian-counties.ts"
import { periodOn } from "../lib/vat-defaults.ts"
import { issuerForIssueDate } from "../lib/vat-snapshots.ts"

/**
 * The composition behind the proforma authoring screen: the form and the lines
 * as local state, the single write as a controller wired by its hook, and every
 * derived answer computed by pure functions so the components underneath only
 * render.
 *
 * There is no draft here and no issuance step: the proforma is authored whole
 * and is immutable from the moment the server answers, which is why the only
 * write is the save and why an unresolved one closes the screen for good rather
 * than offering a second attempt under a new key.
 */
export const useProformaAuthoringSession = (input: ProformaAuthoringSessionInput): ProformaAuthoringSession => {
  const [openedOn] = useState(() => todayIn(ORGANIZATION_TIME_ZONE))
  const [form, setForm] = useState(() => newAuthoringForm(
    input.issuer, input.proformaSeries[0] ?? "", input.customers.length > 0, openedOn,
  ))
  const [lines, setLines] = useState<ReadonlyArray<EditableInvoiceLine>>(() => [newEditableInvoiceLine(
    crypto.randomUUID(),
    periodOn(input.issuer.vatPeriods, openedOn)?.defaultCode ?? "",
    preferredUnitOfMeasure(input.unitOfMeasures),
  )])
  const nextNumber = useNextNumber("proforma", form.series)
  const recovery = useAuthoringRecovery()
  const payload = proformaAuthoringPayload(form, lines)
  const readiness = proformaSaveReadiness({
    form, lines, seriesOptions: input.proformaSeries, notesMaxLength: input.notesMaxLength,
    pending: recovery.pending, blocked: recovery.blocked,
  })
  const save = useProformaSave({
    payload, canSave: readiness.canSave, blocked: recovery.blocked,
    blockedMessage: undefined, recovery: recovery.port,
  })
  // The journal keeps precedence: its intent may still need a replay, while a
  // confirmed-but-unfollowed save only needs to be read and acknowledged.
  const knownNotice = knownResultNotice(save.knownResult)
  const notice = recovery.notice ?? knownNotice
  const editor = useInvoiceAuthoringEditorActions({
    issuer: input.issuer, unitOfMeasures: input.unitOfMeasures,
    customers: input.customers,
    vatDate: form.issueDate, deriveDueDate: true, setForm, setLines,
  })
  const pending = save.pending || recovery.pending
  return {
    document: {
      issuer: issuerForIssueDate(input.issuer, form.issueDate),
      customers: input.customers, chosenCustomer: editor.chosenCustomer, customersHasMore: input.customersHasMore,
      customersLoadingMore: input.customersLoadingMore, customersLoadMore: input.customersLoadMore,
      proformaSeries: input.proformaSeries, nextNumber, unitOfMeasures: input.unitOfMeasures, form, lines,
      buyerSectorRequired: countyRequiresSector(form.county), productPresets: input.productPresets,
      presetsHasMore: input.presetsHasMore, presetsLoadingMore: input.presetsLoadingMore,
      presetsLoadMore: input.presetsLoadMore,
      vatRates: periodOn(input.issuer.vatPeriods, form.issueDate)?.rates ?? [],
    },
    feedback: {
      backgroundErrors: input.backgroundErrors,
      // The known-result notice already says what happened; the same effects
      // failure as a second, bare error message only adds noise.
      mutationError: (knownNotice === undefined ? save.error : null) ?? recovery.error,
      unconfirmedMessage: save.unconfirmedMessage,
      issuerWarning: issuerIssuanceWarning(input.issuer),
      notesIssue: readiness.notesIssue,
      notesMaxLength: input.notesMaxLength,
      dueDateNote: readiness.dueDateNote,
      recoveryNotice: notice,
    },
    status: {
      pending,
      canSave: save.canSave,
      recoveryBlocked: recovery.blocked || knownNotice !== undefined,
      recoveryPending: recovery.pending,
    },
    actions: {
      ...editor.actions,
      deleteLine: (line) => { setLines((current) => current.filter((item) => item.key !== line.key)) },
      save: save.save,
      replayRecovery: recovery.replay,
      // Dismissing acknowledges the notice that is actually on screen: the saved
      // proforma the screen could not follow, or the journal entry and its replay.
      dismissRecovery: recovery.notice === undefined ? save.reset : recovery.dismiss,
    },
  }
}
