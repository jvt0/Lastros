<script lang="ts">
  import type { FileScopes } from '../domain/scope'
  import type { Transaction } from '../domain/types'
  import {
    buildInsightsAnalytics,
    formatPercentFromBps,
    type PatternRankItem,
  } from '../analytics/insights'
  import { buildSummaryAnalytics } from '../analytics/summary'
  import { buildCategorySummary } from '../analytics/categorySummary'
  import { detectPossibleRecurringCharges } from '../analytics/recurringCharges'
  import { detectUnusualTransactions } from '../analytics/unusualTransactions'
  import {
    PERIOD_OPTIONS,
    filterTransactionsByPeriod,
    formatBrPeriodDate,
    formatBrPeriodRange,
    resolvePeriodRange,
    type PeriodPreset,
  } from '../analytics/period'
  import { formatMoney } from '../utils/money'

  interface Props {
    transactions: Transaction[]
    fileScopes: FileScopes
    ongoUpload: () => void
  }

  const { transactions, fileScopes, ongoUpload }: Props = $props()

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
  const categories = $derived(buildCategorySummary(filteredTransactions))
  const insights = $derived(buildInsightsAnalytics(filteredTransactions, fileScopes))
  const recurringCharges = $derived(detectPossibleRecurringCharges(filteredTransactions, fileScopes))
  const unusualTransactions = $derived(detectUnusualTransactions(transactions, fileScopes))
  const visibleUnusual = $derived(filterTransactionsByPeriod(unusualTransactions, resolvedPeriod))

  function formatHistoricalMedian(twiceMedian: bigint): string {
    return twiceMedian % 2n === 0n
      ? formatMoney(twiceMedian / 2n, 'BRL')
      : formatMoney(twiceMedian * 5n, 'BRL', 3)
  }

  function formatHabitualMultiple(amount: bigint, twiceMedian: bigint): string {
    const hundredths = (amount * 200n + twiceMedian / 2n) / twiceMedian
    const whole = (hundredths / 100n).toLocaleString('pt-BR')
    const fraction = String(hundredths % 100n).padStart(2, '0').replace(/0+$/, '')
    return `${fraction ? whole + ',' + fraction : whole}× o valor habitual`
  }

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
    if (resolvedPeriod.status === 'invalid_custom' || resolvedPeriod.status === 'incomplete_custom') {
      return `Movimentações com terceiros · ${activeRangeText}`
    }
    const txLabel = `${periodSummary.totalCount.toLocaleString('pt-BR')} ${periodSummary.totalCount === 1 ? 'lançamento' : 'lançamentos'}`
    return `Movimentações com terceiros · ${activeRangeText} · ${txLabel}`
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

  const hasStructuredInsights = $derived(
    Boolean(
      periodSummary.thirdPartyCount > 0 ||
      insights.structured.ownTransfers ||
      insights.structured.topExpenseConcentration ||
      insights.structured.repeatedExpenses ||
      insights.structured.largestOutflow ||
      insights.structured.peakOutflowMonth ||
      insights.structured.possibleDuplicateCount > 0 ||
      insights.structured.recurringCounterpartyCount > 0
    )
  )
</script>

