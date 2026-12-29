<script lang="ts">
  import { canClassifyGroup } from '../analytics/classification'
  import type { Transaction } from '../domain/types'
  import { buildCounterpartyAnalytics, selectCounterparties, type CounterpartySummary } from '../analytics/counterparties'
  import { formatMoney } from '../utils/money'
  import { financeStore } from '../stores/financeStore.svelte'
  import EditorClassificacao from './EditorClassificacao.svelte'
  import BotaoClassificar from './BotaoClassificar.svelte'
  import Rotulos from './Rotulos.svelte'
  import HistoricoContraparte from './HistoricoContraparte.svelte'

  interface Props {
    transactions: Transaction[]
    ongoUpload: () => void
  }

  const { transactions, ongoUpload }: Props = $props()

  let editor = $state<EditorClassificacao>()
  let search = $state('')
  let filterRecurrence = $state<'all' | 'recurring'>('all')
  let filterAccount = $state<'all' | 'third' | 'own'>('all')
  let sortKey = $state<'volume' | 'freq' | 'sent' | 'received'>('volume')

  const activeFilterCount = $derived(
    (search.trim() ? 1 : 0) +
    (filterRecurrence !== 'all' ? 1 : 0) +
    (filterAccount !== 'all' ? 1 : 0) +
    (sortKey !== 'volume' ? 1 : 0)
  )

  function clearFilters() {
    search = ''
    filterRecurrence = 'all'
    filterAccount = 'all'
    sortKey = 'volume'
  }

  const analytics = $derived(buildCounterpartyAnalytics(transactions))

  const filtered = $derived(selectCounterparties(analytics.counterparties, {
    search,
    recurrence: filterRecurrence,
    account: filterAccount,
    sort: sortKey,
  }))

  const maxFilteredVolume = $derived.by(() => {
    let max = 0n
    for (const item of filtered) {
      if (item.volumeUnits > max) max = item.volumeUnits
    }
    return max
  })

  const filteredTotals = $derived.by(() => {
    let sent = 0n
    let received = 0n
    for (const item of filtered) {
      sent += item.sentUnits
      received += item.receivedUnits
    }
    return { sent, received }
  })

  function barWidthPct(item: CounterpartySummary, max: bigint): number {
    if (max <= 0n || item.volumeUnits <= 0n) return 0
    return Math.max(2, Number((item.volumeUnits * 100n) / max))
  }

  function fmtDate(iso: string): string {
    const [y, m, d] = iso.split('-')
    return d && m && y ? `${d}/${m}/${y}` : iso
  }

  function fmtNet(net: bigint): string {
    const abs = net >= 0n ? net : -net
    const sign = net < 0n ? '−' : net > 0n ? '+' : ''
    return `${sign}${formatMoney(abs, 'BRL')}`
  }
</script>

