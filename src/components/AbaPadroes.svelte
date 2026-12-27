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
    return m && y ? `${m}/${y}` : ym
  }
</script>

{#snippet rankRows(items: PatternRankItem[], max: bigint, emptyMsg: string, colorVar: string)}
  {#if items.length === 0}
    <p class="pad-empty">{emptyMsg}</p>
  {:else}
    {#each items as item, i (item.key)}
      <div class="pad-row">
        <span class="pad-rank">#{i + 1}</span>
        <span class="pad-nome" title={item.label}>{item.label}</span>
        <span class="pad-n">{item.count}x</span>
        <div class="bar-track">
          <div class="bar-fill" style="width:{barPct(item.amountUnits, max)}%;background:{colorVar}"></div>
        </div>
        <span class="pad-vol" style="color:{colorVar}">{formatMoney(item.amountUnits, 'BRL')}</span>
      </div>
    {/each}
  {/if}
{/snippet}

{#if transactions.length === 0}
  <div class="empty-state">
    <div class="empty-icon">📊</div>
    <div class="empty-title">Nenhum extrato carregado</div>
    <div class="empty-sub">
      Carregue seus extratos para identificar<br>
      padroes, rankings e observacoes automaticas.
    </div>
    <button type="button" class="empty-btn" onclick={ongoUpload}>
      Adicionar extratos
    </button>
  </div>
{:else}
  <div class="padroes-grid">
    <div class="pad-card">
      <div class="pad-title">Maiores destinos de saida (terceiros)</div>
      {@render rankRows(insights.topExpenseClusters, maxExpense, 'Nenhuma saida para terceiros registrada.', 'var(--red)')}
    </div>

    <div class="pad-card">
      <div class="pad-title">Saidas recorrentes (2+ lancamentos)</div>
      {@render rankRows(insights.recurringExpenses, maxRecurring, 'Nenhuma saida recorrente identificada.', 'var(--accent)')}
    </div>

    <div class="pad-card">
      <div class="pad-title">Principais origens de entrada (terceiros)</div>
      {@render rankRows(insights.topIncomeClusters, maxIncome, 'Nenhuma entrada de terceiros registrada.', 'var(--green)')}
    </div>

    <div class="pad-card">
      <div class="pad-title">Fluxo mensal (terceiros)</div>
      {#if insights.monthlyCashflow.length === 0}
        <p class="pad-empty">Nenhum lancamento de terceiros para consolidacao mensal.</p>
      {:else}
        {#each insights.monthlyCashflow as mes (mes.month)}
          <div class="pad-row">
            <span class="pad-rank">{fmtMonth(mes.month)}</span>
            <span class="pad-n">{mes.transactionCount}x</span>
            <div class="bar-track">
              <div class="bar-fill" style="width:{barPct(mes.outgoingUnits, maxMonthFlow)}%;background:var(--red)"></div>
            </div>
            <span class="pad-flow val-green">+{formatMoney(mes.incomingUnits, 'BRL')}</span>
            <span class="pad-flow val-red">-{formatMoney(mes.outgoingUnits, 'BRL')}</span>
          </div>
        {/each}
      {/if}
    </div>
  </div>

  <div class="obs-card">
    <div class="pad-title">Observacoes baseadas nos lancamentos</div>
    {#if insights.observations.length === 0}
      <p class="pad-empty">Sem observacoes adicionais para os lancamentos atuais.</p>
    {:else}
      {#each insights.observations as obs (obs.id)}
        <div class="obs-item">
          <div class="obs-titulo">{obs.title}</div>
          <p class="obs-texto">{obs.description}</p>
        </div>
      {/each}
    {/if}
  </div>
{/if}

<style>
  .padroes-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(420px, 1fr));
    gap: 18px;
    margin-bottom: 20px;
  }
  .pad-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 18px;
  }
  .pad-title {
    font-size: 11px;
    font-family: 'IBM Plex Mono', monospace;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: .8px;
    margin-bottom: 14px;
  }
  .pad-empty {
    font-size: 12.5px;
    color: var(--muted);
  }
  .pad-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 9px;
  }
  .pad-row:last-child { margin-bottom: 0; }
  .pad-rank {
    font-family: 'IBM Plex Mono', monospace;
    font-size: 11px;
    color: var(--muted);
    min-width: 34px;
    flex-shrink: 0;
  }
  .pad-nome {
    flex: 1;
    font-size: 12.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pad-n {
    font-family: 'IBM Plex Mono', monospace;
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
  }
  .pad-vol {
    font-family: 'IBM Plex Mono', monospace;
    font-size: 11px;
    color: var(--accent);
    white-space: nowrap;
    min-width: 105px;
    text-align: right;
  }
  .pad-flow {
    font-family: 'IBM Plex Mono', monospace;
    font-size: 11px;
    white-space: nowrap;
    min-width: 96px;
    text-align: right;
  }
  .val-green { color: var(--green); }
  .val-red   { color: var(--red); }

  .bar-track {
    height: 4px;
    border-radius: 2px;
    background: var(--border);
    flex-shrink: 0;
    width: 70px;
  }
  .bar-fill {
    height: 4px;
    border-radius: 2px;
    background: var(--accent);
  }

  .obs-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 20px;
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
    font-size: 11px;
    font-family: 'IBM Plex Mono', monospace;
    color: var(--accent);
    text-transform: uppercase;
    letter-spacing: .6px;
    margin-bottom: 5px;
  }
  .obs-texto {
    font-size: 13px;
    color: var(--muted);
    line-height: 1.7;
  }
</style>