{#snippet methodology(id: string, question: string, explanation: string)}
  <button type="button" id={`${id}-trigger`} class="methodology-trigger" popovertarget={id}>
    <span aria-hidden="true">ⓘ</span> {question}
  </button>
  <div {id} popover="auto" role="region" aria-labelledby={`${id}-trigger`} class="methodology-popover">
    <p class="insight-desc">{explanation}</p>
  </div>
{/snippet}

{#snippet customDateFields(prefix: string)}
  <div class="custom-range-fields">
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
    <p class="empty-sub">Importe seus extratos para explorar análises financeiras, rankings e insights baseados nos lançamentos.</p>
    <button type="button" class="empty-btn" onclick={ongoUpload}>
      Adicionar extratos
    </button>
  </div>
{:else}
  <section aria-label="Análises financeiras">
    <!-- Cabeçalho com seletor à direita no Desktop -->
    <div class="page-head header-bar">
      <div class="header-titles">
        <h1 class="page-title">Análises financeiras</h1>
        <p class="page-sub" aria-live="polite">{pageSubtitle}</p>
      </div>

      <div class="desktop-only header-period-controls">
        {#if isFiltered}
          <button type="button" class="clear-btn" onclick={resetToAllPeriod}>
            Ver todo o período
          </button>
        {/if}
        <select
          id="desk-pad-period"
          class="header-period-select"
          aria-label="Período de análise"
          bind:value={periodPreset}
        >
          {#each PERIOD_OPTIONS as opt (opt.value)}
            <option value={opt.value}>{opt.label}</option>
          {/each}
        </select>
      </div>
    </div>

    {#if periodPreset === 'custom'}
      <div class="panel desktop-only custom-period-bar">
        {@render customDateFields('desk')}
      </div>
    {/if}

    <!-- Filtro recolhível no Mobile -->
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
        <div class="mobile-tools">
          <div class="field-group">
            <label class="field-label" for="mob-pad-period">Período</label>
            <select
              id="mob-pad-period"
              aria-label="Período de análise"
              bind:value={periodPreset}
            >
              {#each PERIOD_OPTIONS as opt (opt.value)}
                <option value={opt.value}>{opt.label}</option>
              {/each}
            </select>
          </div>

          {#if periodPreset === 'custom'}
            {@render customDateFields('mob')}
          {/if}

          {#if isFiltered}
            <button type="button" class="clear-btn mobile-reset-btn" onclick={resetToAllPeriod}>
              Ver todo o período
            </button>
          {/if}
        </div>
      </div>
    </details>

    {#if isFiltered && periodPreset !== 'custom'}
      <div class="mobile-only mobile-quick-bar">
        <button type="button" class="quick-reset-link" onclick={resetToAllPeriod}>
          Ver todo o período
        </button>
      </div>
    {/if}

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
      <!-- 1. Rankings -->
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

      <!-- 2. Fluxo mensal original -->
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

      <!-- 3. Insights financeiros (painel único com linhas divididas, contexto à esquerda e valores à direita) -->
      <div class="panel insights-panel">
        <h2 class="panel-heading">Insights financeiros</h2>

        {#if !hasStructuredInsights}
          <p class="pad-empty">Sem insights adicionais para os lançamentos do período.</p>
        {:else}
          <div class="insights-list">
            {#if periodSummary.thirdPartyCount > 0}
              <div class="insight-row">
                <div class="insight-left">
                  <strong class="insight-title">Resultado líquido (excluindo próprias)</strong>
                  <p class="insight-desc">
                    Entradas <span class="mono val-green">+{formatMoney(periodSummary.externalIncomingUnits, 'BRL')}</span> · Saídas <span class="mono val-red">−{formatMoney(periodSummary.externalOutgoingUnits, 'BRL')}</span> ({periodSummary.thirdPartyCount.toLocaleString('pt-BR')} {periodSummary.thirdPartyCount === 1 ? 'lançamento' : 'lançamentos'} de terceiros).
                  </p>
                </div>
                <div class="insight-right">
                  <strong
                    class="mono insight-val"
                    class:val-green={periodSummary.externalNetUnits > 0n}
                    class:val-red={periodSummary.externalNetUnits < 0n}
                  >
                    {fmtNet(periodSummary.externalNetUnits)}
                  </strong>
                </div>
              </div>
            {/if}

            {#if categories}
              <details class="category-breakdown">
                <summary class="insight-row">
                  <span class="insight-left">
                    <strong class="insight-title">Saídas por categoria</strong>
                    <span class="insight-desc">Maior categoria · <span class="insight-entity">{categories.leader.category}</span></span>
                  </span>
                  <strong class="mono insight-val val-red">{formatMoney(categories.leader.amountUnits, 'BRL')}</strong>
                </summary>
                <dl>
                  {#each categories.rows as row (row.category)}
                    <div class="category-line">
                      <dt>{row.category ?? 'Sem categoria'}</dt>
                      <dd class="mono">{formatMoney(row.amountUnits, 'BRL')}</dd>
                    </div>
                  {/each}
                </dl>
              </details>
            {/if}

            {#if insights.structured.topExpenseConcentration}
              {@const conc = insights.structured.topExpenseConcentration}
              <div class="insight-row">
                <div class="insight-left">
                  <strong class="insight-title">Maior concentração de saídas</strong>
                  <p class="insight-desc">
                    <span class="insight-entity">{conc.label}</span> em {conc.count} {conc.count === 1 ? 'lançamento' : 'lançamentos'} para terceiros.
                  </p>
                  <div class="bar-track insight-bar">
                    <i
                      class="bar-fill"
                      style="width:{Math.min(100, Math.max(3, Math.round(conc.shareBasisPoints / 100)))}%"
                    ></i>
                  </div>
                </div>
                <div class="insight-right">
                  <strong class="mono insight-val val-accent">{formatPercentFromBps(conc.shareBasisPoints)}</strong>
                  <small class="mono insight-sub val-red">{formatMoney(conc.amountUnits, 'BRL')}</small>
                </div>
              </div>
            {/if}

            {#if insights.structured.repeatedExpenses}
              {@const rep = insights.structured.repeatedExpenses}
              <div class="insight-row">
                <div class="insight-left">
                  <strong class="insight-title">Saídas repetidas identificadas</strong>
                  <p class="insight-desc">
                    {rep.patternCount} {rep.patternCount === 1 ? 'padrão' : 'padrões'} com 2 ou mais saídas no período.
                  </p>
                </div>
                <div class="insight-right">
                  <strong class="mono insight-val val-red">{formatMoney(rep.totalUnits, 'BRL')}</strong>
                  <small class="mono insight-sub">{rep.transactionCount} {rep.transactionCount === 1 ? 'lançamento' : 'lançamentos'}</small>
                </div>
              </div>
            {/if}

            {#if insights.structured.largestOutflow}
              {@const largest = insights.structured.largestOutflow}
              <div class="insight-row">
                <div class="insight-left">
                  <strong class="insight-title">Maior saída individual</strong>
                  <p class="insight-desc">
                    <span class="insight-entity">{largest.target}</span> em <span class="mono">{formatBrPeriodDate(largest.date)}</span>.
                  </p>
                </div>
                <div class="insight-right">
                  <strong class="mono insight-val val-red">{formatMoney(largest.amountUnits, 'BRL')}</strong>
                </div>
              </div>
            {/if}

            {#if insights.structured.peakOutflowMonth}
              {@const peak = insights.structured.peakOutflowMonth}
              <div class="insight-row">
                <div class="insight-left">
                  <strong class="insight-title">Mês de maior desembolso</strong>
                  <p class="insight-desc">
                    <span class="insight-entity">{fmtMonth(peak.month)}</span> ({peak.transactionCount} {peak.transactionCount === 1 ? 'lançamento' : 'lançamentos'} de terceiros).
                  </p>
                </div>
                <div class="insight-right">
                  <strong class="mono insight-val val-red">{formatMoney(peak.outgoingUnits, 'BRL')}</strong>
                </div>
              </div>
            {/if}

            {#if insights.structured.ownTransfers}
              {@const own = insights.structured.ownTransfers}
              <div class="insight-row">
                <div class="insight-left">
                  <strong class="insight-title">Transferências entre contas próprias</strong>
                  <p class="insight-desc">
                    <span class="mono">{formatMoney(own.incomingUnits, 'BRL')}</span> em entradas e <span class="mono">{formatMoney(own.outgoingUnits, 'BRL')}</span> em saídas isolados dos rankings e totais de terceiros.
                  </p>
                </div>
                <div class="insight-right">
                  <strong class="mono insight-val val-accent">
                    {own.count} {own.count === 1 ? 'lançamento' : 'lançamentos'}
                  </strong>
                </div>
              </div>
            {/if}

            {#if insights.structured.possibleDuplicateCount > 0}
              <div class="insight-row">
                <div class="insight-left">
                  <strong class="insight-title">Possíveis duplicatas preservadas</strong>
                  <p class="insight-desc">
                    Lançamentos da mesma fonte que coincidem em data, valor e direção sem identificador bancário.
                  </p>
                </div>
                <div class="insight-right">
                  <strong class="mono insight-val val-accent">
                    {insights.structured.possibleDuplicateCount} {insights.structured.possibleDuplicateCount === 1 ? 'lançamento' : 'lançamentos'}
                  </strong>
                </div>
              </div>
            {/if}

            {#if periodSummary.thirdPartyCount === 0 &&
              !insights.structured.ownTransfers &&
              insights.structured.possibleDuplicateCount === 0 &&
              insights.structured.recurringCounterpartyCount > 0}
              <div class="insight-row">
                <div class="insight-left">
                  <strong class="insight-title">Contrapartes repetidas</strong>
                  <p class="insight-desc">
                    Contrapartes com dois ou mais lançamentos registrados no período.
                  </p>
                </div>
                <div class="insight-right">
                  <strong class="mono insight-val">
                    {insights.structured.recurringCounterpartyCount}
                  </strong>
                </div>
              </div>
            {/if}
          </div>
        {/if}
      </div>
      {#if recurringCharges.charges.length > 0}
        <section class="panel insights-panel recurring-charges-panel" aria-labelledby="recurring-charges-title">
          <div class="detection-heading">
            <h2 class="panel-heading" id="recurring-charges-title">Possíveis cobranças recorrentes</h2>
            <span class="insight-desc detection-count">
              {recurringCharges.charges.length.toLocaleString('pt-BR')}
              {recurringCharges.charges.length === 1 ? 'cobrança' : 'cobranças'}
            </span>
          </div>
          <p class="insight-desc detection-note">Despesas que se repetem mensalmente com valores semelhantes.</p>
          <div class="insights-list">
            {#each recurringCharges.charges as charge}
              <div class="insight-row">
                <div class="insight-left">
                  <strong class="insight-title">{charge.counterparty}</strong>
                  <p class="insight-desc">
                    {charge.occurrenceCount.toLocaleString('pt-BR')} ocorrências · Última em
                    <time datetime={charge.lastDate}>{formatBrPeriodDate(charge.lastDate)}</time>
                  </p>
                </div>
                <div class="insight-right">
                  <span><strong class="mono insight-val val-red">{formatMoney(charge.monthlyUnits, 'BRL')}</strong><small class="insight-sub"> /mês</small></span>
                </div>
              </div>
            {/each}
            <div class="insight-row">
              <div class="insight-left">
                <strong class="insight-title">Total mensal estimado</strong>
              </div>
              <div class="insight-right">
                <strong class="mono insight-val val-red">{formatMoney(recurringCharges.totalMonthlyUnits, 'BRL')}</strong>
              </div>
            </div>
          </div>
          {@render methodology('recurring-methodology', 'Como identificamos essas cobranças?',
            'No período selecionado, buscamos saídas em reais para terceiros com pelo menos três meses consecutivos, uma ocorrência por mês, datas a até cinco dias de um dia habitual e valores a até 5% da mediana. Tratamos possíveis duplicidades para evitar contagens repetidas. O total mensal descreve o histórico, sem prever despesas futuras.')}
        </section>
      {/if}
      {#if visibleUnusual.length > 0}
        <section class="panel insights-panel unusual-panel" aria-labelledby="unusual-transactions-title">
          <div class="detection-heading">
            <h2 class="panel-heading" id="unusual-transactions-title">Movimentações atípicas</h2>
            <span class="insight-desc detection-count">
              {visibleUnusual.length.toLocaleString('pt-BR')}
              {visibleUnusual.length === 1 ? 'ocorrência' : 'ocorrências'}
            </span>
          </div>
          <p class="insight-desc detection-note">Movimentações que fogem do seu padrão habitual de valores.</p>
          <div class="insights-list">
            {#each visibleUnusual as tx (tx.id)}
              <div class="insight-row">
                <div class="insight-left">
                  <strong class="insight-title">{tx.counterparty}</strong>
                  <p class="insight-desc">
                    <time datetime={tx.date}>{formatBrPeriodDate(tx.date)}</time>
                    · {tx.direction === 'in' ? 'Entrada' : 'Saída'}
                  </p>
                  <p class="insight-desc">Valor habitual <span class="mono">{formatHistoricalMedian(tx.twiceMedianUnits)}</span></p>
                </div>
                <div class="insight-right">
                  <strong class="mono insight-val">{formatMoney(tx.amountUnits, 'BRL')}</strong>
                  <small class="mono unusual-multiple">{formatHabitualMultiple(tx.amountUnits, tx.twiceMedianUnits)}</small>
                </div>
              </div>
            {/each}
          </div>
          {@render methodology('unusual-methodology', 'Como identificamos essas movimentações?',
            'Em movimentações em reais com terceiros identificados, o valor habitual é a mediana de pelo menos cinco lançamentos anteriores da mesma contraparte e direção nos últimos 180 dias, excluindo o próprio dia. Sinalizamos valores de pelo menos três vezes a mediana e R$ 100 acima dela. O histórico pode começar antes do período selecionado. A detecção não indica fraude.')}
        </section>
      {/if}
    {/if}
  </section>
{/if}

<style>
  /* ── Cabeçalho e controles de período ── */
  .header-bar {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
  }

  .header-titles {
    min-width: 0;
  }

  .header-period-controls {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-shrink: 0;
  }

  .header-period-select {
    min-width: 215px;
    background: var(--surface);
    font-size: 14px;
    color-scheme: dark;
  }

  .custom-period-bar {
    margin-bottom: 16px;
    padding: 14px 18px;
  }

  .custom-range-fields {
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

  .date-group {
    flex: 0 1 190px;
  }

  .field-label {
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
  }

  .custom-range-fields input,
  .mobile-tools select,
  .mobile-tools input {
    background: var(--bg);
    font-size: 14px;
    width: 100%;
    color-scheme: dark;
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

  /* ── Fluxo mensal original ── */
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

  .val-accent {
    color: var(--accent);
  }

  /* ── Painel único de Insights financeiros ── */
  .insights-panel {
    padding: 18px 20px;
  }

  .recurring-charges-panel,
  .unusual-panel {
    margin-top: 18px;
  }

  .detection-heading {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
  }

  .detection-heading h2 {
    margin-bottom: 0;
  }

  .detection-count {
    flex-shrink: 0;
    text-align: right;
  }

  .detection-note {
    margin-block: 4px 8px;
  }

  .methodology-trigger {
    display: block;
    min-height: 0;
    padding: 10px 0 0;
    border-color: transparent;
    background: transparent;
    color: var(--muted);
    text-align: left;
    font-size: 13px;
  }

  .methodology-trigger:hover:not(:disabled) {
    border-color: transparent;
    color: var(--text);
  }

  .methodology-popover {
    position-area: top span-right;
    position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
    width: min(420px, calc(100% - 32px));
    max-height: calc(100% - 32px);
    padding: 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface);
    color: var(--text);
    overflow: auto;
  }

  .unusual-panel .insight-title,
  .unusual-panel .insight-right {
    overflow-wrap: anywhere;
  }

  .unusual-panel .insight-right {
    align-self: flex-start;
    align-items: flex-end;
    max-width: 55%;
    margin-inline-start: auto;
  }

  .unusual-panel .insight-val {
    white-space: normal;
    text-align: right;
  }

  .unusual-multiple {
    text-align: right;
    color: var(--accent);
  }

  .insights-list {
    display: flex;
    flex-direction: column;
  }

  .insight-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    padding: 13px 0;
    border-bottom: 1px solid var(--border);
  }

  .insight-row:first-child {
    padding-top: 4px;
  }

  .insight-row:last-child {
    border-bottom: none;
    padding-bottom: 0;
  }

  .insight-left {
    flex: 1 1 auto;
    min-width: 0;
  }

  .insight-title {
    display: block;
    font-size: 14px;
    font-weight: 600;
    color: var(--text);
    margin-bottom: 2px;
  }

  .insight-desc {
    font-size: 13px;
    color: var(--muted);
    line-height: 1.5;
    overflow-wrap: anywhere;
  }

  .insight-entity {
    color: var(--text);
    font-weight: 500;
  }

  .insight-bar {
    margin-top: 8px;
    max-width: 280px;
  }

  .insight-right {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 2px;
    flex-shrink: 0;
    text-align: right;
  }

  .insight-val {
    font-size: 15px;
    font-weight: 700;
    white-space: nowrap;
  }

  .insight-sub {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
  }

  .category-breakdown {
    border-bottom: 1px solid var(--border);
    overflow-wrap: anywhere;
  }

  .category-breakdown summary.insight-row {
    list-style: none;
    padding-top: 13px;
    border: 0;
    cursor: pointer;
  }

  .category-breakdown summary::-webkit-details-marker { display: none; }

  .category-breakdown .insight-title::after {
    content: '';
    display: inline-block;
    margin: 0 0 3px 9px;
    width: 6px;
    height: 6px;
    border: solid var(--muted);
    border-width: 0 1px 1px 0;
    transform: rotate(45deg);
  }

  .category-breakdown[open] .insight-title::after { transform: rotate(225deg); }
  .category-breakdown .insight-val { max-width: 60%; white-space: normal; text-align: right; }
  .category-breakdown dl { padding-bottom: 10px; }

  .category-line {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 13px;
    padding: 4px 0;
  }

  .category-line dt { color: var(--muted); }
  .category-line dd { text-align: right; }

  .mobile-only {
    display: none;
  }

  @media (max-width: 1024px) {
    .three-grid {
      grid-template-columns: 1fr;
    }
  }

  @media (max-width: 760px) {
    .desktop-only {
      display: none;
    }

    .mobile-only {
      display: block;
    }

    .header-bar {
      margin-bottom: 12px;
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
      padding: 10px 0 14px;
      border-top: 1px solid var(--border);
    }

    .mobile-tools {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .custom-range-fields {
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
    }

    .date-group {
      flex: 1 1 100%;
      width: 100%;
    }

    .mobile-reset-btn {
      width: 100%;
    }

    .mobile-quick-bar {
      display: flex;
      justify-content: flex-end;
      margin-bottom: 12px;
    }

    .rank-amount {
      font-size: 13px;
    }

    .month-amounts {
      font-size: 13px;
      gap: 10px;
    }

    .insights-panel {
      padding: 16px;
    }

    .insight-row {
      gap: 12px;
    }

    .insight-bar {
      max-width: 100%;
    }

    .insight-val {
      font-size: 14px;
    }
  }

  @media (max-width: 359px) {
    .category-breakdown .insight-val {
      max-width: 100%;
      text-align: left;
    }

    .insight-row {
      flex-direction: column;
    }

    .insight-right {
      align-items: flex-start;
      text-align: left;
    }
  }
</style>
