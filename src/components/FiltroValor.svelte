<script lang="ts">
  import { tick } from 'svelte'
  import {
    formatTransactionCents, resolveTransactionValueFilter,
    type TransactionValueFilter, type TransactionValueMode,
  } from '../analytics/transactionFilters'
  import CampoMonetario from './CampoMonetario.svelte'

  interface Props {
    id: string
    value: TransactionValueFilter | null
    onapply: (value: TransactionValueFilter | null) => void
  }

  const { id, value, onapply }: Props = $props()
  const modeLabels = { minimum: 'A partir de', maximum: 'Até', exact: 'Valor exato', range: 'Entre' }

  let trigger: HTMLButtonElement
  let popover: HTMLDivElement
  let modeSelect: HTMLSelectElement
  let open = $state(false)
  let mode = $state<TransactionValueMode>('minimum')
  let amount = $state('')
  let upper = $state('')
  const pending = $derived(resolveTransactionValueFilter(mode, amount, upper))
  const inverted = $derived(mode === 'range' && amount !== '' && upper !== '' && pending === undefined)
  const summary = $derived.by(() => {
    if (!value) return 'Valor (R$)'
    const amount = formatTransactionCents(value.cents)
    switch (value.mode) {
      case 'minimum': return `≥ ${amount}`
      case 'maximum': return `≤ ${amount}`
      case 'exact': return `= ${amount}`
      case 'range': return `${amount} – ${formatTransactionCents(value.upperCents)}`
    }
  })

  function positionPopover() {
    const anchor = trigger.getBoundingClientRect()
    if (!anchor.width) {
      popover.hidePopover()
      return
    }

    const margin = 8
    const width = Math.min(248, document.documentElement.clientWidth - 2 * margin)
    const left = Math.max(margin, anchor.right - width)
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight
    const below = Math.max(0, viewportHeight - anchor.bottom - 4 - margin)
    const above = Math.max(0, anchor.top - 4 - margin)
    const placeAbove = below < popover.scrollHeight && above > below
    popover.style.width = `${width}px`
    popover.style.left = `${left}px`
    popover.style.maxHeight = `${placeAbove ? above : below}px`
    popover.style.top = placeAbove ? 'auto' : `${anchor.bottom + 4}px`
    popover.style.bottom = placeAbove ? `${window.innerHeight - anchor.top + 4}px` : 'auto'
  }

  $effect(() => {
    if (!open) return
    const resize = new ResizeObserver(positionPopover)
    const form = popover.querySelector('form')
    if (form) resize.observe(form)
    window.addEventListener('resize', positionPopover)
    window.addEventListener('scroll', positionPopover, true)
    window.addEventListener('keydown', handleEscape)
    window.visualViewport?.addEventListener('resize', positionPopover)
    return () => {
      resize.disconnect()
      window.removeEventListener('resize', positionPopover)
      window.removeEventListener('scroll', positionPopover, true)
      window.removeEventListener('keydown', handleEscape)
      window.visualViewport?.removeEventListener('resize', positionPopover)
    }
  })

  function resetDraft(applied: TransactionValueFilter | null) {
    mode = applied?.mode ?? 'minimum'
    amount = applied ? formatTransactionCents(applied.cents) : ''
    upper = applied?.mode === 'range' ? formatTransactionCents(applied.upperCents) : ''
  }

  function preparePopover(event: ToggleEvent) {
    if (event.newState === 'open') {
      resetDraft(value)
      positionPopover()
    }
  }

  async function handleToggle(event: ToggleEvent) {
    open = event.newState === 'open'
    if (open) {
      await tick()
      if (!open) return
      const anchor = trigger.getBoundingClientRect()
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight
      if (anchor.bottom > viewportHeight - popover.scrollHeight - 88
        && anchor.top > viewportHeight / 2) {
        trigger.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      }
      positionPopover()
      modeSelect.focus({ preventScroll: true })
    }
  }

  function close() {
    popover.hidePopover()
    trigger.focus({ preventScroll: true })
  }

  function handleEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    close()
  }

  function apply(event: SubmitEvent) {
    event.preventDefault()
    if (pending === undefined) return
    onapply(pending)
    close()
  }
</script>

<div class="control" class:active={value !== null}>
  <!-- Usa o mesmo chevron nativo dos selects ao lado. O botão recebe toda a interação. -->
  <select class="select-frame" inert aria-hidden="true"><option></option></select>
  <button
    type="button"
    class="trigger"
    bind:this={trigger}
    popovertarget={id}
    aria-haspopup="dialog"
    aria-expanded={open}
    aria-controls={id}
    aria-label={value ? `Valor (R$), ${modeLabels[value.mode]} ${summary}` : 'Valor (R$)'}
    title={summary}
  >{summary}</button>
</div>

<div
  {id}
  popover="auto"
  class="value-popover"
  role="dialog"
  aria-label="Filtro de valor"
  bind:this={popover}
  onbeforetoggle={preparePopover}
  ontoggle={handleToggle}
>
  <form onsubmit={apply}>
    <div>
      <label for={`${id}-mode`}>Modalidade</label>
      <select id={`${id}-mode`} bind:this={modeSelect} bind:value={mode}>
        {#each Object.entries(modeLabels) as [key, label] (key)}
          <option value={key}>{label}</option>
        {/each}
      </select>
    </div>
    <div>
      <CampoMonetario id={`${id}-amount`} label={mode === 'range' ? 'Valor inicial' : 'Valor'} value={amount} onchange={(text) => { amount = text }} />
    </div>
    {#if mode === 'range'}
      <div>
        <CampoMonetario id={`${id}-upper`} label="Valor final" value={upper} onchange={(text) => { upper = text }} />
      </div>
    {/if}
    {#if inverted}
      <p role="status">O valor final deve ser igual ou maior que o inicial.</p>
    {/if}
    <div class="actions">
      <button type="button" class="clear" onclick={() => resetDraft(null)}>Limpar</button>
      <button type="submit" class="primary-btn" disabled={pending === undefined}>Aplicar</button>
    </div>
  </form>
</div>

<style>
  .control {
    position: relative;
  }

  select,
  .trigger {
    width: 100%;
    background: var(--bg);
    font-size: 14px;
  }

  .active .select-frame {
    border-color: var(--border-hero);
  }

  .active .trigger {
    color: var(--accent);
  }

  .trigger {
    position: absolute;
    inset: 0;
    padding-inline-end: 24px;
    border-color: transparent;
    background: transparent;
    text-align: left;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .trigger:hover:not(:disabled) {
    border-color: var(--border-hero);
  }

  .value-popover {
    position: fixed;
    inset: auto;
    margin: 0;
    padding: 12px;
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow-y: auto;
  }

  form {
    display: grid;
    gap: 8px;
  }

  label {
    display: block;
    margin-bottom: 4px;
    color: var(--muted);
    font-size: 12px;
  }

  p {
    color: var(--muted);
    font-size: 12px;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }

  .actions button {
    padding-inline: 12px;
    font-size: 13px;
  }

  .clear {
    background: transparent;
    border-color: transparent;
    color: var(--muted);
  }

  .clear:hover {
    color: var(--text);
    border-color: transparent;
  }
</style>
