<script lang="ts">
  import { documentColumn } from '../importers/xlsx'
  import type { CsvInspection, CsvOptions } from '../importers/csv.inspection'
  import { compatible, type Column, type Fields } from './csvDraft'

  interface Props {
    csv: CsvInspection
    fields: Fields
    initial: Fields
    locked: boolean
    reread: (settings: CsvOptions) => void
    suggestFormat: (column: string) => Fields['format']
    close: () => void
  }
  let { csv, fields = $bindable(), initial, locked, reread, suggestFormat, close }: Props = $props()
  let expanded = $state(false)
  const single = $derived(fields.mode === 'single')

  function changeColumn(key: Column, value: string) {
    fields[key] = value
    if (key === 'amount') fields.sign = ''
    if (key === 'date') fields.format = suggestFormat(value)
    if (key === 'id') fields.trusted = false
    if (key === 'credit' || key === 'debit' || key === 'amount') {
      // Uma coluna diferente pode usar outros separadores.
      fields.decimal = ''
      fields.thousands = ''
    }
  }
  function mode(value: Fields['mode']) {
    if (fields.mode === value) return
    fields.mode = value
    fields.sign = ''
    fields.decimal = ''
    fields.thousands = ''
  }
</script>

{#snippet column(key: Column, label: string, optional = false)}
  <label class:pending={!optional && !fields[key]}>
    <span>{label}</span>
    <select id={key} value={fields[key]} onchange={e => changeColumn(key, e.currentTarget.value)}>
      <option value="">{optional ? 'Não usar' : 'Selecionar'}</option>
      {#each csv.headers.filter(h => compatible(h, key) && !((csv.sheetName || initial.extractDetails) && documentColumn(h))) as header}
        <option value={header}>{header}</option>
      {/each}
    </select>
  </label>
{/snippet}

<div class="head">
  <h2 id="edit-head" tabindex="-1">Editar identificação</h2>
  <button type="button" class="link close" aria-label="Cancelar edição" onclick={close}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
  </button>
</div>
<p>Escolha de qual coluna vem cada informação. Confira o resultado na prévia.</p>
{#if !locked}
  <div class="mapping">
    {@render column('date', 'Data')}
    <label class:pending={!fields.format} class="wide">
      <span>Formato da data</span>
      <select id="dates" bind:value={fields.format}>
        <option value="">Escolher formato</option>
        <option value="dd/MM/yyyy">Dia / mês / ano</option>
        <option value="MM/dd/yyyy">Mês / dia / ano</option>
        <option value="yyyy-MM-dd">Ano – mês – dia</option>
      </select>
    </label>
    {@render column('desc', 'Descrição')}
    <div class="field wide">
      <span id="values-title">Valores</span>
      <div class="seg" role="group" aria-labelledby="values-title">
        <button type="button" aria-pressed={single} onclick={() => mode('single')}>Valor único</button>
        <button type="button" aria-pressed={!single} onclick={() => mode('split')}>Crédito e débito</button>
      </div>
    </div>
    {#if single}
      {@render column('amount', 'Valor')}
      <label class:pending={!fields.sign} class="wide">
        <span>Valores negativos</span>
        <select id="sign" bind:value={fields.sign}>
          <option value="">Escolher direção</option>
          <option value="expense">São saídas</option>
          <option value="income">São entradas</option>
        </select>
      </label>
    {:else}
      {@render column('credit', 'Entradas')}
      {@render column('debit', 'Saídas')}
    {/if}
    <label class:pending={!fields.decimal}>
      <span>Separador decimal</span>
      <select id="decimal" bind:value={fields.decimal} onchange={e => {
        if (e.currentTarget.value === fields.thousands) fields.thousands = ''
      }}>
        <option value="">Selecionar</option>
        <option value=",">Vírgula (12,34)</option>
        <option value=".">Ponto (12.34)</option>
      </select>
    </label>
    {@render column('who', 'Pessoa ou empresa', true)}
    {#if initial.extractDetails && !fields.who && fields.desc === initial.desc}
      <label class="trust"><input type="checkbox" bind:checked={fields.extractDetails} /> Identificar pessoas e empresas nos detalhes</label>
    {/if}
    <button type="button" class="link" onclick={() => fields = { ...initial }}>Restaurar sugestões</button>
  </div>
{/if}
<details open={locked || expanded} ontoggle={e => expanded = e.currentTarget.open}>
  <summary>
    <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0"/></svg>
    Opções avançadas
    <svg class="arrow" aria-hidden="true" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>
  </summary>
  <div class="mapping">
    {#if !csv.sheetName}
    <label>
      <span>Codificação</span>
      <select id="encoding" value={csv.encoding} onchange={e => reread({ encoding: e.currentTarget.value === 'windows-1252' ? 'windows-1252' : 'utf-8' })}>
        <option value="utf-8">UTF-8</option>
        <option value="windows-1252">Windows-1252</option>
      </select>
    </label>
    <label>
      <span>Separador de colunas</span>
      <select id="delimiter" value={csv.delimiter ?? ''} onchange={e => reread({ delimiter: (e.currentTarget.value || undefined) as CsvOptions['delimiter'] })}>
        <option value="">Detectar</option>
        <option value=";">Ponto e vírgula</option>
        <option value=",">Vírgula</option>
        <option value={'\t'}>Tabulação</option>
      </select>
    </label>
    {/if}
    <label>
      <span>Linha dos títulos</span>
      <input id="headerLine" type="number" inputmode="numeric" min="1" step="1" value={(csv.headerRowIndex ?? 0) + 1}
        onchange={e => {
          const line = e.currentTarget.valueAsNumber
          if (Number.isSafeInteger(line) && line >= 1) reread({ headerRowIndex: line - 1 })
          else e.currentTarget.value = String((csv.headerRowIndex ?? 0) + 1)
        }} />
    </label>
    {#if !locked}
      <label>
        <span>Milhares</span>
        <select id="thousands" bind:value={fields.thousands}>
          <option value="">Nenhum</option>
          {#if fields.decimal !== '.'}<option value=".">Ponto (1.234)</option>{/if}
          {#if fields.decimal !== ','}<option value=",">Vírgula (1,234)</option>{/if}
        </select>
      </label>
      {@render column('id', 'ID bancário', true)}
      {#if fields.id}
        <label class="trust"><input type="checkbox" bind:checked={fields.trusted} />O banco usa um código único para cada lançamento e o mantém nos próximos extratos desta conta.</label>
      {:else}
        <p>Use o ID apenas se o banco atribuir um código único e estável a cada lançamento.</p>
      {/if}
    {/if}
    <button type="button" class="link" onclick={() => reread({})}>Detectar novamente</button>
  </div>
</details>

<style>
  .head, summary, .trust { display: flex; align-items: center; gap: 10px }
  .head { justify-content: space-between }
  .head h2 { font-size: 17px; font-weight: 650; outline: none }
  p { color: var(--muted); font-size: 14px; margin: 3px 0 12px }
  .mapping { display: grid; gap: 10px; min-width: 0 }
  .head + p, details { border-bottom: 1px solid var(--border); padding-bottom: 14px }
  details { border-top: 1px solid var(--border); margin-top: 10px; border-bottom: none; padding: 4px 0 }
  summary { min-height: 44px; list-style: none; color: var(--muted); cursor: pointer; font-size: 14px }
  summary::-webkit-details-marker { display: none }
  summary:hover, details[open] summary { color: var(--text) }
  .arrow { margin-left: auto }
  details[open] .arrow { transform: rotate(180deg) }
  svg { width: 18px; height: 18px; stroke: currentColor; fill: none; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round }
  .mapping > label:not(.trust), .field { display: grid; grid-template-columns: minmax(0,34fr) minmax(0,66fr); align-items: center; gap: 12px; min-width: 0; font-size: 14px }
  .pending { color: var(--accent) }
  .pending select { border-color: #a58b3d }
  .trust { align-items: flex-start; font-size: 14px; cursor:pointer }
  .trust input { width: 18px; height: 18px; min-height: 0; margin-top: 2px; flex-shrink: 0; accent-color: var(--accent) }
  .link { display: inline-flex; align-items: center; justify-content: center; justify-self: start; background: transparent; padding: 0; color: var(--accent); font-size: 14px; border: 0 }
  .link:hover { text-decoration: underline }
  .close { width: 44px; color: var(--muted); margin-right: -10px }
  .seg { display: grid; grid-template-columns: minmax(0,4fr) minmax(0,6fr); background: var(--bg); border: 1px solid var(--border-input); border-radius: 8px; padding: 3px; gap: 2px }
  .seg button { padding: 5px 3px; border-radius: 5px; min-height: 36px; font-size: 13px; font-weight: 550; color: var(--muted); border: 1px solid transparent; background: none }
  .seg button[aria-pressed=true] { color: var(--accent); background: #302b1d; border-color: var(--border-hero) }
  @media(max-width: 930px) {
    .mapping > label.wide, .field.wide { grid-template-columns: 1fr; gap: 5px }
    .mapping > label:not(.trust) { gap: 7px }
    .seg button { min-height: 44px }
  }
  @media(max-width: 370px) { .mapping > label:not(.trust) { grid-template-columns: 1fr; gap: 5px } }
</style>
