import { maskBankData, mod97 } from './redact.js';

const IBAN = '[IBAN ascuns]';
const CARD = '[card ascuns]';

/** An IBAN with ISO 13616 check digits computed for the country and BBAN. */
const withCheckDigits = (country: string, bban: string) => country + String(98 - mod97(bban + country + '00')).padStart(2, '0') + bban;
const grouped = (iban: string, separator = ' ') => iban.match(/.{1,4}/g)!.join(separator);
const notes = (...texts: string[]) => (maskBankData({ notes: texts }) as { notes: string[] }).notes;

describe('maskBankData: IBAN', () => {
  it('computes the check digits of published IBANs', () => {
    expect(withCheckDigits('RO', 'AAAA1B31007593840000')).toBe('RO49AAAA1B31007593840000');
    expect(withCheckDigits('DE', '370400440532013000')).toBe('DE89370400440532013000');
  });

  const ro = 'RO49AAAA1B31007593840000';
  const bt = withCheckDigits('RO', 'BTRLRONCRT0123456701');
  it.each([
    ['solid', ro],
    ['grouped', grouped(ro)],
    ['DE', 'DE89370400440532013000'],
    ['GB grouped', 'GB29 NWBK 6016 1331 9268 19'],
    ['lower case', ro.toLowerCase()],
    ['Banca Transilvania, letters-only group', grouped(bt)],
    ['letters-only group late', grouped(withCheckDigits('RO', 'RNCB0082ABCDEFGH0001'))],
    ['hyphens', grouped(ro, '-')],
    ['irregular groups', 'RO49 AAAA1B31007593840000'],
    ['irregular groups, late space', 'RO49AAAA 1B31007593840000'],
    ['two spaces', grouped(ro, '  ')],
    ['NBSP', grouped(ro, ' ')],
    ['tab', grouped(ro, '\t')],
    ['newline', grouped(ro, '\n')],
    ['dots', grouped(ro, '.')],
  ])('masks an IBAN (%s) in a sentence', (_form, iban) => {
    expect(notes(`Plata in ${iban} pana vineri`, `Cont ${iban}.`)).toEqual([`Plata in ${IBAN} pana vineri`, `Cont ${IBAN}.`]);
  });

  it('masks two IBANs written one after the other', () => {
    expect(notes(`${grouped(ro)} ${grouped('DE89370400440532013000')}`)).toEqual([`${IBAN} ${IBAN}`]);
  });

  it('masks only the IBAN hidden inside an invalid candidate, and keeps a CUI before an IBAN', () => {
    expect(notes(`AB12 ${grouped(ro)}`, `CUI RO12345678 IBAN ${ro}`)).toEqual([`AB12 ${IBAN}`, `CUI RO12345678 IBAN ${IBAN}`]);
  });

  it('masks a Treasury IBAN', () => {
    const trez = withCheckDigits('RO', 'TREZ7005069XXX001234');
    expect(notes(`Cont ${trez}`, `Cont ${grouped(trez)}`)).toEqual([`Cont ${IBAN}`, `Cont ${IBAN}`]);
  });

  it('keeps prose after a plate number and an IBAN of the wrong length for its country', () => {
    // HR16ABC… had a valid mod-97 prefix of 29 characters; RO is 24 characters long, not 20.
    const prose = ['auto CJ12ABC sofer Popescu Ion telefon 0722', 'auto HR16ABC sofer Popescu Ion telefon 0722'];
    const short = withCheckDigits('RO', 'AAAA1B3100759384');
    expect(notes(...prose, `Cont ${short}`)).toEqual([...prose, `Cont ${short}`]);
  });

  it('masks an IBAN in any text of content, not only in notes', () => {
    const content = { orderReference: `PO ${ro}`, supplier: { address: { street: `Str. X 1, ${grouped(ro)}` } }, number: ro };
    expect(maskBankData(content)).toEqual({ orderReference: `PO ${IBAN}`, supplier: { address: { street: `Str. X 1, ${IBAN}` } }, number: IBAN });
  });

  it.each([
    'FV2024000012345',
    'AB12 data 2024 01',
    'PO12 from 2024',
    'RO48AAAA1B31007593840000',
    'RO48 AAAA 1B31 0075 9384 0000',
  ])('keeps %s, which is no valid IBAN', (text) => {
    expect(notes(text)).toEqual([text]);
    expect(maskBankData({ number: text, orderReference: text })).toEqual({ number: text, orderReference: text });
  });

  it('finishes fast on 100 KB of hostile IBAN-like and card-like text', () => {
    const hostile = ['AB12 CDEF '.repeat(10_000), 'AB12'.concat(' .-'.repeat(30_000)), '1234 '.repeat(20_000), `${'1'.repeat(100_000)}a`];
    const started = performance.now();
    expect(notes(...hostile)).toEqual(hostile);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('maskBankData: card', () => {
  it('masks Luhn-valid cards, solid, with spaces and with hyphens', () => {
    expect(notes('Card 4111 1111 1111 1111 ok', 'Card 4111-1111-1111-1111 ok', 'Card 4111111111111111 ok'))
      .toEqual([`Card ${CARD} ok`, `Card ${CARD} ok`, `Card ${CARD} ok`]);
  });

  it('masks a card glued to other digits by a separator', () => {
    expect(notes('Card 4111 1111 1111 1111 12/26', 'nr. 5 4111 1111 1111 1111', 'Card 4111 1111 1111 1111 12ab'))
      .toEqual([`Card ${CARD} 12/26`, `nr. 5 ${CARD}`, `Card ${CARD} 12ab`]);
  });

  it.each([
    ['two spaces', '4111  1111  1111  1111'],
    ['dots', '4111.1111.1111.1111'],
    ['line break', '4111 1111\n1111 1111'],
    ['tab', '4111\t1111\t1111\t1111'],
  ])('masks a card with separators (%s)', (_form, card) => {
    expect(notes(`Card ${card} ok`)).toEqual([`Card ${CARD} ok`]);
  });

  it('keeps phones, dates and quantities whose digits pass Luhn without a card grouping', () => {
    // 0722 100 456 0733 123 (17 digits), 2024 01 01 2024 01 03 (16) and 5941234567899 6 (14) pass Luhn.
    const texts = ['tel 0722 100 456 0733 123 456', 'perioada 2024-01-01 2024-01-03', 'EAN 5941234567899 6 buc'];
    expect(notes(...texts)).toEqual(texts);
  });

  it('keeps 16 digits failing Luhn', () => {
    expect(notes('Ref 4111 1111 1111 1112')).toEqual(['Ref 4111 1111 1111 1112']);
  });

  it('keeps solid EAN-13 and GTIN-14 codes, whether or not they pass Luhn', () => {
    // 5941234567899 and 15941234567889 pass Luhn: with separators the same digits are masked.
    const codes = 'EAN 5941234567899, EAN 4006381333931, GTIN 15941234567889';
    expect(notes(codes, '5941 2345 6789 9')).toEqual([codes, CARD]);
  });

  it('masks cards in any text of content but keeps them in code fields', () => {
    const card = '4111 1111 1111 1111';
    const codes = { sellerItemId: '4111111111111111', standardItemId: { value: '4111111111111111', scheme: '0160' }, classifications: [{ value: '4111111111111111' }] };
    const content = { supplier: { address: { street: `Str. X ${card}` } }, contractReferences: [`C ${card}`], lines: [{ id: '4111111111111111', ...codes }] };
    expect(maskBankData(content)).toEqual({
      supplier: { address: { street: `Str. X ${CARD}` } },
      contractReferences: [`C ${CARD}`],
      lines: [{ id: '4111111111111111', ...codes }],
    });
  });

  it('keeps CUI, invoice number, date and amount', () => {
    const text = 'CUI RO12345678 factura nr F-2024-0001 din 2024-01-15, total 1234.56 RON';
    expect(notes(text)).toEqual([text]);
  });
});
