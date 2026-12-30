<script lang="ts">
  import { openWorkbook, type Workbook, type Sheet } from '../importers/xlsx'
  import { tick } from 'svelte'
  import { inspectCsv } from '../importers/csv.inspection'
  import { identifyFormat } from '../importers/detector'
  import ImportarGenerico from './ImportarGenerico.svelte'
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
    pending: boolean
    onfiles:    (files: File[]) => Promise<void>
    onreview:   (message: string) => void
  }

  let { arquivos, hasCatalog, falhas, loading, pending = $bindable(), onremove, onclearall, onfiles, onreview }: Props = $props()

  let reading = $state(false)
  let picker: HTMLInputElement
  type Draft = { file: File; bytes: ArrayBuffer; book?: Workbook }
  let active = $state.raw<Draft>()
  let sheet = $state.raw<Sheet>()
  let controller = $state.raw<AbortController>()
  async function chooseSheet(value?: Sheet) {
    sheet = value
    await tick()
    if (!value) document.getElementById('sheet-title')?.focus()
  }
  let queue = $state.raw<File[]>([])
  let warnings = $state<string[]>([])
  const busy = $derived(loading || reading)

  // Só o arquivo em conferência fica em memória junto aos dados do aplicativo.
  // Um lote misto pausa até que o usuário decida sobre cada extrato guiado.
  async function advance(message?: string) {
    if (reading) return
    reading = true
    pending = true
    active = undefined
    sheet = undefined
    if (message) onreview(message)
    try {
      const direct: File[] = []
      let next: Draft | undefined
      while (queue.length) {
        const [file, ...rest] = queue
        queue = rest
        if (/\.xlsx$/i.test(file.name)) {
          if (direct.length) await importNative(direct.splice(0))
          try {
            if (file.size > 8 * 1024 ** 2) throw new Error('XLSX acima de 8 MiB. Exporte um período menor.')
            controller = new AbortController()
            const bytes = await file.arrayBuffer()
            if (controller.signal.aborted) continue
            const book = await openWorkbook(bytes, controller.signal)
            next = { file, bytes: new ArrayBuffer(0), book }
            if (book.sheets.length === 1) sheet = book.sheets[0]
            break
          } catch (e) {
            warnings.push(file.name + ' — ' + (e as Error).message)
          } finally { controller = undefined }
          continue
        }
        if (!/\.csv$/i.test(file.name)) {
          warnings.push(file.name + ' — Selecione um arquivo CSV ou XLSX.')
          continue
        }
        try {
          const bytes = await file.arrayBuffer()
          const { sourceType } = identifyFormat(inspectCsv(bytes))
          if (sourceType === 'inter' || sourceType === 'nubank') {
            direct.push(file)
          } else {
            next = { file, bytes }
            break
          }
        } catch {
          warnings.push(file.name + ' — Não foi possível ler o arquivo.')
        }
      }
      if (direct.length) await importNative(direct)
      // O formulário captura o catálogo após a conclusão dos arquivos anteriores.
      active = next
      if (next?.book && !sheet) await chooseSheet()
    } finally {
      reading = false
      pending = !!active
      if (!active) {
        await tick()
        document.getElementById('upload-title')?.focus()
      }
    }
  }

  async function importNative(files: File[]) {
    await onfiles(files)
    for (const item of falhas) warnings.push(item.nome + ' — ' + item.meta)
  }

  async function retryNative(file: File) {
    await importNative([file])
    await advance()
  }

  function choose(files: FileList) {
    if (busy || !files.length) return
    if (!active) warnings = []
    queue = [...Array.from(files), ...queue]
    void advance()
  }

  let dragOver = $state(false)

  const statusLabel: Record<ArquivoView['status'], string> = {
    ok:   'Importado',
    warn: 'Aviso',
    err:  'Erro',
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault()
    dragOver = false
    if (e.dataTransfer?.files?.length) choose(e.dataTransfer.files)
  }

  function handleFileChange(e: Event) {
    const input = e.currentTarget as HTMLInputElement
    if (input.files?.length) choose(input.files)
    input.value = ''
  }
</script>

