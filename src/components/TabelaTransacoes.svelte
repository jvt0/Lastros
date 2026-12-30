<script lang="ts">
  import type { TransacaoView } from '../stores/financeStore.svelte'
  import EditorClassificacao from './EditorClassificacao.svelte'
  import FiltroClassificacao from './FiltroClassificacao.svelte'
  import Rotulos from './Rotulos.svelte'
  import { distinctLabels } from '../analytics/classification'
  import {
    countActiveTransactionFilters, defaultTransactionFilters, filterAndSortTransactions,
    hasClassificationFilter, matchesClassification,
  } from '../analytics/transactionFilters'
  import FiltroOrdenacao from './FiltroOrdenacao.svelte'
  import FiltroValor from './FiltroValor.svelte'
  import { formatMoney, summarizeAmounts } from '../utils/money'

  interface Props {
    transacoes: TransacaoView[]
    ongoUpload: () => void
  }

  const { transacoes, ongoUpload }: Props = $props()

  const PAGE_SIZE = 200
  const banks = $derived([...new Set(transacoes.map(t => t.banco_origem))].sort((a, b) => a.localeCompare(b, 'pt-BR')))
  let editor = $state<EditorClassificacao>()
  const categories = $derived(distinctLabels(transacoes.flatMap(tx => tx.category ? [tx.category] : []))
    .sort((a, b) => a.localeCompare(b, 'pt-BR')))
  const tags = $derived(distinctLabels(transacoes.flatMap(tx => tx.tags ?? []))
    .sort((a, b) => a.localeCompare(b, 'pt-BR')))

  // ── Filtros ──────────────────────────────────────────────────
  let filters = $state(defaultTransactionFilters())
  const hasLabels = $derived(categories.length > 0 || tags.length > 0 || hasClassificationFilter(filters.classification))

  // ── Paginação ────────────────────────────────────────────────
  let page = $state(0)
  function resetPage() { page = 0 }

  // ── Contagem de filtros ativos ───────────────────────────────
  const activeFilterCount = $derived(countActiveTransactionFilters(filters))

  function clearFilters() {
    filters = defaultTransactionFilters()
    resetPage()
  }

  // ── Pipeline de filtros nomeados ─────────────────────────────
  const byBanco = $derived(
    filters.bank
      ? transacoes.filter(t => t.banco_origem === filters.bank)
      : transacoes
  )

  const byTipo = $derived(
    filters.type === 'entrada' ? byBanco.filter(t => t.valorEmCentavos > 0) :
    filters.type === 'saida'   ? byBanco.filter(t => t.valorEmCentavos < 0) :
    byBanco
  )

  const byPropria = $derived(
    filters.account === 'sim' ? byTipo.filter(t =>  t.propria) :
    filters.account === 'nao' ? byTipo.filter(t => !t.propria) :
    byTipo
  )

  const bySearch = $derived.by(() => {
    if (!filters.search.trim()) return byPropria
    const query = filters.search.toLowerCase()
    return byPropria.filter(tx => tx.destinatario.toLowerCase().includes(query) ||
      tx.descricao.toLowerCase().includes(query) || tx.original?.toLowerCase().includes(query))
  })

  const byClassification = $derived(hasClassificationFilter(filters.classification)
    ? bySearch.filter(tx => matchesClassification(tx, filters.classification)) : bySearch)

  const sorted = $derived(filterAndSortTransactions(byClassification, {
    value: filters.value, period: filters.period, sort: filters.sort,
  }))

  // ── Métricas e paginação derivadas ───────────────────────────
  const totalPages = $derived(Math.max(1, Math.ceil(sorted.length / PAGE_SIZE)))
  // Reclassificar a única linha da última página pode reduzir o total de páginas.
  const visiblePage = $derived(Math.min(page, totalPages - 1))
  const pageRows   = $derived(sorted.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE))
  const totals     = $derived(summarizeAmounts(sorted.map(tx => tx.valorEmCentavos)))

  /** Converte ISO 'yyyy-MM-dd' para 'dd/MM/yyyy'. Retorna a string original se já estiver em outro formato. */
  function fmtDate(iso: string): string {
    const [y, m, d] = iso.split('-')
    return d && m && y ? `${d}/${m}/${y}` : iso
  }

  function fmtSignedValue(valor: number): string {
    const sign = valor < 0 ? '−' : valor > 0 ? '+' : ''
    return `${sign}${formatMoney(Math.abs(valor), 'BRL')}`
  }
