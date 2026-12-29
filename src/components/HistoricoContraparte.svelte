<script lang="ts">
  import type { Snippet } from 'svelte'
  import { buildCounterpartyHistory, type CounterpartySummary } from '../analytics/counterparties'
  import type { Transaction } from '../domain/types'
  import { formatMoney } from '../utils/money'

  interface Props {
    transactions: Transaction[]
    counterparty: CounterpartySummary
    resumo: Snippet
    actions?: Snippet
  }

  const { transactions, counterparty, resumo, actions }: Props = $props()
  let open = $state(false)
  const history = $derived(buildCounterpartyHistory(transactions, counterparty.key))
  function preserveSelection(event: MouseEvent & { currentTarget: HTMLElement }) {
    if (event.detail === 0) return
    if (event.target instanceof Element && event.target.closest('a, button, input, select, textarea, label')) return

    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(event.currentTarget)) {
      event.preventDefault()
    }
  }
</script>

{#snippet amounts(total: bigint, average: bigint | null)}
  {#if average === null}
    <span class="no-records" title="Sem lançamentos registrados">—</span>
  {:else}
    <span class="money">{formatMoney(total, 'BRL')}</span>
    <small>Média <span class="money">{formatMoney(average, 'BRL')}</span></small>
  {/if}
{/snippet}

<details bind:open>
  <summary
    aria-label={`Histórico mensal de ${counterparty.displayName}`}
    aria-expanded={open}
    onclick={preserveSelection}
  >
    <span class="summary-content">{@render resumo()}</span>
    <span class="chevron" aria-hidden="true"></span>
  </summary>
  {#if open}
    {@render actions?.()}
    <h2>Histórico mensal</h2>
    <p>Meses com lançamentos nos extratos importados.</p>
    <table aria-label={`Histórico mensal de ${counterparty.displayName}`}>
      <thead>
        <tr>
          <th scope="col">Mês</th>
          <th scope="col">Entradas</th>
          <th scope="col">Saídas</th>
        </tr>
      </thead>
      <tbody>
        {#each history as month (month.month)}
          <tr>
            <th scope="row">
              <time datetime={month.month}>{month.month.slice(5)}/{month.month.slice(0, 4)}</time>
              <small>
                {month.transactionCount.toLocaleString('pt-BR')}
                {month.transactionCount === 1 ? 'lançamento' : 'lançamentos'}
              </small>
            </th>
            <td class="incoming">{@render amounts(month.receivedUnits, month.averageIncomingUnits)}</td>
            <td class="outgoing">{@render amounts(month.sentUnits, month.averageOutgoingUnits)}</td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}
</details>

<style>
  summary {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 8px;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    list-style: none;
    cursor: pointer;
    border-radius: 4px;
    user-select: text;
  }

  summary::-webkit-details-marker {
    display: none;
  }

  .chevron {
    width: 7px;
    height: 7px;
    border: solid var(--muted);
    border-width: 0 1px 1px 0;
    transform: translateY(-2px) rotate(45deg);
  }

  summary:hover .chevron {
    border-color: var(--text);
  }

  details[open] .chevron {
    transform: translateY(2px) rotate(225deg);
  }

  h2 {
    margin-top: 10px;
    font-size: 13px;
    font-weight: 600;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    text-align: left;
    font-size: 13px;
  }

  th,
  td {
    padding: 4px 0 4px 8px;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
    overflow-wrap: anywhere;
  }

  th:first-child {
    padding-left: 0;
  }

  th:not(:first-child),
  td {
    text-align: right;
  }

  tbody tr:last-child > * {
    border-bottom: 0;
  }

  p,
  thead th,
  small,
  .no-records {
    color: var(--muted);
    font-size: 12px;
  }

  small {
    display: block;
    font-weight: 400;
  }

  .incoming {
    color: var(--green);
  }

  .outgoing {
    color: var(--red);
  }
</style>
