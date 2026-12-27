<script lang="ts">
  import type { Transaction } from '../domain/types'
  import { buildInsightsAnalytics, type PatternRankItem } from '../analytics/insights'
  import { buildSummaryAnalytics } from '../analytics/summary'
  import {
    PERIOD_OPTIONS,
    filterTransactionsByPeriod,
    formatBrPeriodRange,
    resolvePeriodRange,
    type PeriodPreset,
  } from '../analytics/period'
  import { formatMoney } from '../utils/money'

  interface Props {
    transactions: Transaction[]
    ongoUpload: () => void
  }

  const { transactions, ongoUpload }: Props = $props()

  let periodPreset = $state<PeriodPreset>('all')
  let customStart = $state('')
  let customEnd = $state('')

  function resetToAllPeriod() {
    periodPreset = 'all'
    customStart = ''
    customEnd = ''
  }

  const baseSummary = $derived(buildSummaryAnalytics(transactions))

  const resolvedPeriod = $derived(
    resolvePeriodRange({
      preset: periodPreset,
      customStart,
      customEnd,
    })
  )

  const filteredTransactions = $derived(
    filterTransactionsByPeriod(transactions, resolvedPeriod)
  )

  const periodSummary = $derived(buildSummaryAnalytics(filteredTransactions))
  const insights = $derived(buildInsightsAnalytics(filteredTransactions))

  const isFiltered = $derived(periodPreset !== 'all')

  const activeRangeText = $derived.by(() => {
    if (resolvedPeriod.status === 'all') {
      if (baseSummary.firstDate && baseSummary.lastDate) {
        return formatBrPeriodRange(baseSummary.firstDate, baseSummary.lastDate)
      }
      return 'Todo o período importado'
    }

    if (resolvedPeriod.status === 'active' && resolvedPeriod.startDate && resolvedPeriod.endDate) {
      return formatBrPeriodRange(resolvedPeriod.startDate, resolvedPeriod.endDate)
    }

    if (resolvedPeriod.status === 'invalid_custom') {
      return 'Intervalo inválido'
    }

    return 'Aguardando datas inicial e final'
  })

  const pageSubtitle = $derived.by(() => {
    const txLabel = `${periodSummary.totalCount.toLocaleString('pt-BR')} ${periodSummary.totalCount === 1 ? 'lançamento' : 'lançamentos'}`
    if (resolvedPeriod.status === 'all') {
      return `Movimentações com terceiros · Todo o período (${activeRangeText}) · ${txLabel}`
    }
    if (resolvedPeriod.status === 'active') {
      return `Movimentações com terceiros · ${resolvedPeriod.label} (${activeRangeText}) · ${txLabel}`
    }
    return `Movimentações com terceiros · ${resolvedPeriod.label} · ${activeRangeText}`
  })

  function fmtNet(net: bigint): string {
    const abs = net >= 0n ? net : -net
    const sign = net < 0n ? '−' : net > 0n ? '+' : ''
    return `${sign}${formatMoney(abs, 'BRL')}`
  }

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

