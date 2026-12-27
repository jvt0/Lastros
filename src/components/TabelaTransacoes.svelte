<script lang="ts">
  import type { TransacaoView } from '../stores/financeStore.svelte'
  import { parseBrlAmount } from '../normalization/amount'
  import { formatMoney, summarizeAmounts } from '../utils/money'

  interface Props {
    transacoes: TransacaoView[]
    totalArquivos?: number
    ongoUpload: () => void
  }

  const { transacoes, totalArquivos = 0, ongoUpload }: Props = $props()

  const PAGE_SIZE = 200

  // ── Filtros ──────────────────────────────────────────────────
  let filterBanco   = $state('')
  let filterTipo    = $state('')
  let filterPropria = $state('')
  let filterMinVal  = $state('')
  let search        = $state('')

  // ── Ordenação ────────────────────────────────────────────────
  let sortChoice = $state<'date-desc' | 'date-asc' | 'val-desc' | 'val-asc'>('date-desc')

  // ── Paginação ────────────────────────────────────────────────
  let page = $state(0)
  function resetPage() { page = 0 }

  // ── Contagem de filtros ativos ───────────────────────────────
  const activeFilterCount = $derived(
    (filterBanco ? 1 : 0) +
    (filterTipo ? 1 : 0) +
    (filterPropria ? 1 : 0) +
    (filterMinVal ? 1 : 0) +
    (search.trim() ? 1 : 0) +
    (sortChoice !== 'date-desc' ? 1 : 0)
  )

  function clearFilters() {
    filterBanco = ''
    filterTipo = ''
    filterPropria = ''
    filterMinVal = ''
    search = ''
    sortChoice = 'date-desc'
    resetPage()
  }

  // ── Pipeline de filtros nomeados ─────────────────────────────
  const byBanco = $derived(
    filterBanco
      ? transacoes.filter(t => t.banco_origem === filterBanco)
      : transacoes
  )

  const byTipo = $derived(
    filterTipo === 'entrada' ? byBanco.filter(t => t.valorEmCentavos > 0) :
    filterTipo === 'saida'   ? byBanco.filter(t => t.valorEmCentavos < 0) :
    byBanco
  )

  const byPropria = $derived(
    filterPropria === 'sim' ? byTipo.filter(t =>  t.propria) :
    filterPropria === 'nao' ? byTipo.filter(t => !t.propria) :
    byTipo
  )

  const minCentavos = $derived.by(() => {
    if (!filterMinVal) return 0
    try {
      return parseBrlAmount(filterMinVal, '.').signedUnits
    } catch {
      return 0
    }
  })
  const byMinVal = $derived(byPropria.filter(t => Math.abs(t.valorEmCentavos) >= minCentavos))

  const bySearch = $derived(
    search
      ? byMinVal.filter(t => {
          const q = search.toLowerCase()
          return t.destinatario.toLowerCase().includes(q)
              || t.descricao.toLowerCase().includes(q)
        })
      : byMinVal
  )

  const sorted: TransacaoView[] = $derived.by(() => {
    const rows = [...bySearch]
    if (sortChoice === 'date-desc' || sortChoice === 'date-asc') {
      return rows.sort((a, b) =>
        sortChoice === 'date-desc'
          ? b.data.localeCompare(a.data)
          : a.data.localeCompare(b.data)
      )
    }
    return rows.sort((a, b) =>
      sortChoice === 'val-desc'
        ? Math.abs(b.valorEmCentavos) - Math.abs(a.valorEmCentavos)
        : Math.abs(a.valorEmCentavos) - Math.abs(b.valorEmCentavos)
    )
  })

  // ── Métricas e paginação derivadas ───────────────────────────
  const totalPages = $derived(Math.max(1, Math.ceil(sorted.length / PAGE_SIZE)))
  const pageRows   = $derived(sorted.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE))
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
    <span class="badge">{banco}</span>
  {/if}
{/snippet}

