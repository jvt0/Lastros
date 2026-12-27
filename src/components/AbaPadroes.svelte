<script lang="ts">
  import type { Transaction } from '../domain/types'
  import { buildInsightsAnalytics, type PatternRankItem } from '../analytics/insights'
  import { formatMoney } from '../utils/money'

  interface Props {
    transactions: Transaction[]
    ongoUpload: () => void
  }

  const { transactions, ongoUpload }: Props = $props()

  const insights = $derived(buildInsightsAnalytics(transactions))

  function maxUnits(items: PatternRankItem[]): bigint {
    let max = 0n
    for (const item of items) {
      if (item.amountUnits > max) max = item.amountUnits
    }
    return max
  }

  const maxExpense = $derived(maxUnits(insights.topExpenseClusters))
  const maxRecurring = $derived(maxUnits(insights.recurringExpenses))
  const maxIncome = $derived(maxUnits(insights.topIncomeClusters))
  const maxMonthFlow = $derived.by(() => {
    let max = 0n
    for (const m of insights.monthlyCashflow) {
      const bigger = m.incomingUnits > m.outgoingUnits ? m.incomingUnits : m.outgoingUnits
      if (bigger > max) max = bigger
    }
    return max
  })

  function barPct(part: bigint, max: bigint): number {
    if (max <= 0n || part <= 0n) return 0
    return Math.max(3, Number((part * 100n) / max))
  }

  function fmtMonth(ym: string): string {
    const [y, m] = ym.split('-')
    if (!m || !y) return ym
    const names = [
      'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
      'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
    ]
    const idx = Number(m) - 1
    return names[idx] ? `${names[idx]} ${y}` : `${m}/${y}`
  }
</script>

