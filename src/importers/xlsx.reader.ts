import { ZipReader, Uint8ArrayReader, type FileEntry } from '@zip.js/zip.js'
import { SaxesParser } from 'saxes'
import type { Sheet, SheetCell } from './xlsx'

class Invalid extends Error {}
function check(
  ok: unknown,
  message = 'Pacote XLSX inválido ou incompatível. Exporte novamente como .xlsx.',
): asserts ok {
  if (!ok) throw new Invalid(message)
}

const limit = 'Planilha muito grande. Exporte um período menor.'
const password = 'Arquivo protegido ou criptografado. Exporte uma cópia XLSX sem senha.'
const macro = 'Macros não são aceitas. Exporte como XLSX sem macros.'
const maxBytes = 32 * 1024 ** 2

async function unpack(bytes: ArrayBuffer) {
  check(bytes.byteLength <= 8 * 1024 ** 2, limit)
  const data = new Uint8Array(bytes)
  check(data[0] !== 0xd0, password)
  check(new DataView(bytes).getUint32(0) === 0x504b0304)
  const reader = new ZipReader(new Uint8ArrayReader(data), { useWebWorkers: false, checkSignature: true })
  const entries = new Map<string, FileEntry>()
  let declared = 0,
    count = 0
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      const key = entry.filename
      declared += entry.uncompressedSize
      check(++count <= 256 && declared <= maxBytes, limit)
      check(!entry.encrypted, password)
      check(!/vba|macrosheet/i.test(key), macro)
      check(!entries.has(key) && !key.includes('..') && !key.includes('\\'))
      if (!entry.directory) entries.set(key, entry)
    }
    let total = 0
    const parts = new Map<string, string>()
    for (const [key, entry] of entries) {
      if (!/\.(xml|rels)$/i.test(key)) continue
      const decoder = new TextDecoder('utf-8', { fatal: true })
      let xml = '',
        size = 0
      await entry.getData(
        new WritableStream<Uint8Array>({
          write(chunk) {
            total += chunk.length
            size += chunk.length
            check(total <= maxBytes && size <= entry.uncompressedSize, limit)
            xml += decoder.decode(chunk, { stream: true })
          },
        }),
      )
      check(size === entry.uncompressedSize)
      parts.set(key, xml + decoder.decode())
    }
    return parts
  } finally {
    await reader.close()
  }
}

// Eventos em vez de DOM. A dimensão declarada nunca determina uma alocação.
function scan(
  xml: string | undefined,
  root: string,
  open: (tag: string, a: Record<string, string>, parent: string) => void,
  close?: (tag: string, value: string, parent: string) => void,
) {
  check(xml && !/<!DOCTYPE/i.test(xml))
  const parser = new SaxesParser()
  const stack: string[] = []
  let value = '',
    nodes = 0
  parser.on('opentag', (node) => {
    const tag = node.name.split(':').pop()!
    check(++nodes <= 600000 && stack.length < 48, limit)
    if (!stack.length) {
      const namespace =
        node.attributes[node.name.includes(':') ? 'xmlns:' + node.name.split(':')[0] : 'xmlns']
      const suffix =
        root === 'Relationships'
          ? '/relationships'
          : root === 'Types'
            ? '/content-types'
            : '/spreadsheetml/2006/main'
      check(tag === root && namespace?.endsWith(suffix))
    }
    open(tag, node.attributes, stack[stack.length - 1])
    stack.push(tag)
    value = ''
  })
  function append(text: string) {
    value += text
    check(value.length <= 32768, limit)
  }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    const tag = stack.pop()!
    close?.(tag, value, stack[stack.length - 1])
    value = ''
  })
  parser.write(xml).close()
}

const yes = (v: string) => /^(?:1|true|on)$/i.test(v)
function point(ref: string) {
  const match = /^([A-Z]{1,3})([1-9]\d*)$/.exec(ref)
  check(match)
  let col = 0
  for (const c of match[1]) col = col * 26 + c.charCodeAt(0) - 64
  const line = Number(match[2])
  check(col <= 64 && line <= 25000, limit)
  return { line, col }
}

