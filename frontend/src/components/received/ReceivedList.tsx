import { EmptyState, ErrorAlert, Loading } from "../AsyncState.tsx"
import { LoadMore } from "../LoadMore.tsx"
import { Card } from "../ui/Card.tsx"
import { Count } from "../ui/Count.tsx"
import { SectionHeading } from "../ui/SectionHeading.tsx"
import { ReceivedTable } from "./ReceivedTable.tsx"
import type { ReceivedInvoicesModel } from "../../hooks/use-received-invoices.ts"

/** The list card: loading, its failure, no invoices yet, or the table with „Încarcă mai multe”. */
export const ReceivedList = ({ list }: { readonly list: ReceivedInvoicesModel }) => {
  if (list.rows === undefined) {
    return list.isPending ? <Loading label="Se încarcă facturile primite…" /> : <ErrorAlert error={list.error} onRetry={list.retry} />
  }
  return <Card aria-labelledby="received-list-title">
    <SectionHeading id="received-list-title" title="Preluate din SPV" aside={<Count>{list.rows.length}</Count>}
      description="Cele mai noi în SPV mai întâi. O factură citită se descarcă și ca PDF; una necitită are motivul în listă și arhiva ZIP în detaliu." />
    {list.error === undefined ? null : <ErrorAlert error={list.error} onRetry={list.retry} />}
    {list.pdf.failure === undefined ? null : <ErrorAlert error={list.pdf.failure} />}
    {list.rows.length === 0
      ? <EmptyState>Nu există încă facturi primite preluate din SPV.</EmptyState>
      : <ReceivedTable rows={list.rows} pdf={list.pdf} />}
    <LoadMore visible={list.hasMore} pending={list.loadingMore} onClick={list.loadMore} />
  </Card>
}
