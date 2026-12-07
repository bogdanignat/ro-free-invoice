import { Hint } from "../ui/Hint.tsx"

export const NextNumberHint = ({ id, series, nextNumber, allocatedOn }: {
  readonly id: string
  readonly series: string
  readonly nextNumber: number | undefined
  readonly allocatedOn: "emitere" | "salvare"
}) => <Hint id={id}>
  {nextNumber === undefined
    ? "Numărul următor: —"
    : `Numărul următor: ${series} ${String(nextNumber)}. Previzualizare, nerezervat: se alocă la ${allocatedOn} și poate diferi.`}
</Hint>
