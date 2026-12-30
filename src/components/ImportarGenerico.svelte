<script lang="ts">
  import { inspectSheet, previewSheet, suggestSheet, suggestSheetDateFormat, type Sheet } from '../importers/xlsx'
  import { onMount, tick, untrack } from 'svelte'
  import { nanoid } from 'nanoid'
  import { financeStore, type GenericOrigin } from '../stores/financeStore.svelte'
  import { normalizeFingerprintText } from '../domain/fingerprint'
  import { isBalanceLabel } from '../importers/csv.columns'
  import { inspectCsv, type CsvOptions } from '../importers/csv.inspection'
  import { identifyFormat } from '../importers/detector'
  import { suggestDateFormat, suggestMapping } from '../importers/generic.mapping'
  import { previewTable } from '../importers/generic.parser'
  import { decodeCsv } from '../utils/encoding'
  import { draftTemplate, explain, initialFields, nextQuestion, type Fields } from './csvDraft'
  import EditorColunas from './EditorColunas.svelte'
  import PreviaExtrato from './PreviaExtrato.svelte'

  interface Props {
    sheet?: Sheet
    switchSheet?: () => void
    file: File
    bytes: ArrayBuffer
    remaining: number
    busy: boolean
    onnext: (msg?: string) => void
    onreplace: () => void
    onnative: (file: File) => Promise<void>
  }
  const { sheet, switchSheet, file, bytes, remaining, busy, onnext, onreplace, onnative }: Props = $props()
  const newBankId = nanoid(), newAccountId = nanoid()
  // A origem escolhida deve ser a mesma que a pessoa viu, mesmo que o catálogo mude depois.
  const { institutions, accounts } = untrack(() => financeStore.catalog)
  let bank = $state(institutions.length ? '' : 'new')
  let account = $state(institutions.length ? '' : 'new')
  let bankName = $state('')
  let accountName = $state('')
  const available = $derived(accounts.filter(a => a.institutionId === bank))
  const bankId = $derived(bank && bank !== 'new' ? bank : newBankId)
  const accountId = $derived(account && account !== 'new' ? account : newAccountId)
  const origin = $derived.by((): GenericOrigin | null => {
    const institution = bank === 'new' ? { id: bankId, name: bankName.trim() } : institutions.find(i => i.id === bank)
    const selected = account === 'new' ? { id: accountId, name: accountName.trim(), institutionId: bankId } : available.find(a => a.id === account)
    if (!institution?.name || !selected?.name) return null
    return { institution, account: selected, newInstitution: bank === 'new', newAccount: account === 'new' }
  })
  const duplicate = $derived(
    bank === 'new' && institutions.some(i => normalizeFingerprintText(i.name) === normalizeFingerprintText(bankName))
      ? 'Esse banco já existe. Selecione-o na lista.'
      : account === 'new' && available.some(a => normalizeFingerprintText(a.name) === normalizeFingerprintText(accountName))
        ? 'Essa conta já existe. Selecione-a na lista.' : ''
  )
  let settings = $state.raw<CsvOptions>({})
  const csv = $derived(sheet ? inspectSheet(sheet, settings.headerRowIndex) : inspectCsv(bytes, settings))
  const detected = $derived(identifyFormat(csv))
  const suggestions = $derived(sheet && !csv.errors.length ? suggestSheet(sheet, csv) : suggestMapping(csv))
  const defaults = $derived.by(() => {
    const f = initialFields(suggestions)
    // Sem pontuação, as duas leituras em reais produzem os mesmos centavos.
    if (suggestions.wholeAmounts) f.decimal = ','
    return checkSign(f)
  })
  let fields = $state<Fields>(untrack(() => ({ ...defaults })))
  let previous = $state.raw<{ fields: Fields; settings: CsvOptions }>()
  let warning = $state('')
  let saving = $state(false)
  const editing = $derived(!!previous)
  const isNative = $derived(detected.sourceType === 'inter' || detected.sourceType === 'nubank')
  const locked = $derived(isNative || !!detected.suspectedNative || !!csv.errors.length || !csv.rows.length)
  const dateFormat = $derived(dateFormatFor(fields.date))
  const mapping = $derived(draftTemplate(csv, fields, bankId, accountId, dateFormat))
  const question = $derived(!locked && !editing && mapping.messages.length ? nextQuestion(csv, suggestions, fields, dateFormat) : null)
  const result = $derived(!locked && mapping.template ? (sheet ? previewSheet(sheet, csv, mapping.template) : previewTable(csv, mapping.template)) : null)
  const valid = $derived(!!result?.rows.length && !result.errors.length)
  const summary = $derived(editing && valid && result ? explain(csv, fields, result.rows) : null)
  const nativeReady = $derived(isNative && !csv.errors.length && !settings.delimiter && settings.headerRowIndex === undefined)
  const ready = $derived(!busy && !saving && (nativeReady || (valid && (editing || (!!origin && !duplicate)))))
  let heading: HTMLHeadingElement

  onMount(() => { heading.focus() })

  // Uma variação não nula conciliada em centavos exclui a convenção oposta.
  // Sem dois controles comparáveis, mantenha a pergunta sobre o lançamento.
  function checkSign(f: Fields) {
    if (f.mode !== 'single' || f.sign || !f.desc || !f.amount || !f.decimal || !f.format || csv.errors.length) return f
    const index = csv.headers.indexOf(f.desc)
    if (csv.rows.filter(r => isBalanceLabel(r.cells[index])).length < 2) return f
    const candidate = { ...f, sign: 'expense' as const }
    const { template } = draftTemplate(csv, candidate, bankId, accountId, dateFormatFor(f.date))
    if (!template) return f
    const trial = sheet ? previewSheet(sheet, csv, template) : previewTable(csv, template)
    return !trial.errors.length && trial.checked && trial.balances.some(b => b.units !== trial.balances[0].units)
      ? candidate : f
  }

  function dateFormatFor(column: string) {
    if (column === suggestions.dateColumn.suggested) return suggestions.dateFormat
    return sheet ? suggestSheetDateFormat(sheet, csv, column) : suggestDateFormat(csv, column)
  }

  function selectBank(value: string) {
    bank = value
    account = value === 'new' || (value && !accounts.some(a => a.institutionId === value)) ? 'new' : ''
    bankName = ''
    accountName = ''
    fields.trusted = false
    warning = ''
  }

  async function focus(id: string) {
    await tick()
    document.getElementById(id)?.focus()
  }

  function edit() {
    previous = { fields: { ...fields }, settings }
    warning = ''
    void focus('edit-head')
  }

  function finishEdit(cancel = false) {
    if (cancel && previous) {
      fields = previous.fields
      settings = previous.settings
    }
    previous = undefined
    void focus('edit-toggle')
  }

  function reread(changes: CsvOptions) {
    settings = Object.keys(changes).length ? { ...settings, ...changes } : {}
    fields = { ...defaults }
  }

  function answer(value: string) {
    if (!question) return
    const key = question.key
    fields = { ...fields, [key]: value }
    if (key === 'date') fields.format = dateFormatFor(value).suggested ?? ''
    if (key === 'decimal' && suggestions.decimalSeparator.candidates.length === 1)
      fields.thousands = value === ',' ? '.' : ','
    fields = checkSign(fields)
    void focus(question || !valid ? 'csv-question' : 'origin-heading')
  }

  async function confirm() {
    if (!ready) return
    if (editing) { finishEdit(); return }
    warning = ''
    saving = true
    try {
      // Uma mudança explícita de codificação pode revelar um formato nativo.
      if (nativeReady) {
        await onnative(new File([decodeCsv(bytes, csv.encoding)], file.name, { type: 'text/csv' }))
      } else if (origin && mapping.template) {
        const info = await financeStore.importGeneric(file, { ...mapping.template, bankName: origin.institution.name }, origin, sheet)
        const n = info.newCount
        const linked = info.duplicateCount ? ' · ' + info.duplicateCount + ' já existentes' : ''
        onnext((n === 1 ? '1 novo lançamento' : n + ' novos lançamentos') + linked)
      }
    } catch (e) {
      warning = e instanceof Error ? e.message : 'Não foi possível importar o arquivo.'
      void focus('import-warning')
    } finally {
      saving = false
    }
  }
