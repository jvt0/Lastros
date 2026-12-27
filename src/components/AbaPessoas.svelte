<script lang="ts">
  import type { Transaction } from '../domain/types'
  import { buildCounterpartyAnalytics, type CounterpartySummary } from '../analytics/counterparties'
  import { formatMoney } from '../utils/money'

  interface Props {
    transactions: Transaction[]
    ongoUpload: () => void
  }

  const { transactions, ongoUpload }: Props = $props()

  let search = $state('')
  let filterRecurrence = $state<'all' | 'recurring'>('all')
  let filterAccount = $state<'all' | 'third' | 'own'>('all')
  let sortKey = $state<'volume' | 'freq' | 'sent' | 'received'>('volume')

  const analytics = $derived(buildCounterpartyAnalytics(transactions))

  function compareBigIntDesc(a: bigint, b: bigint): number {
    if (a === b) return 0
    return b > a ? 1 : -1
  }

  const filtered = $derived.by(() => {
    const query = search.trim().toLowerCase()
    const items = analytics.counterparties.filter((cp) => {
      if (filterRecurrence === 'recurring' && cp.transactionCount < 2) return false
      if (filterAccount === 'third' && cp.ownTransfer) return false
      if (filterAccount === 'own' && !cp.ownTransfer) return false
      if (query && !cp.displayName.toLowerCase().includes(query)) return false
      return true
    })

    return items.sort((a, b) => {
      if (sortKey === 'freq') {
        return b.transactionCount - a.transactionCount || compareBigIntDesc(a.volumeUnits, b.volumeUnits)
      }
      if (sortKey === 'sent') {
        return compareBigIntDesc(a.sentUnits, b.sentUnits) || b.transactionCount - a.transactionCount
      }
      if (sortKey === 'received') {
        return compareBigIntDesc(a.receivedUnits, b.receivedUnits) || b.transactionCount - a.transactionCount
      }
      return compareBigIntDesc(a.volumeUnits, b.volumeUnits) || b.transactionCount - a.transactionCount
    })
  })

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
</script>

