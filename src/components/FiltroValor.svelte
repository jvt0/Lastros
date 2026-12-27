<script lang="ts">
  import PopoverFiltro from './PopoverFiltro.svelte'
  import {
    formatTransactionCents, parseTransactionAmount, resolveTransactionValueFilter,
    type TransactionValueFilter, type TransactionValueMode,
  } from '../analytics/transactionFilters'
  import CampoMonetario from './CampoMonetario.svelte'

  interface Props {
    id: string
    value: TransactionValueFilter | null
    onapply: (value: TransactionValueFilter | null) => void
  }

  const { id, value, onapply }: Props = $props()
  const modeLabels = { minimum: 'A partir de', maximum: 'Até', exact: 'Valor exato', range: 'Entre' }

  let mode = $state<TransactionValueMode>('minimum')
  let amount = $state('')
  let upper = $state('')
  const pending = $derived(resolveTransactionValueFilter(mode, amount, upper))
  const lowerCents = $derived(parseTransactionAmount(amount))
  const upperCents = $derived(parseTransactionAmount(upper))
  const inverted = $derived(mode === 'range' && lowerCents !== null && upperCents !== null && lowerCents > upperCents)
  const summary = $derived.by(() => {
    if (!value) return 'Valor (R$)'
    const amount = formatTransactionCents(value.cents)
    switch (value.mode) {
      case 'minimum': return `≥ ${amount}`
      case 'maximum': return `≤ ${amount}`
      case 'exact': return `= ${amount}`
      case 'range': return `${amount} – ${formatTransactionCents(value.upperCents)}`
    }
  })

  function resetDraft(applied: TransactionValueFilter | null) {
    mode = applied?.mode ?? 'minimum'
    amount = applied ? formatTransactionCents(applied.cents) : ''
    upper = applied?.mode === 'range' ? formatTransactionCents(applied.upperCents) : ''
  }
</script>

<PopoverFiltro
  {id}
  {summary}
  title={value ? summary : undefined}
  accessibleLabel={value ? `Valor (R$), ${modeLabels[value.mode]} ${summary}` : 'Valor (R$)'}
  dialogLabel="Filtro de valor"
  active={value !== null}
  valid={pending !== undefined}
  onopen={() => resetDraft(value)}
  onclear={() => resetDraft(null)}
  onapply={() => { if (pending !== undefined) onapply(pending) }}
>
  <div>
    <label for={`${id}-mode`}>Modalidade</label>
    <select id={`${id}-mode`} bind:value={mode}>
      {#each Object.entries(modeLabels) as [key, label] (key)}
        <option value={key}>{label}</option>
      {/each}
    </select>
  </div>
  <div>
    <CampoMonetario id={`${id}-amount`} label={mode === 'range' ? 'Valor inicial' : 'Valor'} value={amount} onchange={(text) => { amount = text }} />
  </div>
  {#if mode === 'range'}
    <div>
      <CampoMonetario id={`${id}-upper`} label="Valor final" value={upper} onchange={(text) => { upper = text }} />
    </div>
  {/if}
  {#if inverted}
    <p role="status">O valor final deve ser igual ou maior que o inicial.</p>
  {/if}
</PopoverFiltro>