<section aria-label="Importar extratos">
  <input id="file-upload" type="file" multiple accept=".csv,.xlsx" disabled={busy}
    aria-label="Selecionar arquivos CSV ou XLSX" class="sr-only-input" bind:this={picker} onchange={handleFileChange} />

  {#if warnings.length}
    <div class="panel import-feedback" role="alert">
      <h2 class="panel-heading">Arquivos sem gravação</h2>
      {#each warnings as message}
        <p class="file-meta row-errors">{message}</p>
      {/each}
    </div>
  {/if}

  {#if controller}
    <button type="button" onclick={() => controller?.abort()}>Cancelar leitura da planilha</button>
  {/if}
  {#if active}
    {#if active.book?.hidden.length}
      <p class="file-meta">Abas ocultas fora da importação — {active.book.hidden.join(', ')}</p>
    {/if}
    {#if active.book && !sheet}
      <section class="panel sheets">
        <h1 class="page-title" id="sheet-title" tabindex="-1">Escolha uma aba</h1>
        <p>{active.file.name} · Importe uma aba por vez.</p>
        {#each active.book.sheets as tab}
          <button type="button" onclick={() => chooseSheet(tab)}>
            <strong>{tab.name}</strong>
            {#each tab.rows.filter(r => !r.hidden && !tab.allHidden).slice(0,2) as r}
              <small>{r.row.filter((c,i) => !tab.hiddenCols[i]).map(c => c.value.slice(0,32)).join(' · ').slice(0,145)}</small>
            {/each}
          </button>
        {/each}
        <button type="button" onclick={() => advance()}>Cancelar</button>
      </section>
    {:else}
      {#key sheet ?? active}
        <ImportarGenerico {sheet} file={active.file} bytes={active.bytes} remaining={queue.length}
          switchSheet={(active.book?.sheets.length ?? 0) > 1 ? () => chooseSheet() : undefined}
          {busy} onnext={advance} onreplace={() => picker.click()} onnative={retryNative} />
      {/key}
    {/if}
  {:else}
  <div class="page-head">
    <h1 id="upload-title" tabindex="-1" class="page-title">Importar extratos</h1>
    <p class="page-sub">Arquivos CSV e XLSX · valores em reais</p>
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
        class:is-loading={busy}
        for="file-upload"
        ondrop={handleDrop}
        ondragover={(e) => { e.preventDefault(); dragOver = true }}
        ondragleave={() => (dragOver = false)}
      >
        <svg class="drop-svg" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7h7l2 2h9v11H3zM12 16v-5m-3 3 3-3 3 3"/>
        </svg>
        <h2 class="drop-title">
          {busy ? 'Processando arquivos...' : 'Selecione seus extratos'}
        </h2>
        <p class="drop-sub">
          Arraste CSV e XLSX aqui ou toque para escolher arquivos.
        </p>
        <div class="drop-formats">
          <span class="badge b-inter">Inter CSV</span>
          <span class="badge b-nu">Nubank CSV</span>
          <span class="badge b-own">Outros bancos</span>
        </div>
        <span class="upload-cta primary-btn">
          {busy ? 'Aguarde...' : 'Selecionar arquivos'}
        </span>
      </label>

      <div class="panel how-panel">
        <h2 class="panel-heading">Como funciona</h2>
        <ol class="how-list">
          <li><strong>Selecione ou solte</strong> um ou mais extratos em CSV ou XLSX.</li>
          <li>O Lastros reconhece e importa automaticamente os CSVs nativos do <strong>Inter e Nubank</strong>.
          </li>
          <li>Para XLSX e outros CSVs, escolha a conta e confira as datas, entradas e saídas antes de importar.</li>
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
              disabled={busy}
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
                    disabled={busy}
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

    </div>
  </div>
  {/if}
</section>

<style>
  .sheets { grid-template-columns: minmax(0, 1fr); padding: 20px; display: grid; gap: 12px; overflow-wrap: anywhere }
  .sheets button { grid-template-columns: minmax(0, 1fr); display: grid; text-align: left; min-height: 44px; white-space: normal; gap: 5px; padding: 12px }
  .sheets small { color: var(--muted) }
  .import-feedback { margin-bottom: 16px; border-color: var(--border-hero) }
  .row-errors + .row-errors { margin-top: 10px }
  .row-errors { color: var(--red) }
  #upload-title:focus { outline: none }
  section:has(#file-upload:focus-visible) .drop-zone { outline: 2px solid var(--accent) }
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