{#snippet periodControls(prefix: string)}
  <div class="tools">
    <div class="field-group preset-group">
      <label class="field-label" for="{prefix}-pad-period">Período</label>
      <select
        id="{prefix}-pad-period"
        aria-label="Período de análise"
        bind:value={periodPreset}
      >
        {#each PERIOD_OPTIONS as opt (opt.value)}
          <option value={opt.value}>{opt.label}</option>
        {/each}
      </select>
    </div>

    {#if periodPreset === 'custom'}
      <div class="field-group date-group">
        <label class="field-label" for="{prefix}-pad-start">Data inicial</label>
        <input
          id="{prefix}-pad-start"
          type="date"
          aria-label="Data inicial"
          bind:value={customStart}
          min={baseSummary.firstDate ?? undefined}
          max={customEnd || undefined}
        />
      </div>

      <div class="field-group date-group">
        <label class="field-label" for="{prefix}-pad-end">Data final</label>
        <input
          id="{prefix}-pad-end"
          type="date"
          aria-label="Data final"
          bind:value={customEnd}
          min={customStart || (baseSummary.firstDate ?? undefined)}
        />
      </div>
    {/if}

    {#if isFiltered}
      <div class="field-actions">
        <button type="button" class="clear-btn" onclick={resetToAllPeriod}>
          Ver todo o período
        </button>
      </div>
    {/if}
  </div>
{/snippet}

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
      <p class="page-sub">{pageSubtitle}</p>
    </div>

    <!-- Filtro de período Desktop -->
    <div class="panel desktop-only filters-panel">
      {@render periodControls('desk')}
    </div>

    <!-- Filtro de período Mobile -->
    <details class="panel mobile-only mobile-filters" open={periodPreset === 'custom'}>
      <summary class="mobile-filters-summary">
        <span class="mobile-summary-label">
          <span>Período: <strong>{resolvedPeriod.label}</strong></span>
          {#if isFiltered}
            <span class="badge b-own">Filtro ativo</span>
          {/if}
        </span>
        <span class="chevron" aria-hidden="true">⌄</span>
      </summary>
      <div class="mobile-filters-body">
        {@render periodControls('mob')}
      </div>
    </details>

    <!-- Barra de intervalo ativo -->
    <div class="period-status-bar" aria-live="polite">
      <div class="period-status-main">
        <span class="period-status-label">Intervalo ativo:</span>
        <strong class="mono period-status-range">{activeRangeText}</strong>
        {#if isFiltered && resolvedPeriod.status === 'active'}
          <span class="badge b-own">{resolvedPeriod.label}</span>
        {/if}
      </div>

      {#if isFiltered}
        <button type="button" class="quick-reset-link mobile-only-inline" onclick={resetToAllPeriod}>
          Ver todo o período
        </button>
      {/if}
    </div>

    {#if resolvedPeriod.status === 'invalid_custom'}
      <div class="period-alert period-alert-err" role="alert">
        <div class="period-alert-body">
          <strong class="period-alert-title">Intervalo personalizado inválido</strong>
          <p class="period-alert-text">{resolvedPeriod.error}</p>
        </div>
        <button type="button" class="clear-btn" onclick={resetToAllPeriod}>
          Ver todo o período
        </button>
      </div>

    {:else if resolvedPeriod.status === 'incomplete_custom'}
      <div class="empty-state period-empty">
        <h2 class="empty-title">Defina o intervalo personalizado</h2>
        <p class="empty-sub">
          {resolvedPeriod.error ?? 'Selecione a data inicial e a data final acima para analisar um recorte específico dos lançamentos.'}
        </p>
        <button type="button" class="clear-btn" onclick={resetToAllPeriod}>
          Ver todo o período
        </button>
      </div>

    {:else if filteredTransactions.length === 0}
      <div class="empty-state period-empty">
        <h2 class="empty-title">Nenhuma movimentação no período</h2>
        <p class="empty-sub">
          Não há lançamentos registrados entre <strong class="mono">{activeRangeText}</strong>.
          {#if baseSummary.firstDate && baseSummary.lastDate}
            Os extratos carregados cobrem de <span class="mono">{formatBrPeriodRange(baseSummary.firstDate, baseSummary.lastDate)}</span>.
          {/if}
        </p>
        <button type="button" class="empty-btn" onclick={resetToAllPeriod}>
          Ver todo o período
        </button>
      </div>

    {:else}
      <!-- Indicadores do período selecionado -->
      <div class="kpi-grid" aria-label="Indicadores do período">
        <div class="panel kpi-card kpi-hero">
          <small class="kpi-label">Saldo líquido (terceiros)</small>
          <div
            class="money kpi-value"
            class:val-green={periodSummary.externalNetUnits > 0n}
            class:val-red={periodSummary.externalNetUnits < 0n}
          >
            {fmtNet(periodSummary.externalNetUnits)}
          </div>
        </div>

        <div class="panel kpi-card">
          <small class="kpi-label">Entradas (terceiros)</small>
          <div class="money kpi-value val-green">{formatMoney(periodSummary.externalIncomingUnits, 'BRL')}</div>
        </div>

        <div class="panel kpi-card">
          <small class="kpi-label">Saídas (terceiros)</small>
          <div class="money kpi-value val-red">{formatMoney(periodSummary.externalOutgoingUnits, 'BRL')}</div>
        </div>

        <div class="panel kpi-card">
          <small class="kpi-label">Lançamentos no período</small>
          <div class="mono kpi-value">{periodSummary.totalCount.toLocaleString('pt-BR')}</div>
          <small class="kpi-sub">
            {periodSummary.thirdPartyCount.toLocaleString('pt-BR')} terceiros
            {#if periodSummary.ownTransferCount > 0}
              · {periodSummary.ownTransferCount.toLocaleString('pt-BR')} {periodSummary.ownTransferCount === 1 ? 'própria' : 'próprias'}
            {/if}
          </small>
        </div>
      </div>

      <div class="three-grid">
        {@render rankPanel(
          'Maiores destinos de saída',
          insights.topExpenseClusters,
          maxExpense,
          'Nenhuma saída para terceiros registrada no período.',
          'val-red'
        )}

        {@render rankPanel(
          'Saídas repetidas (2+ lançamentos)',
          insights.recurringExpenses,
          maxRecurring,
          'Nenhuma saída repetida identificada no período.',
          'val-red'
        )}

        {@render rankPanel(
          'Principais origens de entrada',
          insights.topIncomeClusters,
          maxIncome,
          'Nenhuma entrada de terceiros registrada no período.',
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
          <p class="pad-empty">Nenhum lançamento de terceiros para consolidação mensal no período.</p>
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
          <p class="pad-empty">Sem observações adicionais para os lançamentos do período.</p>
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
  </section>
{/if}

<style>
  /* ── Controles de Período ── */
  .filters-panel {
    margin-bottom: 12px;
  }

  .tools {
    display: flex;
    align-items: flex-end;
    gap: 12px;
    flex-wrap: wrap;
  }

  .field-group {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }

  .preset-group {
    flex: 1 1 220px;
    max-width: 300px;
  }

  .date-group {
    flex: 0 1 175px;
  }

  .field-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
  }

  .tools input,
  .tools select {
    background: var(--bg);
    font-size: 14px;
    width: 100%;
    color-scheme: dark;
  }

  .field-actions {
    display: flex;
    align-items: center;
    margin-left: auto;
  }

  .clear-btn {
    background: transparent;
    color: var(--accent);
    border-color: rgba(237, 196, 78, 0.38);
    font-size: 13px;
    font-weight: 600;
    padding: 9px 14px;
    white-space: nowrap;
  }

  .clear-btn:hover {
    background: rgba(237, 196, 78, 0.08);
    border-color: var(--accent);
    color: var(--accent);
  }

  /* ── Barra de intervalo ativo ── */
  .period-status-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 16px;
    padding: 0 2px;
    font-size: 13px;
  }

  .period-status-main {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .period-status-label {
    color: var(--muted);
  }

  .period-status-range {
    color: var(--text);
    font-size: 13px;
  }

  .quick-reset-link {
    background: transparent;
    border: 1px solid rgba(237, 196, 78, 0.35);
    color: var(--accent);
    font-size: 12.5px;
    font-weight: 600;
    padding: 6px 12px;
    min-height: 36px;
    border-radius: 7px;
    white-space: nowrap;
  }

  .mobile-only-inline {
    display: none;
  }

  /* ── Alertas e estados do período ── */
  .period-alert {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    flex-wrap: wrap;
    padding: 16px 18px;
    border-radius: 12px;
    margin-bottom: 18px;
  }

  .period-alert-err {
    background: rgba(241, 139, 139, 0.08);
    border: 1px solid rgba(241, 139, 139, 0.35);
  }

  .period-alert-body {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }

  .period-alert-title {
    color: var(--red);
    font-size: 14.5px;
    font-weight: 650;
  }

  .period-alert-text {
    color: var(--text);
    font-size: 13.5px;
  }

  .period-empty {
    margin-bottom: 18px;
  }

  /* ── Indicadores (KPIs) do período ── */
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 14px;
    margin-bottom: 18px;
  }

  .kpi-card {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 6px;
  }

  .kpi-hero {
    border-color: var(--border-hero);
  }

  .kpi-label {
    color: var(--muted);
    font-size: 13px;
    line-height: 1.3;
  }

  .kpi-value {
    font-size: clamp(16px, 1.8vw, 22px);
    font-weight: 700;
    white-space: nowrap;
    line-height: 1.25;
  }

  .kpi-sub {
    font-size: 12px;
    color: var(--muted);
    line-height: 1.3;
  }

  /* ── Grid de Rankings ── */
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

  .mobile-only {
    display: none;
  }

  @media (max-width: 1024px) {
    .three-grid {
      grid-template-columns: 1fr;
    }

    .kpi-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  @media (max-width: 760px) {
    .desktop-only {
      display: none;
    }

    .mobile-only {
      display: block;
    }

    .mobile-only-inline {
      display: inline-flex;
      align-items: center;
    }

    .mobile-filters {
      margin-bottom: 10px;
      padding: 0 14px;
    }

    .mobile-filters-summary {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-height: 48px;
      padding: 12px 0;
      cursor: pointer;
      list-style: none;
      font-size: 14px;
    }

    .mobile-filters-summary::-webkit-details-marker {
      display: none;
    }

    .mobile-summary-label {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      min-width: 0;
    }

    .mobile-filters[open] .chevron {
      transform: rotate(180deg);
    }

    .chevron {
      color: var(--muted);
      transition: transform .15s;
      flex-shrink: 0;
    }

    .mobile-filters-body {
      padding: 8px 0 14px;
      border-top: 1px solid var(--border);
    }

    .tools {
      gap: 10px;
      align-items: stretch;
    }

    .preset-group,
    .date-group,
    .field-actions {
      flex: 1 1 100%;
      max-width: 100%;
      width: 100%;
      margin-left: 0;
    }

    .field-actions .clear-btn {
      width: 100%;
    }

    .kpi-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }

    .kpi-hero {
      grid-column: 1 / -1;
    }

    .kpi-value {
      font-size: 15px;
    }

    .kpi-hero .kpi-value {
      font-size: clamp(20px, 6vw, 26px);
    }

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

  @media (max-width: 359px) {
    .kpi-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
