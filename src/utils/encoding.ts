export type CsvEncoding = 'utf-8' | 'windows-1252'
export type CsvInput = string | Uint8Array | ArrayBuffer

/** UTF-8 inválido também pode ser um arquivo truncado. Nunca adivinhar outra codificação. */
export function detectEncoding(bytes: Uint8Array | ArrayBuffer): 'utf-8' | 'unknown' {
  try {
    decodeCsv(bytes)
    return 'utf-8'
  } catch {
    return 'unknown'
  }
}

export function decodeCsv(input: CsvInput, encoding: CsvEncoding = 'utf-8'): string {
  let text: string
  if (typeof input === 'string') {
    if (encoding !== 'utf-8') throw new Error('Forneça os bytes originais para selecionar a codificação.')
    text = input.replace(/^\uFEFF/, '')
  } else {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
    if (encoding !== 'utf-8' && encoding !== 'windows-1252') throw new Error('Codificação incompatível.')
    if (encoding === 'windows-1252' && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      throw new Error('A codificação selecionada diverge do BOM UTF-8.')
    }
    try {
      text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
    } catch {
      throw new Error('Codificação inválida. Confirme a origem do arquivo antes de selecionar Windows-1252.')
    }
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd]/.test(text)) {
    throw new Error('Arquivo binário ou texto com caracteres inválidos.')
  }
  return text
}
