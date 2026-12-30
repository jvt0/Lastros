<script lang="ts">
  import { onMount } from 'svelte'
  import Header from './components/Header.svelte'
  import Tabs, { type TabId } from './components/Tabs.svelte'
  import ResumoCards from './components/ResumoCards.svelte'
  import TabelaTransacoes from './components/TabelaTransacoes.svelte'
  import AbaPessoas from './components/AbaPessoas.svelte'
  import AbaPadroes from './components/AbaPadroes.svelte'
  import UploadZone from './components/UploadZone.svelte'
  import { financeStore } from './stores/financeStore.svelte'
  import { exportLocalBackup } from './utils/export'
  import { summarizeAmounts } from './utils/money'
  import { buildSummaryAnalytics } from './analytics/summary'

  onMount(financeStore.watchGeneration)

  // ── Navegação ─────────────────────────────────────────────────
  let activeTab = $state<TabId>('transacoes')
  let importPending = $state(false)

  // ── Métricas derivadas do store real ──────────────────────────
  const totalTransacoes = $derived(financeStore.transacoes.length)
  const summary = $derived(summarizeAmounts(financeStore.transacoes.map(tx => tx.valorEmCentavos)))
  const analyticsSummary = $derived(buildSummaryAnalytics(financeStore.transactions))

  // ── Toast ─────────────────────────────────────────────────────
  let toastMsg     = $state('')
  let toastColor   = $state('var(--green)')
  let toastVisible = $state(false)

  function showToast(msg: string, color = 'var(--green)') {
    toastMsg = msg; toastColor = color; toastVisible = true
    setTimeout(() => (toastVisible = false), 3500)
  }

  // ── Handlers UploadZone → store ───────────────────────────────
  const hasRules = $derived(financeStore.classifications.transactions.size + financeStore.classifications.counterparties.size > 0)

  const hasDecisions = $derived(financeStore.suspendedPairs > 0 || financeStore.overlapHistory.length > 0)

  async function handleRemove(id: string) {
    if ((hasRules || hasDecisions) && !window.confirm('Remover este extrato? Movimentações presentes em outros extratos serão mantidas. Ajustes e decisões sem vínculos serão apagados.')) return
    if (await financeStore.removeFile(id)) showToast('Arquivo removido')
  }

  async function handleClearAll() {
    if (financeStore.hasCatalog) {
      if (!window.confirm('Apagar todos os extratos, decisões, classificações, instituições e contas deste navegador?')) return
    } else if ((hasRules || hasDecisions) && !window.confirm('Remover todos os extratos e apagar as decisões e classificações deste navegador?')) return
    if (await financeStore.clearAll()) showToast('Base local removida')
  }

  async function handleExportCsv() {
    try {
      const exported = exportLocalBackup(await financeStore.transactionsForCsv())
      if (exported > 0) {
        showToast(`${exported.toLocaleString('pt-BR')} transações exportadas em CSV`)
      }
    } catch {
      showToast('Falha ao exportar CSV', 'var(--red)')
    }
  }
</script>

<Header
  {totalTransacoes}
  totalArquivos={financeStore.arquivos.length}
  showStatus={!financeStore.stale && !financeStore.initialLoading && !financeStore.dataError}
  canExport={!financeStore.loading && !financeStore.stale && !financeStore.dataError && financeStore.transactions.length > 0}
  onexport={handleExportCsv}
/>