{#if transactions.length === 0}
  <div class="empty-state">
    <div class="empty-icon">👤</div>
    <div class="empty-title">Nenhum extrato carregado</div>
    <div class="empty-sub">
      Carregue seus extratos para ver o ranking<br>
      de pessoas e entidades com quem voce transacionou.
    </div>
    <button type="button" class="empty-btn" onclick={ongoUpload}>
      Adicionar extratos
    </button>
  </div>
{:else}
  <div class="pessoas-controls">
    <div class="cg">
      <label class="cl" for="p-freq">Frequencia</label>
      <select id="p-freq" bind:value={filterRecurrence}>
        <option value="all">Todas</option>
        <option value="recurring">Recorrentes (2+)</option>
      </select>
    </div>

    <div class="cg">
      <label class="cl" for="p-conta">Titularidade</label>
      <select id="p-conta" bind:value={filterAccount}>
        <option value="all">Todas</option>
        <option value="third">Terceiros</option>
        <option value="own">Propria conta</option>
      </select>
    </div>

    <div class="cg">
      <label class="cl" for="p-search">Buscar</label>
      <input
        id="p-search"
        type="text"
        placeholder="Nome da contraparte..."
        bind:value={search}
        style="min-width:200px"
      />
    </div>

    <div class="sort-group">
      <span class="cl">Ordenar por</span>
      <div class="sort-btns">
        <button type="button" class="sb" class:active={sortKey === 'volume'} onclick={() => (sortKey = 'volume')}>Maior volume</button>
        <button type="button" class="sb" class:active={sortKey === 'freq'} onclick={() => (sortKey = 'freq')}>Mais frequentes</button>
        <button type="button" class="sb" class:active={sortKey === 'sent'} onclick={() => (sortKey = 'sent')}>Mais enviados</button>
        <button type="button" class="sb" class:active={sortKey === 'received'} onclick={() => (sortKey = 'received')}>Mais recebidos</button>
      </div>
    </div>
  </div>

  <div class="count-info">
    <span>
      {filtered.length.toLocaleString('pt-BR')} contraparte(s) · {analytics.recurringCount.toLocaleString('pt-BR')} recorrente(s)
    </span>
    <span class="totals">
      <span style="color:var(--green)">+{formatMoney(filteredTotals.received, 'BRL')}</span>
      <span style="color:var(--red)">-{formatMoney(filteredTotals.sent, 'BRL')}</span>
    </span>
  </div>

  {#if filtered.length === 0}
    <div class="empty-state">
      <div class="empty-title">Nenhuma contraparte encontrada</div>
      <div class="empty-sub">Ajuste os filtros para exibir as contrapartes registradas.</div>
    </div>
  {:else}
    {#each filtered as cp, index (cp.key)}
      <div class="pessoa-card">
        <div class="pessoa-header">
          <span class="rank">#{index + 1}</span>
          <span class="pessoa-nome">{cp.displayName}</span>
          {#if cp.transactionCount >= 2}
            <span class="badge b-rec">{cp.transactionCount}x</span>
          {/if}
          {#if cp.ownTransfer}
            <span class="badge-own-sm">própria</span>
          {/if}
          {#each cp.banks as banco (banco)}
            {#if banco === 'Nubank'}
              <span class="badge b-nu">Nubank</span>
            {:else if banco === 'Inter'}
              <span class="badge b-inter">Inter</span>
            {:else}
              <span class="badge">{banco}</span>
            {/if}
          {/each}
        </div>

        <div class="pessoa-stats">
          <div class="ps">
            <span class="ps-label">Frequencia</span>
            <span class="ps-val">{cp.transactionCount} ({cp.incomingCount}E / {cp.outgoingCount}S)</span>
          </div>
          <div class="ps">
            <span class="ps-label">Enviado</span>
            <span class="ps-val val-red">-{formatMoney(cp.sentUnits, 'BRL')}</span>
          </div>
          <div class="ps">
            <span class="ps-label">Recebido</span>
            <span class="ps-val val-green">+{formatMoney(cp.receivedUnits, 'BRL')}</span>
          </div>
          <div class="ps">
            <span class="ps-label">Saldo liquido</span>
            <span class="ps-val {cp.netUnits >= 0n ? 'val-green' : 'val-red'}">
              {cp.netUnits >= 0n ? '+' : '-'}{formatMoney(cp.netUnits >= 0n ? cp.netUnits : -cp.netUnits, 'BRL')}
            </span>
          </div>
          <div class="ps">
            <span class="ps-label">Periodo</span>
            <span class="ps-val val-muted">
              {cp.firstDate === cp.lastDate ? fmtDate(cp.firstDate) : `${fmtDate(cp.firstDate)} – ${fmtDate(cp.lastDate)}`}
            </span>
          </div>
        </div>

        <div class="pessoa-bar">
          <div class="pessoa-bar-fill" style="width:{barWidthPct(cp, maxFilteredVolume)}%"></div>
        </div>
      </div>
    {/each}
  {/if}
{/if}

<style>
  .pessoas-controls {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
    align-items: flex-end;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 13px 17px;
    margin-bottom: 16px;
  }
  .cg { display: flex; flex-direction: column; gap: 4px; }
  .cl {
    font-size: 10px;
    font-family: 'IBM Plex Mono', monospace;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: .6px;
  }
  select,
  input[type='text'] {
    background: var(--bg);
    border: 1px solid var(--border);
    color: var(--text);
    padding: 7px 10px;
    border-radius: 6px;
    font-family: 'IBM Plex Mono', monospace;
    font-size: 12px;
    outline: none;
    transition: border .15s;
  }
  select:focus, input:focus { border-color: var(--accent); }

  .sort-group { display: flex; flex-direction: column; gap: 4px; margin-left: auto; }
  .sort-btns  { display: flex; gap: 5px; flex-wrap: wrap; }
  .sb {
    background: var(--bg);
    border: 1px solid var(--border);
    padding: 7px 12px;
    border-radius: 6px;
    cursor: pointer;
    font-family: 'IBM Plex Mono', monospace;
    font-size: 11px;
    font-weight: 600;
    color: var(--muted);
    transition: all .15s;
    white-space: nowrap;
  }
  .sb.active { background: var(--accent); color: #000; border-color: var(--accent); }
  .sb:hover:not(.active) { color: var(--text); border-color: var(--muted); }

  .count-info {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 10px;
  }
  .count-info span {
    font-family: 'IBM Plex Mono', monospace;
    font-size: 11px;
    color: var(--muted);
  }
  .totals { display: flex; gap: 18px; }

  .pessoa-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 13px 16px;
    margin-bottom: 7px;
    transition: border .15s;
  }
  .pessoa-card:hover { border-color: var(--accent); }
  .pessoa-header { display: flex; align-items: center; gap: 10px; margin-bottom: 7px; flex-wrap: wrap; }
  .pessoa-nome {
    font-weight: 600;
    font-size: 13.5px;
    flex: 1;
    min-width: 140px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rank { font-family: 'IBM Plex Mono', monospace; font-size: 12px; color: var(--muted); min-width: 30px; }

  .badge {
    display: inline-block;
    padding: 2px 7px;
    border-radius: 4px;
    font-size: 10px;
    font-family: 'IBM Plex Mono', monospace;
    font-weight: 600;
    white-space: nowrap;
  }
  .b-nu    { background: #8c56e618; color: #b892ff; border: 1px solid #8c56e640; }
  .b-inter { background: #ff6b2218; color: #ff9966; border: 1px solid #ff6b2240; }
  .b-rec   { background: #5b9cf618; color: var(--blue); border: 1px solid #5b9cf640; }
  .badge-own-sm {
    display: inline-block;
    padding: 1px 7px;
    border-radius: 4px;
    font-size: 10px;
    font-family: 'IBM Plex Mono', monospace;
    background: #f0c04018;
    color: var(--accent);
    border: 1px solid #f0c04050;
  }

  .pessoa-stats { display: flex; gap: 18px; flex-wrap: wrap; }
  .ps { display: flex; flex-direction: column; }
  .ps-label {
    font-size: 10px;
    color: var(--muted);
    font-family: 'IBM Plex Mono', monospace;
    text-transform: uppercase;
    letter-spacing: .5px;
  }
  .ps-val { font-family: 'IBM Plex Mono', monospace; font-size: 13px; font-weight: 600; }
  .val-green { color: var(--green); }
  .val-red   { color: var(--red); }
  .val-muted { color: var(--muted); font-weight: 400; font-size: 12px; }

  .pessoa-bar { height: 3px; border-radius: 2px; margin-top: 9px; background: var(--border); }
  .pessoa-bar-fill { height: 3px; border-radius: 2px; background: var(--accent); }
</style>
