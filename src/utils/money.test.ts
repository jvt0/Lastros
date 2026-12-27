import { describe, expect, it } from 'vitest'

import { parseBrlAmount } from '../normalization/amount'
import { formatMoney, summarizeAmounts } from './money'

describe('cálculos monetários em centavos', () => {
  it('soma entradas e saídas sem erros de arredondamento', () => {
    const totals = summarizeAmounts([10, 20, -1, -20])
    expect(totals).toEqual({ incoming: 30n, outgoing: 21n, volume: 51n })
    expect(formatMoney(totals.incoming, 'BRL')).toMatch(/^R\$\s0,30$/)
    expect(formatMoney(-1, 'BRL')).toMatch(/^-R\$\s0,01$/)
  })

  it('preserva centavos na conversão e formatação até quando a soma excede MAX_SAFE_INTEGER', () => {
    const { signedUnits } = parseBrlAmount('90071992547409.91', '.')
    expect(signedUnits).toBe(Number.MAX_SAFE_INTEGER)
    expect(formatMoney(signedUnits, 'BRL')).toMatch(/^R\$\s90\.071\.992\.547\.409,91$/)
    expect(formatMoney(summarizeAmounts([signedUnits, signedUnits]).volume, 'BRL'))
      .toMatch(/^R\$\s180\.143\.985\.094\.819,82$/)
  })
})