</script>

<!-- ── Snippets reutilizáveis ───────────────────────────────── -->

{#snippet bancoBadge(banco: string)}
  {#if banco === 'Nubank'}
    <span class="badge b-nu">Nubank</span>
  {:else if banco === 'Inter'}
    <span class="badge b-inter">Inter</span>
  {:else}
    <span class="badge bank-name">{banco}</span>
  {/if}
{/snippet}

{#snippet editTransaction(tx: TransacaoView, mobile: boolean)}
  <button type="button" class="classify" class:mobile
    aria-label="Classificar transação" title="Classificar transação" aria-haspopup="dialog"
    onclick={event => {
      event.currentTarget.focus({ preventScroll: true })
      void editor?.open({ kind: 'transaction', id: tx.id }, tx.destinatario,
        `${fmtDate(tx.data)} · ${tx.banco_origem} · ${fmtSignedValue(tx.valorEmCentavos)}`)
    }}>
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none"
      stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3 4a1 1 0 0 1 1-1h7l9.6 9.6a2 2 0 0 1 0 2.8l-5.2 5.2a2 2 0 0 1-2.8 0L3 11Z" />
      <circle cx="7.5" cy="7.5" r="1" />
    </svg>
    {#if mobile}Classificar{/if}
  </button>
{/snippet}

{#snippet filterControls(prefix: string)}
  <div class="tools">
    <input
      id="{prefix}-search"
      class="search-input"
      type="text"
      placeholder="Buscar nome ou descrição"
      aria-label="Buscar nome ou descrição"
      bind:value={filters.search}
      oninput={resetPage}
    />

    <select
      id="{prefix}-banco"
      aria-label="Banco"
      bind:value={filters.bank}
      onchange={resetPage}
    >
      <option value="">Todos os bancos</option>
      {#each banks as bank}<option value={bank}>{bank}</option>{/each}
    </select>

    <select
      id="{prefix}-tipo"
      aria-label="Tipo"
      bind:value={filters.type}
      onchange={resetPage}
    >
      <option value="">Todos os tipos</option>
      <option value="entrada">Entradas</option>
      <option value="saida">Saídas</option>
    </select>

    <select
      id="{prefix}-propria"
      aria-label="Conta"
      bind:value={filters.account}
      onchange={resetPage}
    >
      <option value="">Todas as contas</option>
      <option value="sim">Própria conta</option>
      <option value="nao">Terceiros</option>
    </select>

    {#if hasLabels}
      <div class="label-filter">
        <FiltroClassificacao id="{prefix}-labels" {categories} {tags} value={filters.classification}
          onapply={value => { filters.classification = value; resetPage() }} />
      </div>
    {/if}

    <div class="value-filter">
      <FiltroValor id="{prefix}-value" value={filters.value} onapply={(value) => { filters.value = value; resetPage() }} />
    </div>

    <div class="sort-filter">
      <FiltroOrdenacao
        id="{prefix}-sort"
        sort={filters.sort}
        period={filters.period}
        onapply={({ sort, period }) => {
          filters.sort = sort
          filters.period = period
          resetPage()
        }}
      />
    </div>

    <button type="button" class="clear-btn" disabled={activeFilterCount === 0} onclick={clearFilters}>
      Limpar
    </button>
  </div>
{/snippet}

{#snippet paginationNav()}
  {#if totalPages > 1}
    <nav class="pagination" aria-label="Paginação">
      <button type="button" class="pb" aria-label="Página anterior" disabled={visiblePage === 0} onclick={() => page = visiblePage - 1}>&#8592;</button>

      {#each { length: totalPages } as _, i (i)}
        {#if i === 0 || i === totalPages - 1 || Math.abs(i - visiblePage) <= 2}
          <button type="button" class="pb" class:active={i === visiblePage} onclick={() => (page = i)}>
            {i + 1}
          </button>
        {:else if Math.abs(i - visiblePage) === 3}
          <span class="pi">…</span>
        {/if}
      {/each}

      <button type="button" class="pb" aria-label="Próxima página" disabled={visiblePage === totalPages - 1} onclick={() => page = visiblePage + 1}>&#8594;</button>
    </nav>
  {/if}
{/snippet}

<!-- ── Template ─────────────────────────────────────────────── -->

{#snippet filteredTotals()}
  <div class="totals-bar">
    <span class="totals-label">Totais filtrados</span>
    <div class="totals-values">
      <span class="mono val-pos">+{formatMoney(totals.incoming, 'BRL')}</span>
      <span class="mono val-neg">−{formatMoney(totals.outgoing, 'BRL')}</span>
    </div>
  </div>
{/snippet}

{#if transacoes.length === 0}
  <div class="empty-state">
    <svg class="empty-svg" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 7h7l2 2h9v11H3zM12 16v-5m-3 3 3-3 3 3"/>
    </svg>
    <h1 class="empty-title">Nenhum extrato carregado</h1>
    <p class="empty-sub">Importe extratos em CSV para visualizar e analisar suas transações.</p>
    <button type="button" class="empty-btn" onclick={ongoUpload}>
      Adicionar extratos
    </button>
  </div>
{:else}
  <section aria-label="Lista de transações" tabindex="-1">
    <EditorClassificacao bind:this={editor} />
    <div class="section-header">
      <h2 class="section-title">Transações</h2>
      <small class="section-count">
        {sorted.length.toLocaleString('pt-BR')} {sorted.length === 1 ? 'lançamento' : 'lançamentos'}
      </small>
    </div>

    <!-- Filtros Desktop -->
    <div class="desktop-only filters-panel">
      {@render filterControls('desk')}
    </div>

    <!-- Filtros Celular (recolhíveis) -->
    <details class="mobile-only mobile-filters">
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
        {@render filterControls('mob')}
      </div>
    </details>

    {#if sorted.length === 0}
      {@render filteredTotals()}
      <div class="empty-state">
        <h3 class="empty-title">Nenhuma transação encontrada</h3>
        <p class="empty-sub">Ajuste ou limpe os filtros selecionados para exibir os lançamentos.</p>
        <button type="button" class="clear-btn" onclick={clearFilters}>Limpar filtros</button>
      </div>
    {:else}
      <!-- Tabela Desktop -->
      <div class="panel table-panel desktop-only">
        {@render filteredTotals()}
        <div class="table-wrap">
          <table class="tx-table">
            <thead>
              <tr>
                <th>Data</th>
                <th>Tipo</th>
                <th>Contraparte</th>
                <th>Descrição</th>
                <th>Banco</th>
                <th class="val-cell">Valor</th>
                <th class="action-cell" scope="col" aria-label="Ações"></th>
              </tr>
            </thead>
            <tbody>
              {#each pageRows as tx (tx.id)}
                <tr class:tr-own={tx.propria}>
                  <td class="mono date-cell">{fmtDate(tx.data)}</td>
                  <td>
                    <span class="badge tipo-{tx.tipo}">
                      {tx.tipo === 'entrada' ? 'Entrada' : 'Saída'}
                    </span>
                  </td>
                  <td class="cp-cell">
                    <span class="cp-name">{tx.destinatario}</span>
                    {#if tx.propria}
                      <span class="badge b-own">própria</span>
                    {/if}
                  </td>
                  <td class="desc-cell">
                    <span class="desc-text" title={tx.descricao}>{tx.descricao}</span>
                    {#if tx.original}
                      <details class="original"><summary>Dados originais</summary>{tx.original}</details>
                    {/if}
                    <Rotulos value={tx} />
                  </td>
                  <td>{@render bancoBadge(tx.banco_origem)}</td>
                  <td class="mono val-cell {tx.valorEmCentavos >= 0 ? 'val-pos' : 'val-neg'}">
                    {fmtSignedValue(tx.valorEmCentavos)}
                  </td>
                  <td class="action-cell">{@render editTransaction(tx, false)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        {@render paginationNav()}
      </div>

      <!-- Lista Compacta Expansível no Celular -->
      <div class="panel mobile-list-panel mobile-only">
        {@render filteredTotals()}
        {#each pageRows as tx (tx.id)}
          <details class="tx-item" class:tx-own={tx.propria}>
            <summary class="tx-summary">
              <span class="tx-main">
                <strong class="tx-name">{tx.destinatario}</strong>
                <small class="tx-sub">
                  {fmtDate(tx.data)} · {tx.banco_origem}
                  {#if tx.propria}
                    · <span class="own-inline">própria</span>
                  {/if}
                </small>
              </span>
              <span class="tx-right">
                <span class="mono tx-amount {tx.valorEmCentavos >= 0 ? 'val-pos' : 'val-neg'}">
                  {fmtSignedValue(tx.valorEmCentavos)}
                </span>
                <span class="tx-chevron" aria-hidden="true">⌄</span>
              </span>
            </summary>
            <div class="tx-details">
              <p class="tx-desc">{tx.descricao}</p>
              {#if tx.original}<p class="original">{tx.original}</p>{/if}
              <Rotulos value={tx} />
              <div class="tx-badges">
                <span class="badge tipo-{tx.tipo}">{tx.tipo === 'entrada' ? 'Entrada' : 'Saída'}</span>
                {@render bancoBadge(tx.banco_origem)}
                {#if tx.propria}
                  <span class="badge b-own">Própria conta</span>
                {/if}
              </div>
              {@render editTransaction(tx, true)}
            </div>
          </details>
        {/each}
        {@render paginationNav()}
      </div>
    {/if}
  </section>
{/if}

<style>
  .original { font-size: 13px; color: var(--muted); white-space: normal; overflow-wrap: anywhere }
  .original summary { cursor: pointer }
  .bank-name { white-space: normal; overflow-wrap: anywhere; max-width: 100%; color: var(--blue); background: #7cb4f814 }
  .tools select[aria-label="Banco"] { max-width: min(210px, 100%); text-overflow: ellipsis }
  .section-header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }

  .section-title {
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.2px;
  }

  .section-count {
    color: var(--muted);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }

  .filters-panel {
    margin-bottom: 12px;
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

  .tools > input:hover,
  .tools > select:hover,
  .tools > .clear-btn:hover:not(:disabled) {
    border-color: var(--border-hero);
  }

  @media (width > 760px) {
    .search-input {
      flex: 1 1 220px;
      min-width: 220px;
    }

    .tools > select,
    .tools > .clear-btn {
      flex: 0 0 auto;
    }

    .sort-filter {
      flex: 0 0 134px;
      width: 134px;
    }

    .label-filter { flex: 0 0 120px; }

    .value-filter {
      flex: 0 0 144px;
      width: 144px;
    }
  }

  .clear-btn {
    background: transparent;
    color: var(--muted);
    font-size: 13px;
    padding: 9px 14px;
    white-space: nowrap;
  }

  .clear-btn:hover:not(:disabled) {
    color: var(--text);
  }

  /* ── Totais filtrados ── */
  .totals-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    padding: 8px 0;
    font-size: 13px;
  }

  .table-panel .totals-bar {
    padding-inline: 14px;
    border-bottom: 1px solid var(--border);
  }

  .mobile-list-panel .totals-bar {
    border-bottom: 1px solid var(--border);
  }

  .totals-label {
    color: var(--muted);
  }

  .totals-values {
    display: flex;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
    justify-content: flex-end;
    margin-inline-start: auto;
    font-weight: 600;
  }

  .val-pos {
    color: var(--green);
  }

  .val-neg {
    color: var(--red);
  }

  /* ── Tabela Desktop ── */
  .table-panel {
    padding: 0;
    overflow: hidden;
  }

  .table-wrap {
    max-height: 68vh;
    overflow: auto;
    scrollbar-gutter: stable;
  }

  .tx-table {
    width: 100%;
    border-collapse: collapse;
    text-align: left;
    font-size: 14px;
  }

  .tx-table thead {
    position: sticky;
    top: 0;
    z-index: 5;
    background: var(--surface);
  }

  .tx-table th,
  .tx-table td {
    padding: 12px 14px;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }

  .tx-table th {
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
    white-space: nowrap;
  }

  .tx-table .val-cell {
    text-align: right;
    white-space: nowrap;
  }

  .tx-table .action-cell {
    width: 49px;
    padding: 0 5px 0 0;
    text-align: center;
  }

  .classify {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 44px;
    height: 44px;
    padding: 0;
    vertical-align: middle;
    color: var(--muted);
    background: transparent;
    border: 0;
  }

  .classify:hover,
  .classify:focus-visible { color: var(--accent); }
  .classify:focus-visible { outline-offset: -3px; }

  .classify.mobile {
    align-self: flex-start;
    gap: 8px;
    width: auto;
    padding-inline: 8px;
    font-size: 14px;
  }

  .tx-table tbody tr:last-child td {
    border-bottom: none;
  }

  .tx-table tbody tr:hover td {
    background: var(--surface2);
  }

  .tr-own td {
    background: rgba(237, 196, 78, 0.04);
  }

  .tr-own:hover td {
    background: rgba(237, 196, 78, 0.08) !important;
  }

  .date-cell {
    font-size: 13px;
    white-space: nowrap;
    color: var(--muted);
  }

  .cp-cell {
    font-weight: 500;
    max-width: 260px;
  }

  .cp-name {
    margin-right: 6px;
    overflow-wrap: anywhere;
  }

  .desc-cell {
    color: var(--muted);
    width: 28%;
    max-width: 320px;
  }

  .desc-text {
    display: block;
    contain: inline-size;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  td.val-cell {
    font-weight: 700;
    font-size: 14px;
  }

  /* Reserve espaço para o valor quando os rótulos ocuparem mais linhas. */
  @media (760px < width <= 1000px) {
    .tx-table th,
    .tx-table td { padding-inline: 7px; }
    .desc-cell { max-width: clamp(90px, calc(100vw - 660px), 260px); }
    .cp-cell { min-width: 105px; }
  }

  /* ── Visibilidade Desktop vs Mobile ── */
  .mobile-only {
    display: none;
  }

  /* ── Paginação ── */
  .pagination {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 12px;
    border-top: 1px solid var(--border);
    background: var(--surface);
    flex-wrap: wrap;
  }

  .pb {
    background: transparent;
    border: 1px solid var(--border-input);
    padding: 8px 13px;
    min-width: 44px;
    min-height: 44px;
    border-radius: 8px;
    font-family: var(--font-mono);
    font-size: 13px;
    color: var(--muted);
  }

  .pb:hover:not(:disabled) {
    color: var(--text);
    border-color: var(--accent);
  }

  .pb.active {
    background: var(--accent);
    color: var(--accent-ink);
    border-color: var(--accent);
    font-weight: 700;
  }

  .pi {
    font-family: var(--font-mono);
    font-size: 13px;
    color: var(--muted);
    padding: 0 4px;
  }

  @media (max-width: 760px) {
    .desktop-only {
      display: none;
    }

    .mobile-only {
      display: block;
    }

    .section-title {
      font-size: 20px;
    }

    /* ── Filtros recolhíveis no celular ── */
    .mobile-filters {
      margin-bottom: 10px;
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
      transform: rotateX(180deg);
    }

    .chevron {
      color: var(--muted);
      transition: transform .15s;
    }

    .tools {
      gap: 8px;
    }

    .tools > * {
      flex: 1 1 100%;
      max-width: 100%;
      width: 100%;
    }

    /* ── Lista expansível compacta no celular ── */
    .mobile-list-panel {
      padding: 4px 14px;
    }

    .tx-item {
      border-bottom: 1px solid var(--border);
    }

    .tx-item:last-of-type {
      border-bottom: none;
    }

    .tx-summary {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      list-style: none;
      padding: 12px 0;
      min-height: 54px;
      cursor: pointer;
    }

    .tx-summary::-webkit-details-marker {
      display: none;
    }

    .tx-main {
      min-width: 0;
      flex: 1 1 auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .tx-name {
      font-size: 14px;
      font-weight: 600;
      color: var(--text);
      overflow-wrap: anywhere;
      line-height: 1.35;
    }

    .tx-sub {
      overflow-wrap: anywhere;
      font-size: 12px;
      color: var(--muted);
      line-height: 1.3;
    }

    .own-inline {
      color: var(--accent);
      font-weight: 600;
    }

    .tx-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .tx-amount {
      font-size: 14px;
      font-weight: 700;
      white-space: nowrap;
    }

    .tx-chevron {
      color: var(--muted);
      font-size: 13px;
      transition: transform .15s;
    }

    .tx-item[open] .tx-chevron {
      transform: rotateX(180deg);
    }

    .tx-details {
      padding: 0 0 12px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .tx-desc {
      font-size: 13px;
      color: var(--muted);
      line-height: 1.5;
      overflow-wrap: anywhere;
    }

    .tx-badges {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }

    .pagination {
      margin: 0 -14px -4px;
    }
  }
</style>
