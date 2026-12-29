<script lang="ts">
  const { label, mobile = false, onclick }: {
    label: string
    mobile?: boolean
    onclick: () => void
  } = $props()
</script>

<button type="button" class:mobile aria-label={label} aria-haspopup="dialog" onclick={event => {
  // No desktop de Pessoas o botão fica dentro do summary.
  event.preventDefault()
  event.stopPropagation()
  event.currentTarget.focus({ preventScroll: true })
  onclick()
}}>
  <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.75">
    <path d="M4 16 16.6 3.4a2 2 0 0 1 2.8 0l1.2 1.2a2 2 0 0 1 0 2.8L8 20l-5 1zM14.5 5.5l4 4" />
  </svg>
  {#if mobile}Editar classificação{/if}
</button>

<style>
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    min-height: 24px;
    flex: none;
    padding: 0;
    vertical-align: middle;
    color: var(--muted);
    background: transparent;
    border: 0;
    opacity: 0;
  }
  :global(.person-card:hover) button,
  :global(.person-card:has(summary:focus-visible)) button,
  :global(.tx-table tr:hover) button,
  button:focus-visible { opacity: 1; }
  button:hover { color: var(--accent); }
  button.mobile { display: none; }

  @media (max-width: 760px) {
    button { display: none; }
    button.mobile {
      display: inline-flex;
      gap: 8px;
      width: auto;
      min-height: 44px;
      align-self: flex-start;
      font-size: 14px;
      opacity: 1;
    }
  }
  @media (hover: none) and (width > 760px) {
    button { opacity: 1; width: 44px; min-height: 44px; }
  }
</style>