{#snippet filterControls(prefix: string)}
  <div class="tools">
    <input
      id="{prefix}-search"
      class="search-input"
      type="text"
      placeholder="Buscar nome ou descrição"
      aria-label="Buscar nome ou descrição"
      bind:value={search}
      oninput={resetPage}
    />

    <select
      id="{prefix}-banco"
      aria-label="Banco"
      bind:value={filterBanco}
      onchange={resetPage}
    >
      <option value="">Todos os bancos</option>
      <option value="Inter">Inter</option>
      <option value="Nubank">Nubank</option>
    </select>

    <select
      id="{prefix}-tipo"
      aria-label="Tipo"
      bind:value={filterTipo}
      onchange={resetPage}
    >
      <option value="">Todos os tipos</option>
      <option value="entrada">Entradas</option>
      <option value="saida">Saídas</option>
    </select>

    <select
      id="{prefix}-propria"
      aria-label="Conta"
      bind:value={filterPropria}
      onchange={resetPage}
    >
      <option value="">Todas as contas</option>
      <option value="sim">Própria conta</option>
      <option value="nao">Terceiros</option>
    </select>

    <input
      id="{prefix}-minval"
      class="minval-input"
      type="number"
      placeholder="Valor mín. (R$)"
      aria-label="Valor mínimo em reais"
      min="0"
      step="0.01"
      value={filterMinVal}
      oninput={(event) => { filterMinVal = event.currentTarget.value; resetPage() }}
    />

    <select
      id="{prefix}-sort"
      aria-label="Ordenação"
      bind:value={sortChoice}
      onchange={resetPage}
    >
      <option value="date-desc">Mais recentes</option>
      <option value="date-asc">Mais antigas</option>
      <option value="val-desc">Maior valor</option>
      <option value="val-asc">Menor valor</option>
    </select>

    {#if activeFilterCount > 0}
      <button type="button" class="clear-btn" onclick={clearFilters}>
        Limpar
      </button>
    {/if}
  </div>
{/snippet}

{#snippet paginationNav()}
  {#if totalPages > 1}
    <nav class="pagination" aria-label="Paginação">
      <button type="button" class="pb" aria-label="Página anterior" disabled={page === 0} onclick={() => page--}>&#8592;</button>

      {#each { length: totalPages } as _, i (i)}
        {#if i === 0 || i === totalPages - 1 || Math.abs(i - page) <= 2}
          <button type="button" class="pb" class:active={i === page} onclick={() => (page = i)}>
            {i + 1}
          </button>
        {:else if Math.abs(i - page) === 3}
          <span class="pi">…</span>
        {/if}
      {/each}

      <button type="button" class="pb" aria-label="Próxima página" disabled={page === totalPages - 1} onclick={() => page++}>&#8594;</button>
    </nav>
  {/if}
{/snippet}

<!-- ── Template ─────────────────────────────────────────────── -->

{#if transacoes.length === 0}
  <div class="empty-state">
    <svg class="empty-svg" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M3 7h7l2 2h9v11H3zM12 16v-5m-3 3 3-3 3 3"/>
    </svg>
    <h1 class="empty-title">Nenhum extrato carregado</h1>
    <p class="empty-sub">Importe extratos CSV do Inter ou Nubank para visualizar e analisar suas transações.</p>
    <button type="button" class="empty-btn" onclick={ongoUpload}>
      Adicionar extratos
    </button>
  </div>
{:else}
  <section aria-label="Lista de transações">
    <div class="section-header">
      <h2 class="section-title">Transações</h2>
      <small class="section-count">
        {sorted.length.toLocaleString('pt-BR')} {sorted.length === 1 ? 'lançamento' : 'lançamentos'}
        {#if totalArquivos > 0}
          · {totalArquivos.toLocaleString('pt-BR')} {totalArquivos === 1 ? 'arquivo' : 'arquivos'}
        {/if}
      </small>
    </div>

    <!-- Filtros Desktop -->
    <div class="panel desktop-only filters-panel">
      {@render filterControls('desk')}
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
        {@render filterControls('mob')}
      </div>
    </details>

    <!-- Totais filtrados -->
    <div class="totals-bar">
      <span class="totals-label">Totais filtrados</span>
      <div class="totals-values">
        <span class="mono val-pos">+{formatMoney(totals.incoming, 'BRL')}</span>
        <span class="mono val-neg">−{formatMoney(totals.outgoing, 'BRL')}</span>
      </div>
    </div>

    {#if sorted.length === 0}
      <div class="empty-state">
        <h3 class="empty-title">Nenhuma transação encontrada</h3>
        <p class="empty-sub">Ajuste ou limpe os filtros selecionados para exibir os lançamentos.</p>
        <button type="button" class="clear-btn" onclick={clearFilters}>Limpar filtros</button>
      </div>
    {:else}
      <!-- Tabela Desktop -->
      <div class="panel table-panel desktop-only">
        <div class="table-wrap">
          <table class="tx-table">
            <thead>
              <tr>
                <th>Data</th>
                <th>Tipo</th>
                <th>Contraparte</th>
                <th>Descrição</th>
                <th>Banco</th>
                <th>Valor</th>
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
                  <td class="desc-cell" title={tx.descricao}>{tx.descricao}</td>
                  <td>{@render bancoBadge(tx.banco_origem)}</td>
                  <td class="mono val-cell {tx.valorEmCentavos >= 0 ? 'val-pos' : 'val-neg'}">
                    {fmtSignedValue(tx.valorEmCentavos)}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        {@render paginationNav()}
      </div>

      <!-- Lista Compacta Expansível no Celular -->
      <div class="panel mobile-list-panel mobile-only">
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
              <div class="tx-badges">
                <span class="badge tipo-{tx.tipo}">{tx.tipo === 'entrada' ? 'Entrada' : 'Saída'}</span>
                {@render bancoBadge(tx.banco_origem)}
                {#if tx.propria}
                  <span class="badge b-own">Própria conta</span>
                {/if}
              </div>
            </div>
          </details>
        {/each}
        {@render paginationNav()}
      </div>
    {/if}
  </section>
{/if}

<style>
  .section-header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-bottom: 12px;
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

  .minval-input {
    width: 145px;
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

  /* ── Totais filtrados ── */
  .totals-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 12px;
    padding: 0 2px;
    font-size: 13px;
  }

  .totals-label {
    color: var(--muted);
  }

  .totals-values {
    display: flex;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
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
    overflow-x: auto;
    max-height: 68vh;
    overflow-y: auto;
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

  .tx-table th:last-child,
  .tx-table td:last-child {
    text-align: right;
    white-space: nowrap;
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
    max-width: 320px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .val-cell {
    font-weight: 700;
    font-size: 14px;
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
      transform: rotate(180deg);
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
