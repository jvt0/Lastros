<script lang="ts">
  import { tick } from 'svelte'
  import type { Transaction } from '../domain/types'
  import { detailStamp, balanceUnits, sourceLine, timeOfDay } from '../overlap/detection'
  import type { HistoryGroup, ReviewGroup, ReviewPair } from '../overlap/review'
  import { financeStore } from '../stores/financeStore.svelte'
  import { formatMoney } from '../utils/money'
  import Rotulos from './Rotulos.svelte'

  const { onreview }: { onreview: (message: string) => void } = $props()
  const pageSize = 12
  const pending = $derived(financeStore.overlaps)
  const decisions = $derived(financeStore.overlapHistory)
  const total = $derived(pending.reduce((count, group) => count + group.pairs.length, 0))
  const busy = $derived(financeStore.loading)

  let dialog: HTMLDialogElement
  let trigger: HTMLButtonElement
  let title = $state<HTMLHeadingElement>()
  let comparison = $state<HTMLDivElement>()
  let errorText = $state<HTMLParagraphElement>()
  const pairButtons: HTMLButtonElement[] = []
  let returnTo: { index: number; dialogTop: number; comparisonTop: number } | undefined

  // Manter o grupo efetivamente exibido até a gravação, mesmo se a lista mudar.
  let active = $state.raw<ReviewGroup | HistoryGroup>()
  let individual = $state.raw<ReviewPair>()
  let sameAccount = $state(false)
  let page = $state(0)
  let error = $state('')
  let feedback = $state('')
  const history = $derived(active && 'action' in active ? active : undefined)
  const groups = $derived(history ? decisions : pending)
  const position = $derived(active ? groups.findIndex(g => g === active) : -1)
  const pairs = $derived(individual ? [individual] : active?.pairs ?? [])
  const visiblePairs = $derived(individual ? pairs : pairs.slice(page * pageSize, (page + 1) * pageSize))
  const unavailable = $derived(busy || !visiblePairs.length)
  const batch = $derived(pairs.length > 1 && active?.sequence)
  const pages = $derived(Math.ceil(pairs.length / pageSize))
  const impact = $derived.by(() => {
    let first = pairs[0]?.left.date
    let last = first
    let incoming = 0n
    let outgoing = 0n
    for (const { left } of pairs) {
      if (left.date < first) first = left.date
      if (left.date > last) last = left.date
      if (left.direction === 'in') incoming += BigInt(left.amountInUnits)
      else outgoing += BigInt(left.amountInUnits)
    }
    return { incoming, outgoing, first, last }
  })

  function date(iso: string) {
    return iso.split('-').reverse().join('/')
  }

  async function show(group: ReviewGroup | HistoryGroup, pair?: ReviewPair, message = '') {
    if (!dialog.open) trigger = document.activeElement as HTMLButtonElement
    // No celular a rolagem é do diálogo. No desktop é da lista de comparações.
    const resume = dialog.open && active === group && individual && !pair && !message ? returnTo : undefined
    returnTo = pair && comparison
      ? { index: visiblePairs.indexOf(pair), dialogTop: dialog.scrollTop, comparisonTop: comparison.scrollTop }
      : undefined
    sameAccount = false
    if (!dialog.open || active !== group || message) page = 0
    active = group
    individual = pair
    error = ''
    feedback = message
    await tick()
    if (!dialog?.isConnected || !title || !comparison) return
    if (!dialog.open) dialog.showModal()
    if (resume && pairButtons[resume.index]) {
      comparison.scrollTop = resume.comparisonTop
      dialog.scrollTop = resume.dialogTop
      pairButtons[resume.index].focus({ preventScroll: true })
      return
    }
    title.focus()
    dialog.scrollTop = comparison.scrollTop = 0
  }

  function close() {
    if (!dialog || dialog.open) return
    active = individual = undefined
    // O evento close chega depois que o navegador já devolveu o foco.
    // Preserve o próximo acionador se a pessoa já avançou pelo teclado.
    const focused = document.activeElement
    if (focused && focused !== document.body && !dialog.contains(focused)) return
    if (trigger?.isConnected) trigger.focus()
    else document.querySelector<HTMLButtonElement>('.overlap-actions button')?.focus()
  }

  async function changePage(next: number) {
    page = next
    await tick()
    if (!comparison) return
    comparison.scrollTop = 0
    comparison.focus()
  }

  async function save(action: 'merge' | 'separate' | 'undo') {
    if (!active || unavailable) return
    const index = position
    error = feedback = ''
    try {
      if (action === 'undo') {
        if (!history) return
        await financeStore.undoOverlap(history)
      } else {
        if (action === 'merge' && (active.conflict || (active.unscoped && !sameAccount))) return
        if (!batch && pairs.length !== 1) return
        await financeStore.reviewOverlap(active, action, batch ? undefined : pairs[0])
      }
      const message = action === 'undo' ? 'Decisão desfeita.' :
        action === 'merge' ? 'Sobreposição confirmada.' : 'Movimentações mantidas separadas.'
      if (!groups.length || financeStore.dataError) {
        dialog?.close()
        onreview(message)
      } else await show(groups[Math.min(index, groups.length - 1)], undefined, message)
    } catch (cause) {
      error = cause instanceof Error && cause.name === 'Error'
        ? cause.message : 'Não foi possível salvar a decisão. Recarregue a página e tente novamente.'
      await tick()
      errorText?.focus()
    }
  }