</script>

<svelte:window onkeydown={e => {
  if (editing && !busy && !e.defaultPrevented && e.key === 'Escape' && heading?.getClientRects().length) {
    e.preventDefault()
    finishEdit(true)
  }
}} />

<div class="page-head">
  <div>
    <h1 class="page-title" bind:this={heading} tabindex="-1">Importar extratos</h1>
    <div class="page-sub">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6M8 12h8M8 16h8"/></svg>
      <span title={file.name}>{file.name}</span>
      {#if remaining}<span>+{remaining} na fila</span>{/if}
    </div>
  </div>
  <button type="button" onclick={onreplace} disabled={busy || saving}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h17m-4-4 4 4-4 4M21 17H4m4 4-4-4 4-4"/></svg>
    Trocar arquivo
  </button>
</div>

<div class="workspace">
  <section class="panel config" aria-label="Configurar extrato" inert={saving || busy}>
    {#if sheet}
      <p class="sheet">Aba <strong>{sheet.name}</strong>{#if editing} · Cabeçalho na linha {(csv.headerRowIndex ?? 0)+1}{/if}</p>
      {#if switchSheet}<button type="button" class="link" onclick={switchSheet}>Trocar aba</button>{/if}
    {/if}
    {#if editing}
      <EditorColunas {csv} bind:fields initial={defaults} {locked} {reread}
        suggestFormat={column => dateFormatFor(column).suggested ?? ''} close={() => finishEdit(true)} />
      {#if summary}
        <details class="breakdown">
          <summary>Como identificamos seu extrato</summary>
          <table>
            <thead><tr><th scope="col">No arquivo</th><th scope="col">No Lastros</th><th scope="col">Exemplo</th></tr></thead>
            <tbody>
              {#each summary.mapped as row}
                <tr>
                  <td>{row.header} {row.suffix ?? ''}</td>
                  <td><span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16m-6-6 6 6-6 6"/></svg>{row.label}</span></td>
                  <td class:mono={row.direction} class:incoming={row.direction === 'in'} class:outgoing={row.direction === 'out'}>{row.sample}</td>
                </tr>
              {/each}
            </tbody>
          </table>
          {#if summary.other.length}
            <details>
              <summary>{summary.other.length} {summary.other.length === 1 ? 'coluna' : 'colunas'} fora da prévia</summary>
              <p>{summary.other.join(' · ')}</p><p>Esses campos não aparecem na lista de transações.</p>
            </details>
          {/if}
        </details>
      {/if}
    {:else}
      {#if locked}
        <h2>{isNative ? detected.sourceType === 'inter' ? 'Inter' : 'Nubank' : 'Leitura do arquivo'}</h2>
        {#if detected.suspectedNative}
          <p>O cabeçalho parece ser do {detected.suspectedNative === 'inter' ? 'Inter' : 'Nubank'}, mas está incompleto. Confira as colunas ou exporte o extrato de novo.</p>
        {:else if nativeReady}
          <p>Formato reconhecido. Confira o arquivo original antes de importar.</p>
        {:else}
          <p>Confira a leitura do arquivo ou selecione outro extrato.</p>
        {/if}
      {:else}
        {#if !valid}
          <div class="summary" aria-live="polite">
            {#if question}
              <h2 id="csv-question" tabindex="-1">{question.title}</h2>
              {#if question.tip}<p>{question.tip}</p>{/if}
              {#each question.options as [value, title, detail]}
                <button type="button" class="choice" onclick={() => answer(value)}>
                  <span><b>{title}</b><small>{detail}</small></span>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
                </button>
              {/each}
            {:else if dateFormat.issue}
              <h2 id="csv-question" tabindex="-1">Confira as datas</h2>
              <p class="warn">{dateFormat.issue.message}</p>
            {:else if suggestions.mappingIssue && !result}
              {@const issue = suggestions.mappingIssue}
              <h2 id="csv-question" tabindex="-1">{issue.code === 'currency' ? 'Confira a moeda' : issue.code === 'amount' ? 'Confira os valores' : 'Confira as entradas e saídas'}</h2>
              <p class="warn">{#if issue.line}Linha {issue.line}{issue.column ? ' · ' + issue.column : ''} — {/if}{issue.message}</p>
              {#if issue.code === 'direction'}
                <p>Confira os sinais e as colunas no arquivo original antes de ajustar a leitura.</p>
              {/if}
            {:else}
              <h2 id="csv-question" tabindex="-1">{result?.errors.length ? 'Confira o arquivo' : 'Identificação incompleta'}</h2>
              <p>{result?.errors.length ? 'Corrija as linhas indicadas na prévia ou revise a identificação.' : mapping.messages[0]}</p>
            {/if}
          </div>
        {/if}
        {#if !question}
          <h2 id="origin-heading" tabindex="-1">Conta de origem</h2>
          <div class="fields">
            <div>
              {#if institutions.length}
                <label>Banco
                  <select value={bank} onchange={e => selectBank(e.currentTarget.value)}>
                    <option value="">Escolher banco</option>
                    {#each institutions as i}<option value={i.id}>{i.name}</option>{/each}
                    <option value="new">+ Outro banco</option>
                  </select>
                </label>
              {/if}
              {#if bank === 'new'}
                <label>Nome do banco<input maxlength="48" autocomplete="off" placeholder="Ex. Bradesco" bind:value={bankName} oninput={() => warning = ''} /></label>
              {/if}
            </div>
            <div>
              {#if bank !== 'new' && (!bank || available.length)}
                <label>Conta
                  <select value={account} disabled={!bank} onchange={e => {
                    account = e.currentTarget.value
                    accountName = ''
                    fields.trusted = false
                    warning = ''
                  }}>
                    <option value="">Escolher conta</option>
                    {#each available as a}<option value={a.id}>{a.name}</option>{/each}
                    <option value="new">+ Nova conta</option>
                  </select>
                </label>
              {/if}
              {#if account === 'new'}
                <label>Nome da conta<input maxlength="48" autocomplete="off" placeholder="Ex. Principal" bind:value={accountName} oninput={() => warning = ''} /></label>
              {/if}
            </div>
          </div>
          {#if duplicate}
            <p class="warn" role="status">{duplicate}</p>
          {:else if account === 'new' && !accountName}
            <p>Basta um apelido para a conta.</p>
          {:else if account !== 'new' && !origin}
            <p class="warn">Escolha o banco e a conta deste extrato.</p>
          {/if}
        {/if}
      {/if}
      <button type="button" id="edit-toggle" class="link" onclick={edit}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.7 6.3l4 4M4 20l4.7-1 11-11a2.83 2.83 0 0 0-4-4l-11 11z"/></svg>
        {locked ? 'Ajustar leitura' : 'Revisar identificação'}
      </button>
    {/if}
  </section>

  <PreviaExtrato {csv} {result} dateIssue={locked ? undefined : dateFormat.issue}
    messages={locked ? [] : mapping.messages} {editing} pendingQuestion={!!question || isNative || !!detected.suspectedNative} />
</div>

{#if warning}
  <p class="error" id="import-warning" tabindex="-1" role="alert">{warning}</p>
{/if}
<div class="checkout">
  <p>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/></svg>
    {editing ? 'Aplicar os ajustes atualiza a prévia. Você ainda vai confirmar a importação.' : 'Os dados ficam salvos apenas neste navegador.'}
  </p>
  <div class="actions">
    <button type="button" class="soft" disabled={busy || saving} onclick={() => editing ? finishEdit(true) : onnext()}>
      {editing || !remaining ? 'Cancelar' : 'Pular arquivo'}
    </button>
    <button type="button" class="primary-btn" disabled={!ready} onclick={confirm}>
      {#if saving}Importando…
      {:else if editing}Aplicar ajustes
      {:else if valid && result}Importar {result.rows.length} {result.rows.length === 1 ? 'lançamento' : 'lançamentos'}
      {:else}Importar extrato{/if}
    </button>
  </div>
</div>

<style>
  .page-head, .page-sub, .checkout, .actions, .checkout p, button { display: flex; align-items: center; gap: 9px }
  .page-head, .checkout { justify-content: space-between; gap: 16px }
  .page-head > div, .page-sub, .fields > div { min-width: 0 }
  .page-sub { gap: 6px }
  .page-sub span:first-of-type { white-space: nowrap; text-overflow: ellipsis; overflow: hidden }
  .page-sub span + span, .page-head button { flex: none }
  h1:focus, h2:focus { outline: none }
  button { font-size: 14px; line-height: 1.3; font-weight: 550; justify-content: center }
  .primary-btn { font-weight: 700; padding-inline: 18px }
  svg { flex: none; width: 17px; height: 17px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round }
  .workspace { display: grid; grid-template-columns: minmax(0,42fr) minmax(0,58fr); gap: 16px; align-items: start; color-scheme: dark }
  .config { padding: 20px 20px 10px }
  h2 { font-size: 17px; font-weight: 650; line-height: 1.35; letter-spacing: -.17px; overflow-wrap: anywhere }
  .fields { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 12px; margin-top: 12px }
  label { display: grid; gap: 6px; color: var(--muted); font-size: 14px }
  label + label { margin-top: 10px }
  .config :global(select), .config :global(input:not([type=checkbox])) {
    min-width: 0; width: 100%; background-color: var(--bg); color: var(--text);
    font-size: 14px; line-height: 1.35; min-height: 44px;
  }
  .config :global(select) {
    appearance: none; cursor: pointer; white-space: nowrap; text-overflow: ellipsis; overflow: hidden;
    background-image: url("data:image/svg+xml,%3Csvg width='16' height='16' viewBox='0 0 24 24' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='m6 9 6 6 6-6' fill='none' stroke='%23a2a7b1' stroke-width='1.9'/%3E%3C/svg%3E");
    background-repeat: no-repeat; background-position: right 10px center; padding-right: 32px
  }
  .sheet { margin: 0 0 10px }
  .summary { margin-bottom: 18px }
  .breakdown { margin-top: 12px; border-top: 1px solid var(--border) }
  p { font-size: 14px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; margin-top: 8px }
  .warn, .link { color: var(--accent) }
  .link, .soft { background: transparent; border: 0 }
  .link { padding: 0; margin-top: 6px }
  .link:hover, .soft:hover { text-decoration: underline; text-underline-offset: 3px }
  .choice { width: 100%; text-align: left; justify-content: space-between; padding: 12px 14px; margin-top: 12px; background: var(--bg); overflow-wrap: anywhere }
  .choice:hover { background: var(--surface2) }
  .choice b { font-weight: 600 }
  .choice small { display: block; font-size: 13px; margin-top: 4px; font-weight: 400 }
  .choice small, .choice svg, details, th { color: var(--muted) }
  table { border-collapse: collapse; table-layout: fixed; width: 100%; margin-top: 14px }
  th, td { text-align: left; padding: 9px 5px 9px 0; line-height: 1.34; overflow-wrap: anywhere; font-size: 14px }
  th { padding-top: 0; font-size: 13px; font-weight: 500 }
  td { height: 44px; border-top: 1px solid var(--border) }
  td:first-child { color: #c5c8d0 }
  tr > :first-child { width: 28% }
  tr > :last-child { width: 34%; text-align: right; padding-right: 0 }
  th:nth-child(2) { padding-left: 23px }
  td span { display: flex; align-items: center; gap: 7px; font-weight: 540 }
  td svg { color: #8e949f; width: 16px; height: 16px }
  td.mono { font-size: 13px; font-weight: 560 }
  .incoming { color: var(--green) }
  .outgoing, .error { color: var(--red) }
  details, details p { font-size: 13px }
  summary { cursor: pointer; padding-block: 11px }
  summary:hover { color: var(--text) }
  .checkout { margin-top: 18px }
  .checkout p { margin: 0; font-size: 13px }
  .actions { flex-shrink: 0 }
  .error { padding: 12px; border: 1px solid #f18b8b56; border-radius: 9px; background: #f18b8b12 }
  @media(max-width: 1000px) {
    .config { padding: 14px 14px 6px }
    td, th, td.mono { font-size: 13px }
    .fields { grid-template-columns: minmax(0,1fr) }
    td svg { display: none }
    th:nth-child(2) { padding-left: 0 }
  }
  @media(max-width: 800px) {
    .workspace { grid-template-columns: minmax(0,1fr); gap: 12px }
    .page-head { gap: 8px }
    .page-head button { padding-inline: 10px; font-size: 13px }
    .page-head button svg { display: none }
    .checkout { flex-direction: column-reverse; align-items: stretch; gap: 14px }
    .checkout p { align-items: flex-start }
    .checkout .primary-btn { flex: 1 }
    .config :global(select), .config :global(input:not([type=checkbox])) { font-size: 16px }
    .fields { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px }
    td, th { padding-block: 8px }
  }
  @media(max-width: 420px) {
    .fields { grid-template-columns: minmax(0,1fr) }
    td, th, td.mono { font-size: 12px }
    h1 { font-size: 19px }
    .actions button { font-size: 13px; padding-inline: 8px }
    .page-head { flex-wrap: wrap }
    tr > :first-child { width: 31% }
    tr > :last-child { width: 36% }
  }
</style>
