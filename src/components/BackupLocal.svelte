<script lang="ts">
  import { tick } from 'svelte'
  import { FileHashConflictError } from '../domain/scope'
  import { financeStore } from '../stores/financeStore.svelte'
  import type { PendingRestore } from '../db/repositories/backup.repo'

  let input: HTMLInputElement
  let dialog: HTMLDialogElement
  let pending = $state.raw<PendingRestore>()
  let error = $state('')
  let success = $state('')
  const busy = $derived(financeStore.loading)

  function date(iso: string) {
    return iso.split('-').reverse().join('/')
  }

  async function download() {
    error = success = ''
    try {
      const json = await financeStore.exportBackup()
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = 'lastros-backup-' + new Date().toLocaleDateString('sv-SE') + '.json'
        link.click()
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch (cause) {
      error = cause instanceof FileHashConflictError
        ? cause.message : 'Não foi possível gerar o backup. Verifique a base local e tente novamente.'
    }
  }

  async function inspect() {
    const file = input.files?.[0]
    input.value = ''
    if (!file || busy) return
    error = success = ''
    try {
      pending = await financeStore.inspectBackup(file)
      await tick()
      if (dialog?.isConnected) dialog.showModal()
    } catch (cause) {
      error = cause instanceof Error && cause.name === 'Error'
        ? cause.message : 'Não foi possível ler o arquivo. Selecione um backup JSON válido.'
    }
  }

  async function confirmRestore() {
    if (!pending || busy) return
    error = ''
    try {
      await financeStore.restoreBackup(pending)
      success = financeStore.dataError
        ? 'Backup restaurado, mas a leitura falhou. Recarregue a página.'
        : 'Backup restaurado com sucesso.'
      dialog.close()
    } catch (cause) {
      error = cause instanceof Error && cause.name === 'Error'
        ? cause.message : 'Não foi possível restaurar o backup. A base anterior foi preservada.'
    }
  }
</script>

<section class="panel backup" aria-labelledby="backup-title">
  <h2 id="backup-title">Backup e restauração</h2>
  <p>O backup permite restaurar a base completa, incluindo as classificações. Contém dados financeiros sensíveis em texto não criptografado.</p>
  <div class="actions">
    <button disabled={busy} onclick={download}>Baixar backup</button>
    <button disabled={busy} onclick={() => input.click()}>Restaurar backup</button>
  </div>
  <input hidden bind:this={input} type="file" accept=".json,application/json" onchange={inspect} />
  {#if error && !pending}<p role="alert">{error}</p>{/if}
  {#if success}<p role="status">{success}</p>{/if}
</section>

<dialog bind:this={dialog} aria-labelledby="restore-title" aria-describedby="restore-warning"
  oncancel={event => { if (busy) event.preventDefault() }}
  onclose={() => { pending = undefined; error = '' }}>
  {#if pending}
    {@const info = pending.preview}
    <h2 id="restore-title">Restaurar backup</h2>
    <dl>
      <dt>Gerado em</dt><dd>{new Date(info.generatedAt).toLocaleString('pt-BR')}</dd>
      {#if info.institutions}
        <dt>Instituições</dt><dd>{info.institutions.toLocaleString('pt-BR')}</dd>
        <dt>Contas</dt><dd>{info.accounts.toLocaleString('pt-BR')}</dd>
      {/if}
      <dt>Extratos</dt><dd>{info.files.toLocaleString('pt-BR')}</dd>
      <dt>Transações</dt><dd>{info.transactions.toLocaleString('pt-BR')}</dd>
      <dt>Período</dt><dd>{info.first ? date(info.first) + ' – ' + date(info.last) : 'Sem lançamentos'}</dd>
      <dt>Padrões de contraparte</dt><dd>{info.defaults.toLocaleString('pt-BR')}</dd>
      <dt>Ajustes individuais</dt><dd>{info.exceptions.toLocaleString('pt-BR')}</dd>
    </dl>
    <p id="restore-warning">
      {#if pending.hasData}
        <strong>A base local será substituída por completo.</strong>
        Os dados atuais serão apagados. Esta ação não pode ser desfeita.
      {:else}
        Confirme para restaurar os dados neste navegador.
      {/if}
    </p>
    {#if pending.hasData}
      <button class="download" disabled={busy} onclick={download}>Baixar backup atual</button>
    {/if}
    {#if error}<p role="alert">{error}</p>{/if}
    <footer class="actions">
      <button disabled={busy} onclick={() => dialog.close()}>Cancelar</button>
      <button class="primary-btn" disabled={busy} onclick={confirmRestore}>Confirmar restauração</button>
    </footer>
  {/if}
</dialog>

<style>
  h2 { font-size: 16px; margin-bottom: 10px; }
  p, dl { font-size: 14px; line-height: 1.5; color: var(--muted); }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 14px; }
  button { font-size: 14px; }
  .backup button { flex: 1 0 auto; }
  dialog {
    margin: auto;
    width: min(440px, calc(100% - 24px));
    max-width: 100%;
    max-height: calc(100dvh - 32px);
    padding: clamp(14px, 4vw, 22px);
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border-input);
    border-radius: 14px;
    overflow-wrap: anywhere;
  }
  dialog::backdrop { background: rgb(0 0 0 / 58%); }
  dialog h2 { font-size: 20px; }
  dl {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 6px 10px;
    padding: 8px 0 16px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 14px;
  }
  dd { text-align: right; color: var(--text); font-variant-numeric: tabular-nums; }
  strong { display: block; color: var(--text); }
  .download { border: 0; padding-inline: 0; color: var(--accent); }
  .download:hover { text-decoration: underline; }
  footer { justify-content: flex-end; }
  [role="alert"] { color: var(--red); margin-top: 10px; }
  [role="status"] { color: var(--green); margin-top: 10px; }
  @media (max-width: 390px) {
    dl { font-size: 13px; }
    footer button { width: 100%; }
  }
</style>
