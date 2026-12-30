<script lang="ts">
  import { letter } from '../importers/xlsx'
  import { tick } from 'svelte'
  import { formatBrPeriodDate, formatBrPeriodRange } from '../analytics/period'
  import type { CsvInspection, CsvIssue } from '../importers/csv.inspection'
  import type { previewGenericCsv } from '../importers/generic.parser'
  import { formatMoney } from '../utils/money'

  interface Props {
    csv: CsvInspection
    result: ReturnType<typeof previewGenericCsv> | null
    dateIssue?: CsvIssue
    messages: string[]
    editing: boolean
    pendingQuestion: boolean
  }

  const { csv, result, dateIssue, messages, editing, pendingQuestion }: Props = $props()
  const pageSize = 5
  let view = $state.raw<{ csv: CsvInspection; page: number; original: boolean }>()
  let table = $state<HTMLTableElement>()
  let tableWidth = $state(0)
  let viewportWidth = $state(0)
  let previous = $state<HTMLButtonElement>()
  let next = $state<HTMLButtonElement>()

  // O motor já inclui os erros da inspeção. Uma prévia parcial nunca deve exibir totais.
  const issues = $derived(result?.errors.length ? result.errors : dateIssue ? [...csv.errors, dateIssue] : csv.errors)
  const preview = $derived(result?.rows.length && !issues.length && !messages.length && !pendingQuestion ? result : null)
  const current = $derived(view?.csv === csv ? view : null)
  const original = $derived(!preview || !!current?.original)
  const count = $derived(preview && !original ? preview.rows.length : csv.rows.length)
  const lastPage = $derived(Math.max(0, Math.ceil(count / pageSize) - 1))
  const page = $derived(Math.min(current?.page ?? 0, lastPage))
  const start = $derived(page * pageSize)
  const end = $derived(Math.min(start + pageSize, count))
  const period = $derived.by(() => {
    if (!preview) return ''
    let first = preview.rows[0].date
    let last = first
    for (const { date } of preview.rows) {
      if (date < first) first = date
      if (date > last) last = date
    }
    return formatBrPeriodRange(first, last)
  })

  const flagged = $derived.by(() => {
    const lines = new Map<number, Set<string>>()
    for (const { line, column } of issues) {
      if (!line) continue
      if (!lines.has(line)) lines.set(line, new Set())
      if (column) lines.get(line)!.add(column)
    }
    return lines
  })
  // Linhas malformadas podem ser descartadas na inspeção, sem uma linha de tabela correspondente.
  const firstIssue = $derived(flagged.size ? csv.rows.findIndex(row => flagged.has(row.line)) : -1)

  async function locate() {
    view = { csv, page: Math.floor(firstIssue / pageSize), original: true }
    await tick()
    table?.querySelector<HTMLElement>('.invalid')?.focus()
  }

  async function changePage(target: number) {
    view = { csv, page: target, original: original && !!preview }
    await tick()
    if (target === lastPage) previous?.focus({ preventScroll: true })
    if (target === 0) next?.focus({ preventScroll: true })
  }
</script>

