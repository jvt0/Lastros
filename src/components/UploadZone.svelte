<script lang="ts">
  import BackupLocal from './BackupLocal.svelte'
  import RevisaoExtratos from './RevisaoExtratos.svelte'
  import type { ArquivoView } from '../stores/financeStore.svelte'

  interface Props {
    arquivos: ArquivoView[]
    hasCatalog: boolean
    falhas: ArquivoView[]
    loading: boolean
    onremove:   (id: string) => void
    onclearall: () => void
    onfiles:    (files: FileList) => void
    onreview:   (message: string) => void
  }

  const { arquivos, hasCatalog, falhas, loading, onremove, onclearall, onfiles, onreview }: Props = $props()

  let dragOver = $state(false)

  const statusLabel: Record<ArquivoView['status'], string> = {
    ok:   'Importado',
    warn: 'Aviso',
    err:  'Erro',
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault()
    dragOver = false
    if (!loading && e.dataTransfer?.files?.length) onfiles(e.dataTransfer.files)
  }

  function handleFileChange(e: Event) {
    const input = e.currentTarget as HTMLInputElement
    if (input.files?.length) onfiles(input.files)
    input.value = ''
  }
</script>

<section aria-label="Importar extratos">
  <div class="page-head">
    <h1 class="page-title">Importar extratos</h1>
    <p class="page-sub">Inter e Nubank · arquivos CSV</p>
  </div>

  <RevisaoExtratos {onreview} />

  <div class="two-grid">
    <!-- Coluna esquerda: drop zone + instruções -->
    <div class="left-col">
      <!--
        <label> é o elemento semântico correto para acionar um file input.
        O clique na label dispara o input nativo sem JavaScript adicional.
      -->
      <label
        class="panel drop-zone"
        class:drag-over={dragOver}
        class:is-loading={loading}
        for="file-upload"
        ondrop={handleDrop}
        ondragover={(e) => { e.preventDefault(); dragOver = true }}
        ondragleave={() => (dragOver = false)}
      >
        <svg class="drop-svg" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7h7l2 2h9v11H3zM12 16v-5m-3 3 3-3 3 3"/>
        </svg>
        <h2 class="drop-title">
          {loading ? 'Processando arquivos...' : 'Selecione seus extratos'}
        </h2>
        <p class="drop-sub">
          Arraste arquivos CSV ou toque para selecionar no dispositivo.
        </p>
        <div class="drop-formats">
          <span class="badge b-inter">Inter CSV</span>
          <span class="badge b-nu">Nubank CSV</span>
        </div>
        <span class="upload-cta primary-btn">
          {loading ? 'Aguarde...' : 'Selecionar arquivos'}
        </span>
      </label>

      <input
        id="file-upload"
        type="file"
        multiple
        accept=".csv"
        disabled={loading}
        class="sr-only-input"
        onchange={handleFileChange}
      />

      <div class="panel how-panel">
        <h2 class="panel-heading">Como funciona</h2>
        <ol class="how-list">
          <li><strong>Selecione ou solte</strong> um ou mais arquivos CSV do Inter ou Nubank.</li>
          <li>O formato é detectado <strong>automaticamente</strong> pelo cabeçalho.</li>
          <li>Uma movimentação confirmada em vários extratos conta uma vez. As demais ficam nos totais até sua revisão.</li>
          <li>Os dados ficam salvos neste navegador.</li>
          <li>As outras seções do Lastros refletem os dados importados.</li>
        </ol>
      </div>
    </div>

    <!-- Coluna direita: arquivos carregados + resultados sem gravação -->
    <div class="right-col">
      <div class="panel files-panel">
        <div class="files-header">
          <h2 class="panel-heading" style="margin-bottom:0">Arquivos carregados</h2>
          {#if arquivos.length > 0 || hasCatalog}
            <button
              type="button"
              class="clear-all-btn"
              disabled={loading}
              onclick={onclearall}
            >
              {hasCatalog ? 'Limpar base local' : 'Remover todos'}
            </button>
          {/if}
        </div>

        {#if arquivos.length === 0}
          <p class="uf-empty">Nenhum arquivo ainda.</p>
        {:else}
          <div class="files-list">
            {#each arquivos as arq (arq.id)}
              <div class="file-card">
                <div class="file-top">
                  <strong class="file-name" title={arq.nome}>{arq.nome}</strong>
                  <span class="uf-status uf-{arq.status}">{statusLabel[arq.status]}</span>
                </div>
                <small class="file-meta">{arq.resumo ?? arq.meta}</small>
                <div class="file-actions">
                  <button
                    type="button"
                    class="remove-file-btn"
                    disabled={loading}
                    aria-label="Remover {arq.nome}"
                    onclick={() => onremove(arq.id)}
                  >
                    Remover arquivo
                  </button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <BackupLocal />

      {#if falhas.length > 0}
        <div class="panel files-panel import-feedback" aria-live="polite">
          <h2 class="panel-heading">Resultados sem gravação</h2>
          <div class="files-list">
            {#each falhas as arq (arq.id)}
              <div class="file-card file-card-feedback">
                <div class="file-top">
                  <strong class="file-name" title={arq.nome}>{arq.nome}</strong>
                  <span class="uf-status uf-{arq.status}">{statusLabel[arq.status]}</span>
                </div>
                <small class="file-meta row-errors">{arq.meta}</small>
              </div>
            {/each}
          </div>
        </div>
      {/if}
    </div>
  </div>
</section>

<style>
  .two-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
    align-items: start;
  }

  .left-col,
  .right-col {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;
  }

  .sr-only-input {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }

  /* ── Drop zone ── */
  .drop-zone {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    border: 1px dashed var(--border-drop);
    padding: 36px 20px;
    cursor: pointer;
    transition: border-color .15s, background-color .15s;
  }

  .drop-zone:hover,
  .drop-zone.drag-over {
    border-color: var(--accent);
    background: rgba(237, 196, 78, 0.05);
  }

  .drop-zone.is-loading {
    opacity: .65;
    cursor: wait;
  }

  .drop-svg {
    width: 30px;
    height: 30px;
    stroke: var(--accent);
    fill: none;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
    margin-bottom: 10px;
  }

  .drop-title {
    font-size: 18px;
    font-weight: 650;
    margin-bottom: 6px;
    color: var(--text);
  }

  .drop-sub {
    font-size: 14px;
    color: var(--muted);
    max-width: 340px;
  }

  .drop-formats {
    display: flex;
    gap: 8px;
    justify-content: center;
    flex-wrap: wrap;
    margin-top: 12px;
  }

  .upload-cta {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-top: 18px;
    padding: 10px 20px;
    min-height: 44px;
    border-radius: 8px;
    font-size: 14px;
  }

  /* ── Como funciona ── */
  .panel-heading {
    font-size: 17px;
    font-weight: 650;
    margin-bottom: 12px;
    color: var(--text);
  }

  .how-list {
    list-style: decimal;
    padding-left: 20px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    color: var(--muted);
    font-size: 14px;
    line-height: 1.55;
  }

  .how-list strong {
    color: var(--text);
  }

  /* ── Arquivos carregados ── */
  .files-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-bottom: 14px;
  }

  .clear-all-btn {
    color: var(--red);
    font-size: 13px;
    padding: 8px 13px;
    background: var(--bg);
  }

  .clear-all-btn:hover:not(:disabled) {
    border-color: var(--red);
    background: rgba(241, 139, 139, 0.08);
  }

  .uf-empty {
    color: var(--muted);
    font-size: 14px;
    padding: 12px 0 4px;
  }

  .files-list {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .file-card {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .file-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }

  .file-name {
    font-size: 14px;
    font-weight: 600;
    overflow-wrap: anywhere;
    min-width: 0;
  }

  .file-meta {
    color: var(--muted);
    font-size: 12.5px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }

  .row-errors {
    white-space: pre-line;
    overflow-wrap: anywhere;
  }

  .file-actions {
    margin-top: 4px;
  }

  .remove-file-btn {
    font-size: 13px;
    padding: 8px 12px;
    background: var(--surface);
  }

  .remove-file-btn:hover:not(:disabled) {
    color: var(--red);
    border-color: var(--red);
  }

  .uf-status {
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 6px;
    flex-shrink: 0;
  }

  .uf-ok {
    background: rgba(112, 203, 161, 0.12);
    color: var(--green);
    border: 1px solid rgba(112, 203, 161, 0.32);
  }

  .uf-warn {
    background: rgba(237, 196, 78, 0.13);
    color: var(--accent);
    border: 1px solid rgba(237, 196, 78, 0.38);
  }

  .uf-err {
    background: rgba(241, 139, 139, 0.12);
    color: var(--red);
    border: 1px solid rgba(241, 139, 139, 0.32);
  }

  @media (max-width: 760px) {
    .two-grid {
      grid-template-columns: 1fr;
    }

    .drop-zone {
      padding: 28px 16px;
    }
  }
</style>
