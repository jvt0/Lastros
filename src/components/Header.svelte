<script lang="ts">
  interface Props {
    totalTransacoes: number
    totalArquivos: number
    showStatus?: boolean
    canExport?: boolean
    onexport?: () => void
  }

  const { totalTransacoes, totalArquivos, showStatus = true, canExport = false, onexport }: Props = $props()

  const loaded = $derived(totalTransacoes > 0)

  const badgeText = $derived(
    loaded
      ? `${totalTransacoes.toLocaleString('pt-BR')} ${totalTransacoes === 1 ? 'transação' : 'transações'} · ${totalArquivos.toLocaleString('pt-BR')} ${totalArquivos === 1 ? 'arquivo' : 'arquivos'}`
      : 'Nenhum extrato'
  )
</script>

<header class="site-header">
  <div class="shell top">
    <div class="brand-wrap">
      <div class="brand">Lastros<span class="brand-dot">.</span></div>
      <small class="brand-sub">Análise de extratos bancários</small>
    </div>

    <div class="header-actions">
      {#if showStatus}
        <small class="status-text" class:loaded>{badgeText}</small>
      {/if}
      {#if canExport && onexport}
        <button type="button" class="export-btn" onclick={onexport}>
          ↓ Exportar CSV
        </button>
      {/if}
    </div>
  </div>
</header>

<style>
  .site-header {
    border-bottom: 1px solid #292c32;
    background: var(--bg);
  }

  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    padding-top: 18px;
    padding-bottom: 18px;
  }

  .brand-wrap {
    min-width: 0;
  }

  .brand {
    font-size: 26px;
    font-weight: 750;
    letter-spacing: -1px;
    color: var(--accent);
    line-height: 1.1;
  }

  .brand-dot {
    color: var(--muted);
  }

  .brand-sub {
    display: block;
    color: var(--muted);
    font-size: 13px;
    margin-top: 2px;
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
  }

  .status-text {
    color: var(--muted);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
  }

  .status-text.loaded {
    color: var(--text);
  }

  .export-btn {
    font-size: 14px;
    font-weight: 600;
    padding: 9px 14px;
    white-space: nowrap;
  }

  @media (max-width: 760px) {
    .top {
      gap: 10px;
      padding-top: 14px;
      padding-bottom: 14px;
    }

    .brand {
      font-size: 24px;
    }

    .brand-sub {
      font-size: 12px;
    }

    .header-actions {
      gap: 10px;
      width: 100%;
      justify-content: space-between;
    }

    .export-btn {
      font-size: 13px;
      padding: 8px 12px;
    }
  }
</style>
