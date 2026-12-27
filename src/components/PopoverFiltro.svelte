<script lang="ts">
  import { tick, type Snippet } from 'svelte'

  interface Props {
    id: string
    summary: string
    title?: string
    accessibleLabel: string
    dialogLabel: string
    active: boolean
    valid: boolean
    onopen: () => void
    onclear: () => void
    onapply: () => void
    children: Snippet
  }

  const { id, summary, title, accessibleLabel, dialogLabel, active, valid, onopen, onclear, onapply, children }: Props = $props()
  let trigger: HTMLButtonElement
  let popover: HTMLDivElement
  let open = $state(false)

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

  function preparePopover(event: ToggleEvent) {
    if (event.newState === 'open') {
      onopen()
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
      popover.querySelector('select')?.focus({ preventScroll: true })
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
    if (!valid) return
    onapply()
    close()
  }
</script>

<div class="control" class:active>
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
    aria-label={accessibleLabel}
    {title}
  >{summary}</button>
</div>

<div
  {id}
  popover="auto"
  class="value-popover"
  role="dialog"
  aria-label={dialogLabel}
  bind:this={popover}
  onbeforetoggle={preparePopover}
  ontoggle={handleToggle}
>
  <form onsubmit={apply}>
    {@render children()}
    <div class="actions">
      <button type="button" class="clear" onclick={onclear}>Limpar</button>
      <button type="submit" class="primary-btn" disabled={!valid}>Aplicar</button>
    </div>
  </form>
</div>

<style>
  .control {
    position: relative;
  }

  .select-frame,
  .trigger {
    width: 100%;
    background: var(--bg);
    font-size: 14px;
  }

  form :global(select),
  form :global(input[type="date"]) {
    width: 100%;
    min-width: 0;
    background: var(--bg);
    font-size: 14px;
  }

  form :global(input[type="date"]) {
    color-scheme: dark;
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

  form :global(label) {
    display: block;
    margin-bottom: 4px;
    color: var(--muted);
    font-size: 12px;
  }

  form :global(p) {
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