async function parse(bytes: ArrayBuffer) {
  const parts = await unpack(bytes)
  let valid = false,
    date1904 = false
  const types = new Map<string, string>()
  scan(parts.get('[Content_Types].xml'), 'Types', (_, a) => {
    check(!/macro|vba/i.test(a.ContentType), macro)
    if (a.PartName) types.set(a.PartName, a.ContentType)
  })
  check(
    types.get('/xl/workbook.xml') ===
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  )
  scan(parts.get('_rels/.rels'), 'Relationships', (_, a) => {
    if (/\/officeDocument$/.test(a.Type) && /^\/?xl\/workbook.xml$/.test(a.Target) && !a.TargetMode)
      valid = true
  })
  check(valid)
  const paths = new Map<string, string>()
  const ids = new Set<string>()
  const metadata = new Map<string, string>()
  scan(parts.get('xl/_rels/workbook.xml.rels'), 'Relationships', (tag, a) => {
    if (tag !== 'Relationship') return
    check(a.Id && !ids.has(a.Id))
    ids.add(a.Id)
    const kind = a.Type.split('/').pop()!
    if (!['worksheet', 'styles', 'sharedStrings'].includes(kind)) return
    check(!a.TargetMode || a.TargetMode === 'Internal')
    check(a.Target && !/[:?#%\\]|^\/\/|(?:^|\/)\.{1,2}(?:\/|$)/.test(a.Target))
    const path = a.Target.startsWith('/') ? a.Target.slice(1) : 'xl/' + a.Target
    check(parts.has(path))
    if (kind === 'worksheet') paths.set(a.Id, path)
    else {
      check(!metadata.has(kind))
      metadata.set(kind, path)
    }
  })
  for (const kind of ['styles', 'sharedStrings']) {
    const path = metadata.get(kind)
    check(path || !parts.has('xl/' + kind + '.xml'))
    for (const [name, type] of types) if (type.endsWith('.' + kind + '+xml')) check(name === '/' + path)
  }
  const tabs: { name: string; path: string; hidden: boolean }[] = []
  scan(parts.get('xl/workbook.xml'), 'workbook', (tag, a) => {
    if (tag === 'workbookPr') {
      check(!a.date1904 || /^(?:0|1|true|false)$/i.test(a.date1904))
      date1904 = yes(a.date1904)
    }
    if (tag !== 'sheet') return
    const path = paths.get(a['r:id'])
    check(path && a.name && a.name.length <= 100 && !tabs.some((t) => t.path === path || t.name === a.name))
    check(
      types.get('/' + path) === 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
    )
    check(tabs.length < 32, limit)
    tabs.push({ name: a.name, path, hidden: !!a.state && a.state !== 'visible' })
  })
  const shared: string[] = [],
    formats = new Map<string, string>(),
    styles: string[] = []
  let rich = ''
  const stringsPath = metadata.get('sharedStrings')
  if (stringsPath)
    scan(
      parts.get(stringsPath),
      'sst',
      (tag) => {
        if (tag === 'si') rich = ''
      },
      (tag, v, parent) => {
        if (tag === 't' && parent !== 'rPh') rich += v
        if (tag === 'si') {
          check(shared.length < 150000 && rich.length <= 8192, limit)
          shared.push(rich)
        }
      },
    )
  const stylesPath = metadata.get('styles')
  if (stylesPath) {
    scan(parts.get(stylesPath), 'styleSheet', (tag, a, parent) => {
      if (tag === 'numFmt' && parent === 'numFmts') {
        check(/^\d+$/.test(a.numFmtId) && +a.numFmtId >= 164 && +a.numFmtId <= 65535)
        const id = String(+a.numFmtId)
        check(!formats.has(id) && a.formatCode?.trim() && a.formatCode.length <= 512)
        formats.set(id, a.formatCode)
      }
      if (tag === 'xf' && parent === 'cellXfs') {
        const raw = a.numFmtId ?? '0'
        check(/^\d+$/.test(raw))
        const id = Number(raw)
        const format = id < 164 ? '#' + id : formats.get(String(id))
        check(format, 'Formato personalizado sem definição no XLSX.')
        styles.push(format)
      }
    })
    check(styles.length)
  }
  const hidden = tabs.filter((t) => t.hidden).map((t) => t.name)
  const sheets: Sheet[] = []
  let cells = 0,
    chars = 0,
    slots = 0
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const binary = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  for (const { name, path, hidden: skip } of tabs) {
    if (skip) continue
    const sheet: Sheet = { name, date1904, binary, rows: [], merges: [], hiddenCols: [] }
    const columnStyles: string[] = []
    let rowStyle: string | undefined
    let line = 0,
      col = 0,
      hiddenRow = false,
      row: SheetCell[] = [],
      cell: SheetCell | undefined
    scan(
      parts.get(path),
      'worksheet',
      (tag, a, parent) => {
        if (tag === 'mergeCell') {
          check(sheet.merges.length < 10000 && a.ref.length < 32, limit)
          const [from, to] = a.ref.split(':')
          sheet.merges.push({ ref: a.ref, end: point(to).line, start: point(from).line })
        }
        if (tag === 'col') {
          const min = Number(a.min),
            max = Number(a.max)
          check(Number.isInteger(min) && min >= 1 && Number.isInteger(max) && max >= min)
          for (let i = min; i <= Math.min(64, max); i++) {
            if (yes(a.hidden) || +a.width === 0) sheet.hiddenCols[i - 1] = true
            if (a.style !== undefined) columnStyles[i] = a.style
          }
        }
        if (tag === 'sheetFormatPr' && yes(a.zeroHeight)) sheet.allHidden = true
        if (tag === 'row') {
          const n = a.r ? Number(a.r) : line + 1
          check(parent === 'sheetData' && Number.isInteger(n) && n > line)
          check(n <= 25000, limit)
          line = n
          col = 0
          row = []
          rowStyle = a.s
          hiddenRow = yes(a.hidden) || +a.ht === 0
        }
        if (tag === 'c') {
          const p = a.r ? point(a.r) : { col: col + 1, line }
          check(parent === 'row' && p.line === line && p.col > col)
          col = p.col
          check(++cells <= 150000 && col <= 64, limit)
          const index = a.s ?? rowStyle ?? columnStyles[col] ?? '0'
          check(/^\d+$/.test(index) && (+index === 0 || styles[+index] !== undefined))
          const format = styles[+index] ?? '#0'
          cell = { type: a.t || 'n', value: '', format }
        }
        if (tag === 'f' && cell) cell.formula = true
      },
      (tag, v, parent) => {
        if (cell && tag === 'v') {
          check(parent === 'c' && !cell.value && cell.type !== 'inlineStr')
          cell.value = v
        }
        if (cell && tag === 't' && parent !== 'rPh') {
          check(cell.type === 'inlineStr')
          cell.value += v
        }
        if (tag === 'c' && cell) {
          if (cell.type === 's') {
            check(/^\d+$/.test(cell.value) && shared[+cell.value] !== undefined)
            cell.value = shared[+cell.value]
          }
          chars += cell.value.length + cell.format.length + cell.type.length
          check(chars <= 8000000 && cell.value.length <= 8192 && cell.format.length <= 512, limit)
          if (cell.value || cell.formula || cell.type === 'e') row[col - 1] = cell
          cell = undefined
        }
        if (tag === 'row' && row.length) {
          slots += row.length
          check(slots <= 300000, limit)
          sheet.rows.push({ line, row, hidden: hiddenRow })
        }
      },
    )
    if (sheet.rows.some((r) => r.row.some((c) => c.value.trim() || c.formula || c.type === 'e')))
      sheets.push(sheet)
  }
  check(
    sheets.length,
    'Nenhuma aba visível com dados.' + (hidden.length ? ' Abas ocultas: ' + hidden.join(', ') : ''),
  )
  return { sheets, hidden }
}

export async function readWorkbook(bytes: ArrayBuffer) {
  try {
    return await parse(bytes)
  } catch (e) {
    if (e instanceof Invalid) throw e
    throw new Error('XLSX inválido, danificado ou protegido. Exporte uma nova cópia sem senha.')
  }
}