{#snippet editPerson(cp: CounterpartySummary, mobile: boolean)}
  {#if canClassifyGroup(cp.key)}
    <BotaoClassificar {mobile}
      label={`Editar classificação padrão de ${cp.displayName}`}
      onclick={() => editor?.open({ kind: 'counterparty', id: cp.key }, cp.displayName,
        `Vale para ${cp.transactionCount === 1 ? '1 lançamento' : cp.transactionCount + ' lançamentos'} e para os próximos com o mesmo nome normalizado, inclusive em outros bancos. Ajustes individuais têm prioridade.`)}
    />
  {/if}
{/snippet}

{#snippet controlsContent(prefix: string)}
  <div class="tools">
    <input
      id="{prefix}-p-search"
      class="search-input"
      type="text"
      placeholder="Buscar contraparte"
      aria-label="Buscar contraparte"
      bind:value={search}
    />

    <select
      id="{prefix}-p-freq"
      aria-label="Frequência"
      bind:value={filterRecurrence}
    >
      <option value="all">Todas as frequências</option>
      <option value="recurring">Repetidas (2+)</option>
    </select>

    <select
      id="{prefix}-p-conta"
      aria-label="Titularidade"
      bind:value={filterAccount}
    >
      <option value="all">Todas as titularidades</option>
      <option value="third">Terceiros</option>
      <option value="own">Própria conta</option>
    </select>

    <select
      id="{prefix}-p-sort"
      aria-label="Ordenação"
      bind:value={sortKey}
    >
      <option value="volume">Maior volume</option>
      <option value="freq">Mais frequentes</option>
      <option value="sent">Mais enviados</option>
      <option value="received">Mais recebidos</option>
    </select>

    {#if activeFilterCount > 0}
      <button type="button" class="clear-btn" onclick={clearFilters}>
        Limpar
      </button>
    {/if}
  </div>
{/snippet}

{#if transactions.length === 0}
  <div class="empty-state">
    <svg class="empty-svg" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 7h7l2 2h9v11H3zM12 16v-5m-3 3 3-3 3 3"/>
    </svg>
    <h1 class="empty-title">Nenhum extrato carregado</h1>
    <p class="empty-sub">Importe extratos em CSV para ver o ranking de pessoas e empresas com quem você transacionou.</p>
    <button type="button" class="empty-btn" onclick={ongoUpload}>
      Adicionar extratos
    </button>
  </div>
{:else}
  <section aria-label="Pessoas e empresas">
    <div class="page-head">
      <div class="people-heading">
        <h1 class="page-title">Pessoas e empresas</h1>
        <EditorClassificacao bind:this={editor} />
      </div>
      <p class="page-sub">
        {analytics.counterparties.length.toLocaleString('pt-BR')} {analytics.counterparties.length === 1 ? 'contraparte' : 'contrapartes'} ·
        {analytics.recurringCount.toLocaleString('pt-BR')} com mais de um lançamento
      </p>
    </div>

    <!-- Filtros Desktop -->
    <div class="panel desktop-only filters-panel">
      {@render controlsContent('desk')}
    </div>

    <!-- Filtros Celular (recolhíveis) -->
    <details class="panel mobile-only mobile-filters">
      <summary class="mobile-filters-summary">
        <span>
          Filtros e ordenação
          {#if activeFilterCount > 0}
            <span class="badge b-own" style="margin-left:6px">{activeFilterCount}</span>
          {/if}
        </span>
        <span class="chevron" aria-hidden="true">⌄</span>
      </summary>
      <div class="mobile-filters-body">
        {@render controlsContent('mob')}
      </div>
    </details>

    <div class="totals-bar">
      <span class="totals-count">
        Exibindo {filtered.length.toLocaleString('pt-BR')} {filtered.length === 1 ? 'contraparte' : 'contrapartes'}
      </span>
      <span class="totals-values">
        <span class="mono val-green">+{formatMoney(filteredTotals.received, 'BRL')}</span>
        <span class="mono val-red">−{formatMoney(filteredTotals.sent, 'BRL')}</span>
      </span>
    </div>

    {#if filtered.length === 0}
      <div class="empty-state">
        <h2 class="empty-title">Nenhuma contraparte encontrada</h2>
        <p class="empty-sub">Ajuste ou limpe os filtros para exibir as contrapartes registradas.</p>
        <button type="button" class="clear-btn" onclick={clearFilters}>Limpar filtros</button>
      </div>
    {:else}
      <div class="people-list">
        {#each filtered as cp, index (cp.key)}
          <div class="panel person-card">
            <HistoricoContraparte {transactions} counterparty={cp}>
              {#snippet actions()}{@render editPerson(cp, true)}{/snippet}
              {#snippet resumo()}
                <span class="person-grid">
                  <span class="person-info">
                    <span class="person-title-row">
                      <span class="mono rank-num">#{index + 1}</span>
                      <strong class="person-name">{cp.displayName}</strong>
                      {@render editPerson(cp, false)}
                    </span>
                    <Rotulos value={financeStore.classifications.counterparties.get(cp.key)} />
                    <span class="person-meta">
                      <small>
                        {cp.transactionCount} {cp.transactionCount === 1 ? 'lançamento' : 'lançamentos'}
                        ({cp.incomingCount}E / {cp.outgoingCount}S)
                        · {cp.firstDate === cp.lastDate
                          ? `Registros em ${fmtDate(cp.firstDate)}`
                          : `Registros de ${fmtDate(cp.firstDate)} a ${fmtDate(cp.lastDate)}`}
                      </small>
                    </span>
                    <span class="person-badges">
                      {#if cp.transactionCount >= 2}
                        <span class="badge b-rec">{cp.transactionCount}x</span>
                      {/if}
                      {#if cp.ownTransfer}
                        <span class="badge b-own">própria</span>
                      {/if}
                      {#each cp.banks as banco (banco)}
                        {#if banco === 'Nubank'}
                          <span class="badge b-nu">Nubank</span>
                        {:else if banco === 'Inter'}
                          <span class="badge b-inter">Inter</span>
                        {:else}
                          <span class="badge bank-name">{banco}</span>
                        {/if}
                      {/each}
                    </span>
                  </span>

                  <span class="person-metric">
                    <small class="metric-label">Enviado</small>
                    <span class="money metric-val val-red">{formatMoney(cp.sentUnits, 'BRL')}</span>
                  </span>

                  <span class="person-metric">
                    <small class="metric-label">Recebido</small>
                    <span class="money metric-val val-green">{formatMoney(cp.receivedUnits, 'BRL')}</span>
                  </span>

                  <span class="person-metric">
                    <small class="metric-label">Resultado líquido</small>
                    <span
                      class="money metric-val"
                      class:val-green={cp.netUnits > 0n}
                      class:val-red={cp.netUnits < 0n}
                    >
                      {fmtNet(cp.netUnits)}
                    </span>
                  </span>
                </span>

                <span class="person-bar">
                  <span class="person-bar-fill" style="width:{barWidthPct(cp, maxFilteredVolume)}%"></span>
                </span>
              {/snippet}
            </HistoricoContraparte>
          </div>
        {/each}
      </div>
    {/if}
  </section>
{/if}

<style>
  .bank-name { white-space: normal; overflow-wrap: anywhere; max-width: 100%; color: var(--blue); background: #7cb4f814 }
  .filters-panel {
    margin-bottom: 14px;
  }

  .tools {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }

  .tools input,
  .tools select {
    background: var(--bg);
    font-size: 14px;
  }

  .search-input {
    flex: 1 1 200px;
    min-width: 140px;
  }

  .clear-btn {
    background: transparent;
    color: var(--muted);
    font-size: 13px;
    padding: 9px 14px;
    white-space: nowrap;
  }

  .clear-btn:hover {
    color: var(--text);
  }

  .totals-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 12px;
    font-size: 13px;
  }

  .totals-count {
    color: var(--muted);
  }

  .totals-values {
    display: flex;
    gap: 14px;
    flex-wrap: wrap;
    font-weight: 600;
  }

  .people-list {
    display: grid;
    gap: 8px;
  }

  .person-card {
    padding-block: 14px;
    transition: border-color .15s;
  }

  .person-card:hover {
    border-color: var(--border-hero);
  }

  .person-grid {
    display: grid;
    grid-template-columns: minmax(0, 1.4fr) repeat(3, minmax(0, 1fr));
    gap: 14px;
    align-items: center;
  }

  .person-info {
    min-width: 0;
  }

  .person-title-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .rank-num {
    font-size: 12px;
    color: var(--muted);
    flex-shrink: 0;
  }

  .person-name {
    font-size: 15px;
    font-weight: 650;
    overflow-wrap: anywhere;
    line-height: 1.3;
  }

  .person-meta {
    display: block;
    color: var(--muted);
    font-size: 12.5px;
    margin-top: 3px;
  }

  .person-badges {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 7px;
  }

  .person-metric {
    min-width: 0;
  }

  .metric-label {
    display: block;
    color: var(--muted);
    font-size: 12px;
    margin-bottom: 2px;
  }

  .metric-val {
    display: block;
    font-size: 15px;
    font-weight: 700;
    overflow-wrap: anywhere;
  }

  .val-green {
    color: var(--green);
  }

  .val-red {
    color: var(--red);
  }

  .person-bar {
    display: block;
    height: 4px;
    border-radius: 4px;
    margin-top: 12px;
    background: var(--border);
    overflow: hidden;
  }

  .person-bar-fill {
    display: block;
    height: 100%;
    border-radius: 4px;
    background: var(--accent);
  }

  .mobile-only {
    display: none;
  }

  @media (max-width: 880px) {
    .person-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }

    .person-info {
      grid-column: 1 / -1;
    }
  }

  @media (max-width: 760px) {
    .person-card {
      padding-block: 12px;
    }

    .desktop-only {
      display: none;
    }

    .mobile-only {
      display: block;
    }

    .mobile-filters {
      margin-bottom: 12px;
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
      font-weight: 600;
      font-size: 14px;
    }

    .mobile-filters-summary::-webkit-details-marker {
      display: none;
    }

    .mobile-filters[open] .chevron {
      transform: rotate(180deg);
    }

    .chevron {
      color: var(--muted);
      transition: transform .15s;
    }

    .mobile-filters-body {
      padding: 4px 0 14px;
      border-top: 1px solid var(--border);
    }

    .tools {
      gap: 8px;
      margin-top: 10px;
    }

    .tools > * {
      flex: 1 1 100%;
      width: 100%;
      max-width: 100%;
    }

    .person-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }

    .person-info {
      grid-column: 1 / -1;
    }

    .person-metric:last-child {
      grid-column: 1 / -1;
    }

    .metric-val {
      font-size: 14px;
    }
  }

  @media (max-width: 359px) {
    .person-grid {
      grid-template-columns: 1fr;
    }
  }
</style>