{#snippet issueText(issue: CsvIssue)}
  <p>
    {#if csv.sheetName && issue.line}
      <b>{csv.sheetName} · {issue.column && csv.headers.includes(issue.column) ? letter(csv.headers.indexOf(issue.column)) : 'Linha '}{issue.line}</b> —
    {:else if issue.line}
      <b>Linha {issue.line}{issue.endLine && issue.endLine > issue.line ? '–' + issue.endLine : ''}{issue.column ? ' · ' + issue.column : ''}</b> —
    {:else if issue.column}
      <b>{issue.column}</b> —
    {/if}
    {issue.message}
  </p>
{/snippet}

<section class="panel preview" aria-label="Conferência do extrato">
  <header>
    <div aria-live="polite">
      <h2>{original ? csv.sheetName ? 'Planilha original' : 'CSV original' : 'Prévia do extrato'}</h2>
      {#if original}
        <p>{count} {count === 1 ? 'linha' : 'linhas'} · {csv.headers.length} {csv.headers.length === 1 ? 'coluna' : 'colunas'}</p>
      {:else}
        <p>{period}</p>
      {/if}
    </div>
    {#if preview}
      <button type="button" onclick={() => view = { csv, page, original: !original }}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 10h18M9 10v10m6-10v10" />
        </svg>
        {original ? 'Ver prévia' : csv.sheetName ? 'Ver planilha original' : 'Ver CSV original'}
      </button>
    {/if}
  </header>

  {#if issues.length}
    <div class="notice error" role="status">
      <strong>{issues.length === 1 ? 'Revise o arquivo' : issues.length + ' problemas no arquivo'}</strong>
      {#each issues.slice(0, 3) as issue}
        {@render issueText(issue)}
      {/each}
      {#if issues.length > 3}
        <details>
          <summary>Ver mais {Math.min(80, issues.length) - 3}</summary>
          {#each issues.slice(3, 80) as issue}
            {@render issueText(issue)}
          {/each}
          {#if issues.length > 80}<p>Exibindo os primeiros 80 problemas.</p>{/if}
        </details>
      {/if}
      {#if firstIssue >= 0 && (firstIssue < start || firstIssue >= end)}
        <button type="button" class="link" onclick={locate}>Ver linha {csv.rows[firstIssue].line}</button>
      {/if}
    </div>
  {:else if !preview && !pendingQuestion && (editing || !messages.length)}
    <div class="notice" role="status">
      <strong>Confira as colunas</strong>
      {#each messages as message}
        <p>{message}</p>
      {:else}
        <p>Complete a identificação das colunas para ver os lançamentos.</p>
      {/each}
    </div>
  {/if}

  {#if preview && !original}
    <p class="hint">
      {preview.rows.length} {preview.rows.length === 1 ? 'movimentação' : 'movimentações'} ·
      {preview.totals.incomingCount} {preview.totals.incomingCount === 1 ? 'entrada' : 'entradas'} ·
      {preview.totals.outgoingCount} {preview.totals.outgoingCount === 1 ? 'saída' : 'saídas'}
    </p>
    {#if preview.balances.length}
      <details>
        <summary>
          {preview.balances.length} {preview.balances.length === 1 ? 'saldo informativo' : 'saldos informativos'} ·
          {preview.checked === 1 ? '1 intervalo conferido' : preview.checked ? preview.checked + ' intervalos conferidos' : 'Sem conferência possível'}
        </summary>
        <p>Os saldos conferem o fluxo entre linhas na ordem do extrato. Ficam fora das movimentações e análises. Sem dois saldos em ordem comparável não é possível conferir o fluxo.</p>
        {#each preview.balances.slice(0,80) as b}
          <p>Linha {b.line} · {b.label} · {formatMoney(b.units,'BRL')}</p>
        {/each}
        {#if preview.balances.length > 80}<p>Consulte os demais na planilha original.</p>{/if}
      </details>
    {/if}
    <dl>
      <div>
        <dt>Entradas</dt>
        <dd class="mono incoming">{formatMoney(preview.totals.incomingUnits, 'BRL')}</dd>
      </div>
      <div>
        <dt>Saídas</dt>
        <dd class="mono outgoing">{formatMoney(preview.totals.outgoingUnits, 'BRL')}</dd>
      </div>
    </dl>
    <p class="hint">Totais do arquivo antes da verificação de duplicatas.</p>
    <table class="transactions" aria-label="Lançamentos do arquivo">
      <thead><tr><th scope="col">Data</th><th scope="col">Descrição</th><th scope="col">Valor</th></tr></thead>
      <tbody>
        {#each preview.rows.slice(start, end) as row}
          <tr>
            <td class="date"><time datetime={row.date}>{formatBrPeriodDate(row.date)}</time></td>
            <td class="description">
              <b>{row.counterparty || row.description}</b>
              {#if row.counterparty && row.counterparty !== row.description}
                <small>{row.description}{#if row.original?.horaDetalhe} · {row.original.dataDetalhe} {row.original.horaDetalhe}{/if}</small>
              {/if}
            </td>
            <td class="mono amount" class:incoming={row.direction === 'in'} class:outgoing={row.direction === 'out'}>
              {row.direction === 'in' ? '+' : '−'}{formatMoney(row.amountInUnits, 'BRL')}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else if count}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (permite rolagem por teclado só quando a tabela ultrapassa o painel) -->
    <div
      class="scroll" role="region" aria-label="Colunas do arquivo original"
      bind:clientWidth={viewportWidth} tabindex={tableWidth > viewportWidth ? 0 : undefined}
    >
      <table class="raw" bind:this={table} bind:offsetWidth={tableWidth}>
        <thead>
          <tr>
            <th scope="col">Linha</th>
            {#each csv.headers as name}<th scope="col">{name}</th>{/each}
          </tr>
        </thead>
        <tbody>
          {#each csv.rows.slice(start, end) as row}
            {@const errors = flagged.get(row.line)}
            <tr class:invalid={!!errors} tabindex={errors ? -1 : undefined}>
              <th scope="row"><span class="key" aria-hidden="true">Linha</span>{row.line}</th>
              {#each row.cells as value, i}
                <td class:problem={errors?.has(csv.headers[i])}>
                  <span class="key" aria-hidden="true">{csv.headers[i]}</span><span>{value || '—'}</span>
                </td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}

  {#if count}
    <footer>
      <span role="status">{start + 1}–{end} de {count}</span>
      {#if lastPage}
        <div>
          <button type="button" bind:this={previous} aria-label="Página anterior" disabled={!page} onclick={() => changePage(page - 1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
          </button>
          <button type="button" bind:this={next} aria-label="Próxima página" disabled={page === lastPage} onclick={() => changePage(page + 1)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
          </button>
        </div>
      {/if}
    </footer>
  {/if}
</section>

<style>
  .preview {
    --gap: clamp(12px, 2vw, 20px);
    container-type: inline-size;
    padding: 0;
    overflow: hidden;
    overflow-wrap: anywhere;
    align-self: start;
  }
  header, footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  header { padding: var(--gap) var(--gap) 14px; }
  h2 { font-size: 17px; line-height: 1.35; font-weight: 650; letter-spacing: -.17px; }
  header p, .hint, footer, small { color: var(--muted); font-size: 13px; }
  header p { margin-top: 4px; }
  button {
    display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    flex-shrink: 0; font-size: 13px; font-weight: 500; padding: 8px 12px;
  }
  svg { width: 17px; height: 17px; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; fill: none; }
  .notice {
    margin: 0 var(--gap) 16px; padding: 12px 14px; font-size: 14px;
    border: 1px solid #64552f; border-radius: 8px; background: #26231c; color: var(--accent);
  }
  .error { background: #2a1f23; border-color: #653c40; color: var(--red); }
  .notice p { color: var(--text); margin-top: 3px; }
  .link { background: none; padding: 0; border: none; color: var(--accent); font-size: 14px; }
  .preview > details { margin: 0 var(--gap) 8px; font-size: 13px; color: var(--muted) }
  .preview > details summary { min-height: 44px; padding-block: 12px; margin: 0; color: var(--text) }
  details { max-height: 210px; overflow: auto; }
  summary { margin: 8px 2px 4px; cursor: pointer; }
  dl { display: grid; grid-template-columns: 1fr 1fr; margin: 0 var(--gap); padding: 14px 0 8px; border-top: 1px solid var(--border); }
  dl div { min-width: 0; padding-right: 8px; }
  dl div + div { border-left: 1px solid var(--border); padding: 0 0 0 clamp(8px, 3cqi, 22px); }
  dt { color: var(--muted); font-size: 14px; }
  dd { font-size: clamp(16px, 4.6cqi, 21px); letter-spacing: -.65px; font-weight: 650; line-height: 1.25; margin-top: 3px; }
  .hint { margin: 0 var(--gap) 12px; }
  .incoming { color: var(--green); }
  .outgoing, .invalid th, .problem { color: var(--red); }
  table { border-collapse: collapse; width: 100%; text-align: left; font-size: 14px; }
  td, th { padding: 10px; border-bottom: 1px solid var(--border); line-height: 1.35; text-align: left; }
  th { color: var(--muted); font-size: 13px; font-weight: 500; }
  thead th { background: #151619; border-top: 1px solid var(--border); }
  td:last-child, th:last-child { padding-right: var(--gap); }
  th:first-child, td:first-child { padding-left: var(--gap); }
  tbody tr:hover { background: var(--surface2); }
  .transactions td { height: 56px; }
  .transactions th:last-child, .amount { text-align: right; }
  .date { width: 1%; white-space: nowrap; font-size: 13px; font-variant-numeric: tabular-nums; color: #bec1ca; }
  b, .amount { font-weight: 560; }
  small { display: block; margin-top: 2px; }
  .amount { max-width: 220px; letter-spacing: -.2px; }
  .scroll { max-width: 100%; overflow-x: auto; scrollbar-color: #51545b var(--surface); scrollbar-width: thin; }
  .scroll:focus-visible, .invalid:focus { outline: 2px solid var(--accent); outline-offset: -2px; }
  .raw { width: max-content; min-width: 100%; font-variant-numeric: tabular-nums; font-size: 13px; }
  .raw th, .raw td { max-width: 210px; padding-block: 14px; }
  .raw td span { white-space: pre-wrap; }
  .key { display: none; }
  .invalid { background: #f18b8b0b; }
  footer { min-height: 54px; padding: 6px var(--gap); font-variant-numeric: tabular-nums; }
  footer div { display: flex; gap: 6px; }
  footer button { width: 44px; padding: 6px; }

  @media (min-width: 761px) and (min-height: 670px) {
    .preview { position: sticky; top: 14px; }
  }
  @container (max-width: 510px) {
    header button { padding-inline: 8px; }
    header svg { display: none; }
    .transactions td { padding-inline: 8px; }
    .amount { font-size: 13px; }
    dd { font-size: 17px; }
  }
  @container (max-width: 440px) {
    table, .raw, tbody { display: block; width: 100%; }
    thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    tr { display: block; padding: 10px var(--gap); border-top: 1px solid var(--border); }
    .transactions tr { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 45%); gap: 2px 6px; align-items: center; }
    .transactions td { display: block; height: auto; border: none; padding: 0; }
    .date { grid-column: 1; grid-row: 2; width: auto; font-size: 12px; color: var(--muted); }
    .description { grid-column: 1; grid-row: 1; }
    .amount { grid-column: 2; grid-row: 1 / 3; }
    .raw tbody td, .raw tbody th {
      display: grid; grid-template-columns: minmax(0, 42fr) minmax(0, 58fr); gap: 9px;
      padding: 3px 0; max-width: none; border: 0;
    }
    .key { display: block; color: var(--muted); }
    footer { border-top: 1px solid var(--border); }
  }
  @container (max-width: 345px) {
    h2, dd { font-size: 15px; }
    header button, header p, .amount { font-size: 12px; }
    header button { padding-inline: 6px; }
  }
</style>
