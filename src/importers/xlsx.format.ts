import { unitIssue } from './csv.columns'

// Somente formatos internos sem unidade ou escala implícita. Os contábeis
// 41 e 43 não têm símbolo, ao contrário de 42 e 44.
const numeric = new Set([0, 1, 2, 3, 4, 11, 12, 13, 37, 38, 39, 40, 41, 43, 48, 49])

export function compatibleMoneyFormat(format: string) {
  const builtin = /^#(\d+)$/.exec(format)
  if (builtin) return numeric.has(Number(builtin[1]))

  const code = format.replace(/\[\$(?:R\$|BRL)(?:-[\da-f]+)?\]/gi, 'BRL').replace(/\[\$-[\da-f]+\]/gi, '')
  if (unitIssue(code.replace(/\\/g, '')) || /[%‰]/.test(code)) return false

  // Remova literais e diretivas de apresentação antes de examinar os
  // campos ativos. Colchetes de duração ([h], [mm], [ss]) permanecem.
  const fields = code
    .replace(
      /"[^"]*"|[\\_*].|\[(?:black|blue|cyan|green|magenta|red|white|yellow|color\d+|[<>=]+-?[\d.]+)\]/gi,
      '',
    )
    .replace(/General|BRL|R\$/gi, '')
  return !/[a-df-z\[\]"]/i.test(fields) && !/[0#?],(?![0#?])/.test(fields)
}