<main class="shell">
  <Tabs active={activeTab} onchange={(tab) => (activeTab = tab)} />

  {#if !financeStore.stale && financeStore.dataError}
    <div class="feedback-error" role="alert">{financeStore.dataError}</div>
  {/if}
  {#if !financeStore.stale && !financeStore.dataError && financeStore.suspendedPairs}
    <div class="feedback-error" role="alert">
      Há horários ou saldos incompatíveis em sobreposições anteriores.
      Pares suspensos e contados separadamente — {financeStore.suspendedPairs}.
      Desfaça essas uniões para retomar a revisão e gerar um backup.
      <button type="button" disabled={financeStore.loading} onclick={() => {
        if (window.confirm('Desfazer as uniões suspensas e manter os lançamentos separados?'))
          void financeStore.undoConflicts()
      }}>Desfazer uniões incompatíveis</button>
    </div>
  {/if}
  {#if !financeStore.stale && !financeStore.dataError && financeStore.ownershipConflict}
    <div class="feedback-error" role="alert">
      Os extratos divergem sobre a titularidade. Cada movimentação conta uma vez.
      Usamos a origem principal do ID bancário ou, sem ID, a primeira linha por chave.
      Transferências próprias ficam fora dos totais de terceiros.
      {#if financeStore.manualOwnershipConflict}
        Confira as decisões anteriores em Importar.
      {/if}
    </div>
  {/if}
  {#if !financeStore.stale && financeStore.error}
    <div class="feedback-error" role="alert">{financeStore.error}</div>
  {/if}

  {#if financeStore.stale}
    <div class="feedback-error" role="alert">
      A base local mudou em outra aba. Recarregue a página para acessar os dados atuais.
      <button type="button" onclick={() => window.location.reload()}>Recarregar</button>
    </div>
  {:else if !financeStore.initialLoading}
    {#if activeTab === 'transacoes'}
      {#if !financeStore.dataError}
        {#if totalTransacoes > 0}
          <ResumoCards
            {totalTransacoes}
            volume={summary.volume}
            entradas={summary.incoming}
            saidas={summary.outgoing}
            arquivos={financeStore.arquivos.length}
            pendingReview={financeStore.overlaps.length > 0}
            firstDate={analyticsSummary.firstDate}
            lastDate={analyticsSummary.lastDate}
          />
        {/if}
        <TabelaTransacoes
          transacoes={financeStore.transacoes}
          ongoUpload={() => (activeTab = 'upload')}
        />
      {/if}

    {:else if activeTab === 'pessoas'}
      {#if !financeStore.dataError}
        <AbaPessoas transactions={financeStore.transactions} ongoUpload={() => (activeTab = 'upload')} />
      {/if}

    {:else if activeTab === 'padroes'}
      {#if !financeStore.dataError}
        <AbaPadroes fileScopes={financeStore.fileScopes} transactions={financeStore.transactions} ongoUpload={() => (activeTab = 'upload')} />
      {/if}

    {/if}

    {#if activeTab === 'upload' || importPending}
      <div hidden={activeTab !== 'upload'}>
        <UploadZone
          bind:pending={importPending}
          arquivos={financeStore.arquivos}
          hasCatalog={financeStore.hasCatalog}
          onremove={handleRemove}
          onclearall={handleClearAll}
          falhas={financeStore.falhasDeImportacao}
          loading={financeStore.loading}
          onfiles={financeStore.processUpload}
          onreview={showToast}
        />
      </div>
    {/if}
  {/if}

  <footer class="app-footer">
    <span>Lastros · Processamento local no navegador · Seus extratos permanecem apenas neste dispositivo.</span>
    <span class="footer-credit">
      Desenvolvido por
      <a href="https://github.com/jvt0" target="_blank" rel="noopener noreferrer">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path d="M8 0C3.58 0 0 3.58 0 8a8 8 0 0 0 5.47 7.59c.4.07.55-.17.55-.38v-1.49c-2.22.48-2.69-.94-2.69-.94-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.81.06 1.24.83 1.24.83.72 1.23 1.87.88 2.33.67.07-.52.28-.88.51-1.08-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.13 0 0 .67-.21 2.2.82A7.66 7.66 0 0 1 8 3.86c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.11.16 1.93.08 2.13.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.74.54 1.49v2.18c0 .21.14.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
        </svg>
        jvt0
      </a>
    </span>
  </footer>
</main>

<!-- Toast global -->
<div class="toast" class:show={toastVisible} role="status" aria-live="polite">
  <div class="toast-dot" style="background:{toastColor}"></div>
  <span>{toastMsg}</span>
</div>

<style>
  .feedback-error {
    background: rgba(241, 139, 139, 0.1);
    border: 1px solid rgba(241, 139, 139, 0.35);
    color: var(--red);
    border-radius: 10px;
    padding: 12px 16px;
    margin-bottom: 18px;
    font-size: 14px;
    overflow-wrap: anywhere;
  }

  .app-footer {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 16px;
    margin-top: 32px;
    padding: 20px 0 8px;
    border-top: 1px solid var(--border);
    color: var(--muted);
    font-size: 12px;
  }

  .footer-credit {
    margin-inline-start: auto;
    white-space: nowrap;
  }

  .footer-credit a {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: inherit;
    text-decoration: none;
  }

  .footer-credit a:hover,
  .footer-credit a:focus-visible { color: var(--accent); }

  @media (max-width: 760px) {
    .footer-credit { margin-inline-start: 0; }
  }

  .toast {
    position: fixed;
    bottom: 20px;
    right: 20px;
    left: auto;
    z-index: 9999;
    background: var(--surface2);
    border: 1px solid var(--border-input);
    border-radius: 10px;
    padding: 12px 16px;
    font-family: var(--font-mono);
    font-size: 12px;
    display: flex;
    align-items: center;
    gap: 10px;
    transform: translateY(80px);
    opacity: 0;
    transition: transform .25s ease, opacity .25s ease;
    pointer-events: none;
    max-width: min(360px, calc(100vw - 32px));
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  }
  .toast.show { transform: translateY(0); opacity: 1; }
  .toast-dot  { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }

  @media (max-width: 760px) {
    .toast {
      right: 16px;
      left: 16px;
      bottom: 16px;
      max-width: none;
    }
  }
</style>