{#snippet rankPanel(title: string, items: PatternRankItem[], max: bigint, emptyMsg: string, valueClass: string)}
  <div class="panel">
    <h2 class="panel-heading">{title}</h2>
    {#if items.length === 0}
      <p class="pad-empty">{emptyMsg}</p>
    {:else}
      <div class="rank-list">
        {#each items as item, i (item.key)}
          <div class="rank-row">
            <span class="rank-label" title={item.label}>
              <span class="mono rank-idx">#{i + 1}</span>
              <span class="rank-name">{item.label}</span>
              <small class="rank-count">· {item.count}x</small>
            </span>
            <span class="mono rank-amount {valueClass}">{formatMoney(item.amountUnits, 'BRL')}</span>
            <div class="bar-track">
              <i class="bar-fill" style="width:{barPct(item.amountUnits, max)}%"></i>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
{/snippet}

{#if transactions.length === 0}
  <div class="empty-state">
    <svg class="empty-svg" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 7h7l2 2h9v11H3zM12 16v-5m-3 3 3-3 3 3"/>
    </svg>
    <h1 class="empty-title">Nenhum extrato carregado</h1>
    <p class="empty-sub">Importe seus extratos para identificar padrões financeiros, rankings e observações baseadas nos lançamentos.</p>
    <button type="button" class="empty-btn" onclick={ongoUpload}>
      Adicionar extratos
    </button>
  </div>
{:else}
  <section aria-label="Padrões financeiros">
    <div class="page-head">
      <h1 class="page-title">Padrões financeiros</h1>
      <p class="page-sub">Movimentações com terceiros · período importado</p>
    </div>

    <div class="three-grid">
      {@render rankPanel(
        'Maiores destinos de saída',
        insights.topExpenseClusters,
        maxExpense,
        'Nenhuma saída para terceiros registrada.',
        'val-red'
      )}

      {@render rankPanel(
        'Saídas repetidas (2+ lançamentos)',
        insights.recurringExpenses,
        maxRecurring,
        'Nenhuma saída repetida identificada.',
        'val-red'
      )}

      {@render rankPanel(
        'Principais origens de entrada',
        insights.topIncomeClusters,
        maxIncome,
        'Nenhuma entrada de terceiros registrada.',
        'val-green'
      )}
    </div>

    <div class="panel monthly-panel">
      <div class="monthly-head">
        <h2 class="panel-heading" style="margin-bottom:4px">Fluxo mensal (terceiros)</h2>
        <small class="monthly-legend">
          <span class="val-green">■ Entradas</span>
          <span>&nbsp;&nbsp;</span>
          <span class="val-red">■ Saídas</span>
        </small>
      </div>

      {#if insights.monthlyCashflow.length === 0}
        <p class="pad-empty">Nenhum lançamento de terceiros para consolidação mensal.</p>
      {:else}
        <div class="monthly-list">
          {#each insights.monthlyCashflow as mes (mes.month)}
            <div class="month-item">
              <div class="month-top">
                <div class="month-title-group">
                  <strong>{fmtMonth(mes.month)}</strong>
                  <small class="month-tx-count">{mes.transactionCount}x</small>
                </div>
                <div class="month-amounts">
                  <span class="mono val-green">+{formatMoney(mes.incomingUnits, 'BRL')}</span>
                  <span class="mono val-red">−{formatMoney(mes.outgoingUnits, 'BRL')}</span>
                </div>
              </div>
              <div class="month-bar">
                <i class="month-bar-fill fill-green" style="width:{barPct(mes.incomingUnits, maxMonthFlow)}%"></i>
              </div>
              <div class="month-bar">
                <i class="month-bar-fill fill-red" style="width:{barPct(mes.outgoingUnits, maxMonthFlow)}%"></i>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>

    <!--
      Exceção preservada: apresentação visual original dos insights escritos
      (card de observações estruturado com título em destaque mono/accent,
      descrição com espaçamento amplo e divisores horizontais).
    -->
    <div class="obs-card">
      <div class="obs-section-title">Observações baseadas nos lançamentos</div>
      {#if insights.observations.length === 0}
        <p class="pad-empty">Sem observações adicionais para os lançamentos atuais.</p>
      {:else}
        {#each insights.observations as obs (obs.id)}
          <div class="obs-item">
            <div class="obs-titulo">{obs.title}</div>
            <p class="obs-texto">{obs.description}</p>
          </div>
        {/each}
      {/if}
    </div>
  </section>
{/if}

<style>
  .three-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 14px;
    margin-bottom: 18px;
  }

  .panel-heading {
    font-size: 17px;
    font-weight: 650;
    margin-bottom: 12px;
    color: var(--text);
  }

  .pad-empty {
    font-size: 13.5px;
    color: var(--muted);
  }

  /* ── Rankings ── */
  .rank-list {
    display: flex;
    flex-direction: column;
  }

  .rank-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 6px 12px;
    padding: 10px 0;
    border-bottom: 1px solid var(--border);
    align-items: baseline;
  }

  .rank-row:last-child {
    border-bottom: none;
    padding-bottom: 0;
  }

  .rank-label {
    min-width: 0;
    font-size: 14px;
    overflow-wrap: anywhere;
  }

  .rank-idx {
    font-size: 12px;
    color: var(--muted);
    margin-right: 4px;
  }

  .rank-name {
    font-weight: 500;
  }

  .rank-count {
    color: var(--muted);
    font-size: 12px;
    white-space: nowrap;
    margin-left: 3px;
  }

  .rank-amount {
    font-size: 13.5px;
    font-weight: 650;
    white-space: nowrap;
    text-align: right;
  }

  .bar-track {
    grid-column: 1 / -1;
    height: 4px;
    background: var(--border);
    border-radius: 5px;
    overflow: hidden;
  }

  .bar-fill {
    display: block;
    height: 100%;
    background: var(--accent);
    border-radius: 5px;
  }

  /* ── Fluxo mensal ── */
  .monthly-panel {
    margin-bottom: 18px;
  }

  .monthly-head {
    margin-bottom: 14px;
  }

  .monthly-legend {
    font-size: 12.5px;
    color: var(--muted);
  }

  .monthly-list {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }

  .month-item {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .month-top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }

  .month-title-group {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }

  .month-tx-count {
    color: var(--muted);
    font-size: 12px;
    font-family: var(--font-mono);
  }

  .month-amounts {
    display: flex;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
    font-size: 13.5px;
    font-weight: 650;
  }

  .month-bar {
    height: 8px;
    background: var(--border);
    border-radius: 5px;
    overflow: hidden;
  }

  .month-bar-fill {
    display: block;
    height: 100%;
    border-radius: 5px;
  }

  .fill-green {
    background: var(--green);
  }

  .fill-red {
    background: var(--red);
  }

  .val-green {
    color: var(--green);
  }

  .val-red {
    color: var(--red);
  }

  /* ── Insights escritos — apresentação visual original preservada ── */
  .obs-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 20px;
  }

  .obs-section-title {
    font-size: 11px;
    font-family: var(--font-mono);
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: .8px;
    margin-bottom: 16px;
  }

  .obs-item {
    margin-bottom: 16px;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--border);
  }

  .obs-item:last-child {
    border-bottom: none;
    margin-bottom: 0;
    padding-bottom: 0;
  }

  .obs-titulo {
    font-size: 11.5px;
    font-family: var(--font-mono);
    font-weight: 600;
    color: var(--accent);
    text-transform: uppercase;
    letter-spacing: .6px;
    margin-bottom: 5px;
  }

  .obs-texto {
    font-size: 13.5px;
    color: var(--muted);
    line-height: 1.7;
    overflow-wrap: anywhere;
  }

  @media (max-width: 1024px) {
    .three-grid {
      grid-template-columns: 1fr;
    }
  }

  @media (max-width: 760px) {
    .rank-amount {
      font-size: 13px;
    }

    .month-amounts {
      font-size: 13px;
      gap: 10px;
    }

    .obs-card {
      padding: 16px;
    }
  }
</style>
