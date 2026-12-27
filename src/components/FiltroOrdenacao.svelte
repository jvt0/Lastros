<script lang="ts">
  import { PERIOD_OPTIONS, resolvePeriodRange } from '../analytics/period'
  import { defaultTransactionOrder, SORT_OPTIONS, type TransactionOrder } from '../analytics/transactionFilters'
  import PopoverFiltro from './PopoverFiltro.svelte'

  interface Props extends TransactionOrder {
    id: string
    onapply: (value: TransactionOrder) => void
  }

  const { id, sort, period, onapply }: Props = $props()
  const defaults = defaultTransactionOrder()
  let draft = $state(defaultTransactionOrder())
  const resolved = $derived(resolvePeriodRange(draft.period))
  const valid = $derived(resolved.status === 'all' || resolved.status === 'active')
</script>

<PopoverFiltro
  {id}
  summary="Ordenar"
  accessibleLabel="Ordenar"
  dialogLabel="Ordenação e período"
  active={sort !== defaults.sort || period.preset !== defaults.period.preset}
  {valid}
  onopen={() => { draft = { sort, period: { ...period } } }}
  onclear={() => { draft = defaultTransactionOrder() }}
  onapply={() => {
    onapply({
      sort: draft.sort,
      period: draft.period.preset === 'custom' ? { ...draft.period } : { preset: draft.period.preset },
    })
  }}
>
  <div>
    <label for={`${id}-order`}>Ordenação</label>
    <select id={`${id}-order`} bind:value={draft.sort}>
      {#each Object.entries(SORT_OPTIONS) as [value, label] (value)}
        <option {value}>{label}</option>
      {/each}
    </select>
  </div>
  <div>
    <label for={`${id}-period`}>Período</label>
    <select id={`${id}-period`} bind:value={draft.period.preset}>
      {#each PERIOD_OPTIONS as { value, label } (value)}
        <option {value}>{label}</option>
      {/each}
    </select>
  </div>
  {#if draft.period.preset === 'custom'}
    <div>
      <label for={`${id}-start`}>Data inicial</label>
      <input id={`${id}-start`} type="date" bind:value={draft.period.customStart} />
    </div>
    <div>
      <label for={`${id}-end`}>Data final</label>
      <input id={`${id}-end`} type="date" bind:value={draft.period.customEnd} />
    </div>
    {#if !valid}
      <p role="status">{resolved.error ?? 'Informe a data inicial e a data final.'}</p>
    {/if}
  {/if}
</PopoverFiltro>
