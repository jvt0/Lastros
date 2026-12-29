<script lang="ts">
  import { formatMoney } from '../utils/money'

  interface Props {
    totalTransacoes: number
    volume: bigint
    entradas: bigint
    saidas: bigint
    arquivos: number
    pendingReview: boolean
    firstDate?: string | null
    lastDate?: string | null
  }

  const {
    totalTransacoes,
    volume,
    entradas,
    saidas,
    arquivos,
    pendingReview,
    firstDate = null,
    lastDate = null,
  }: Props = $props()

  const net = $derived(entradas - saidas)
  const netFormatted = $derived.by(() => {
    const abs = net >= 0n ? net : -net
    const sign = net < 0n ? '−' : ''
    return `${sign}${formatMoney(abs, 'BRL')}`
  })

  function fmtShortDate(iso: string): string {
    const [y, m, d] = iso.split('-')
    if (!y || !m || !d) return iso
    const months = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
    const mIdx = Number(m) - 1
    const mLabel = months[mIdx] ?? m
    return `${d} ${mLabel} ${y}`
  }

  const periodSubtitle = $derived.by(() => {
    const txLabel = `${totalTransacoes.toLocaleString('pt-BR')} ${totalTransacoes === 1 ? 'lançamento' : 'lançamentos'}`
    const fileLabel = `${arquivos.toLocaleString('pt-BR')} ${arquivos === 1 ? 'arquivo' : 'arquivos'}`
    if (firstDate && lastDate) {
      const range = firstDate === lastDate
        ? fmtShortDate(firstDate)
        : `${fmtShortDate(firstDate)} – ${fmtShortDate(lastDate)}`
      return `${range} · ${txLabel} · ${fileLabel}`
    }
    return `${txLabel} · ${fileLabel}`
  })
</script>

<section class="overview-section" aria-label="Visão geral">
  <div class="page-head">
    <h1 class="page-title">Visão geral</h1>
    <p class="page-sub">{periodSubtitle}</p>
    {#if pendingReview}
      <p class="page-sub">Os totais podem incluir duplicidades. Revise as movimentações em Importar.</p>
    {/if}
  </div>

  <div class="summary-grid">
    <div class="panel card hero">
      <small class="card-label">Resultado líquido</small>
      <div class="money card-value" class:green={net > 0n} class:red={net < 0n}>
        {netFormatted}
      </div>
    </div>

    <div class="panel card">
      <small class="card-label">Entradas</small>
      <div class="money card-value green">{formatMoney(entradas, 'BRL')}</div>
    </div>

    <div class="panel card">
      <small class="card-label">Saídas</small>
      <div class="money card-value red">{formatMoney(saidas, 'BRL')}</div>
    </div>

    <div class="panel card">
      <small class="card-label">Volume movimentado</small>
      <div class="money card-value">{formatMoney(volume, 'BRL')}</div>
    </div>
  </div>
</section>

<style>
  .overview-section {
    margin-bottom: 20px;
  }

  .overview-section .page-head {
    margin-bottom: 12px;
  }

  .summary-grid {
    display: grid;
    gap: 14px;
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .card {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    gap: 6px;
    padding-block: 14px;
  }

  .hero {
    border-color: var(--border-hero);
  }

  .card-label {
    color: var(--muted);
    font-size: 13px;
    line-height: 1.3;
  }

  .card-value {
    font-size: clamp(16px, 2vw, 24px);
    font-weight: 700;
    white-space: nowrap;
    line-height: 1.25;
  }

  .green {
    color: var(--green);
  }

  .red {
    color: var(--red);
  }

  @media (max-width: 960px) {
    .summary-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  @media (max-width: 760px) {
    .overview-section {
      margin-bottom: 16px;
    }

    .card {
      padding-block: 10px;
    }

    .summary-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }

    .hero {
      grid-column: 1 / -1;
    }

    .card-value {
      font-size: 15px;
    }

    .hero .card-value {
      font-size: clamp(22px, 6.5vw, 28px);
    }
  }

  @media (max-width: 359px) {
    .summary-grid {
      grid-template-columns: 1fr;
    }

    .card-value {
      font-size: 17px;
    }
  }
</style>