</script>

{#snippet paymentName(payment: Transaction)}
  {payment.description}{payment.counterparty && !payment.description.includes(payment.counterparty) ? ' · ' + payment.counterparty : ''}
{/snippet}

{#snippet occurrence(tx: Transaction, side: string, payment: Transaction)}
  {@const line = sourceLine(tx)}
  {@const time = timeOfDay(tx)}
  {@const balance = balanceUnits(tx)}
  <div class="occurrence">
    <div class="detail">
      {#if detailStamp(tx)}<span>Detalhes · {detailStamp(tx)}</span>{/if}
      <span><b>{side}</b>{line ? ' · Linha ' + line : ''}{time ? ' · ' + time : ''}</span>
      {#if balance !== undefined}<span>Saldo <span class="mono">{formatMoney(balance, 'BRL')}</span></span>{/if}
    </div>
    <div>{@render paymentName(tx)}</div>
    {#if payment.description !== tx.description || payment.counterparty !== tx.counterparty}
      <p>Em Transações · {@render paymentName(payment)}</p>
    {/if}
    <Rotulos value={payment} />
  </div>
{/snippet}

{#if (total || decisions.length) && !financeStore.dataError}
  <div class="overlap-actions" class:notice={total > 0}>
    {#if total}
      <div role="status">
        <h2>Possível sobreposição de extratos</h2>
        <p>{total === 1 ? 'Encontramos 1 par semelhante' : 'Encontramos ' + total.toLocaleString('pt-BR') + ' pares semelhantes'} entre extratos.
          Os totais podem incluir duplicidades.</p>
      </div>
      <button class="review" disabled={busy} onclick={() => show(pending[0])}>Revisar movimentações</button>
    {/if}
    {#if decisions.length}
      <button class="link" disabled={busy} onclick={() => show(decisions[0])}>Decisões anteriores</button>
    {/if}
  </div>
{/if}

<dialog bind:this={dialog} aria-labelledby="review-title" onclose={close}
  oncancel={event => { if (busy) event.preventDefault() }}>
  {#if active}
    <div class="review-body" class:with-actions={batch && !history}>
      <header>
        <div class="heading">
          <h2 id="review-title" bind:this={title} tabindex="-1">
            {history ? 'Decisões anteriores' : individual ? 'Revisar par' : 'Revisar movimentações'}
          </h2>
          {#if individual}
            <button class="link" disabled={busy} onclick={() => active && show(active)}>Voltar à sequência</button>
          {:else if groups.length > 1 && position >= 0}
            <nav aria-label={history ? 'Decisões' : 'Sugestões'}>
              <button aria-label="Anterior" disabled={busy || !position} onclick={() => show(groups[position - 1])}>←</button>
              <span>{position + 1} de {groups.length}</span>
              <button aria-label="Próxima" disabled={busy || position + 1 === groups.length} onclick={() => show(groups[position + 1])}>→</button>
            </nav>
          {/if}
        </div>
        {#if feedback}<p role="status">{feedback}</p>{/if}
        <p class="context">{active.sourceLabel}{active.unscoped ? ' · Conta não confirmada' : ''} · {date(impact.first)}{impact.first !== impact.last ? ' – ' + date(impact.last) : ''}
          · {pairs.length === 1 ? '1 par' : pairs.length.toLocaleString('pt-BR') + ' pares'}</p>
        {#if history}
          <strong>{history.action === 'merge' ? 'Sobreposição confirmada' : 'Movimentações mantidas separadas'}</strong>
        {:else}
          <p>{batch
            ? 'Os extratos têm uma sequência de lançamentos com as mesmas datas, valores e direções.'
            : 'Data, valor e direção coincidem. Confira se são duas movimentações distintas.'}</p>
        {/if}
        <div class="files">
          <span class="date-label">Data e valor</span>
          <div class="columns">
            <span><b>A</b> · {active.leftName}</span>
            <span><b>B</b> · {active.rightName}</span>
          </div>
        </div>
      </header>

      <div class="comparison" bind:this={comparison} tabindex="-1">
        {#each visiblePairs as pair, i}
          {@const tx = pair.left}
          <div class="pair">
            <div class="amount">
              <span>{date(tx.date)}</span>
              <strong class="money" class:incoming={tx.direction === 'in'}>
                {tx.direction === 'in' ? '+' : '−'}{formatMoney(tx.amountInUnits, tx.currency, tx.precision)}
              </strong>
            </div>
            <div class="columns">
              {@render occurrence(pair.left, 'A', pair.leftPayment)}
              {@render occurrence(pair.right, 'B', pair.rightPayment)}
              {#if pair.result}
                <div class="result">Ao confirmar · {@render paymentName(pair.result)}
                  {#if !pair.result.category && (pair.leftPayment.category || pair.rightPayment.category)} · Sem categoria{/if}
                  {#if !pair.result.tags?.length && (pair.leftPayment.tags?.length || pair.rightPayment.tags?.length)} · Sem etiquetas{/if}
                  <Rotulos value={pair.result} />
                </div>
              {:else if history?.action === 'merge' && pair.leftPayment.origins?.some(row => !!row.ownTransfer !== !!pair.leftPayment.ownTransfer)}
                <p class="result">Os extratos divergem sobre a titularidade. Em Transações, o lançamento
                  {pair.leftPayment.ownTransfer ? 'está' : 'não está'} marcado como transferência própria.</p>
              {/if}
            </div>
            {#if batch && !history}
              <button class="link" bind:this={pairButtons[i]} disabled={busy} onclick={() => active && show(active, pair)}>Revisar par</button>
            {/if}
          </div>
        {/each}
      </div>
      {#if pages > 1}
        <nav aria-label="Páginas de lançamentos">
          <button disabled={busy || page === 0} onclick={() => changePage(page - 1)}>Anterior</button>
          <span>Página {page + 1} de {pages}</span>
          <button disabled={busy || page + 1 === pages} onclick={() => changePage(page + 1)}>Próxima</button>
        </nav>
      {/if}

      {#if !history}
        {#if active.conflict}
          <p role="alert">{active.conflict}</p>
        {:else}
          <div class="impact">
            <strong>Redução estimada ao confirmar</strong>
            <span>Entradas <span class="mono">{formatMoney(impact.incoming, 'BRL')}</span></span>
            <span>Saídas <span class="mono">{formatMoney(impact.outgoing, 'BRL')}</span></span>
          </div>
          {#if active.unscoped}
            <label>
              <input type="checkbox" bind:checked={sameAccount} disabled={busy} />
              Confirmo que os dois extratos são da mesma conta.
            </label>
          {/if}
        {/if}
      {/if}
      {#if error}<p bind:this={errorText} tabindex="-1" role="alert">{error}</p>{/if}
      <footer>
        <button class="link" disabled={busy} onclick={() => dialog.close()}>{history ? 'Fechar' : 'Revisar depois'}</button>
        {#if history}
          <button disabled={unavailable} onclick={() => save('undo')}>Desfazer decisão</button>
        {:else}
          <button disabled={unavailable} onclick={() => save('separate')}>
            {batch ? 'Manter separados' : 'São movimentações diferentes'}
          </button>
          <button class="primary-btn" disabled={unavailable || !!active.conflict || (active.unscoped && !sameAccount)}
            onclick={() => save('merge')}>
            {batch ? 'Confirmar sobreposição' : 'São a mesma movimentação'}
          </button>
        {/if}
      </footer>
    </div>
  {/if}
</dialog>

<style>
  .overlap-actions, .heading, nav, .impact, footer, .detail, .amount {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 12px;
  }
  .overlap-actions { margin: -12px 0 10px; }
  .notice { margin: 0 0 16px; padding: 12px 16px; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
  .notice > div { flex: 1 1 340px; }
  h2 { font-size: 16px; line-height: 1.35; }
  p, nav, .detail, .context { font-size: 13px; color: var(--muted); }
  button { font-size: 13px; padding: 8px 12px; overflow-wrap: anywhere; }
  .review { color: var(--accent); border-color: var(--border-hero); }
  .link { background: transparent; color: var(--muted); border: 0; padding-inline: 0; }
  .link:hover, .pair .link { color: var(--accent); }
  dialog {
    margin: auto;
    width: min(860px, calc(100% - 24px));
    max-width: 100%;
    max-height: calc(100dvh - 32px);
    border: 1px solid var(--border-input);
    border-radius: 14px;
    background: var(--surface);
    color: var(--text);
    color-scheme: dark;
    overflow-wrap: anywhere;
    overscroll-behavior: contain;
    font-size: 14px;
  }
  dialog::backdrop { background: rgb(0 0 0 / 58%); }
  .review-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: clamp(14px, 3vw, 22px);
    max-height: calc(100dvh - 34px);
  }
  .review-body > :not(.comparison) { flex: none; }
  .heading, .detail, .amount { justify-content: space-between; }
  dialog h2 { font-size: 20px; outline: none; }
  .context { margin: 6px 0 2px; }
  .columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 24px; }
  .files { margin-top: 14px; font-weight: 600; padding-inline: 4px; }
  .files b { color: var(--accent); }
  .comparison { overflow-y: auto; min-height: 84px; border-block: 1px solid var(--border); }
  .pair { padding: 12px 4px; }
  .result { grid-column: 1 / -1; font-size: 13px; color: var(--muted); }
  .pair + .pair { border-top: 1px solid var(--border); }
  .amount { font-size: 13px; font-weight: 600; margin-bottom: 5px; }
  .money { color: var(--red); font-size: 14px; }
  .incoming { color: var(--green); }
  .detail { font-size: 12px; gap: 0 4px; }
  .impact { font-size: 13px; margin-top: 4px; }
  .impact > span { color: var(--muted); }
  .impact .mono { color: var(--text); }
  nav { justify-content: center; }
  nav button { min-width: 44px; }
  label { display: flex; align-items: center; gap: 10px; cursor: pointer; min-height: 44px; }
  input { width: 18px; height: 18px; min-height: 0; accent-color: var(--accent); flex-shrink: 0; }
  footer { justify-content: flex-end; gap: 8px; }
  footer .link { margin-right: auto; }
  [role="alert"] { color: var(--red); }
  dialog [role="status"] { color: var(--green); }

  @media (min-width: 681px) {
    .pair, .files {
      display: grid;
      align-items: center;
      grid-template-columns: 112px minmax(0, 1fr);
      gap: 16px;
    }
    .with-actions .pair, .with-actions .files {
      grid-template-columns: 112px minmax(0, 1fr) 76px;
    }
    .amount { flex-direction: column; align-items: flex-start; margin: 0; }
    .pair { padding-block: 16px; }
  }
  @media (max-width: 680px), (max-height: 580px) {
    .review-body { max-height: none; }
    .comparison { overflow: visible; min-height: 0; }
  }
  @media (max-width: 680px) {
    .columns { grid-template-columns: minmax(0, 1fr); }
    .files .columns { gap: 2px; }
    .date-label { display: none; }
    .pair .link { display: block; margin: 0 0 -8px auto; }
    .notice button, footer button { width: 100%; }
    footer { gap: 6px; }
    .impact { display: grid; gap: 4px; }
    .impact > span { display: flex; justify-content: space-between; gap: 8px; }
    .heading nav { width: 100%; justify-content: space-between; }
  }
</style>
