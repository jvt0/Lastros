<script lang="ts">
  export type TabId = 'transacoes' | 'pessoas' | 'padroes' | 'upload'

  interface Tab { id: TabId; label: string }

  interface Props {
    active: TabId
    onchange: (tab: TabId) => void
  }

  const { active, onchange }: Props = $props()

  const tabs: Tab[] = [
    { id: 'transacoes', label: 'Transações' },
    { id: 'pessoas',    label: 'Pessoas'    },
    { id: 'padroes',    label: 'Padrões'    },
    { id: 'upload',     label: 'Importar'   },
  ]
</script>

<nav class="nav" aria-label="Seções">
  {#each tabs as tab (tab.id)}
    <button
      type="button"
      class="nav-btn"
      class:active={active === tab.id}
      aria-current={active === tab.id ? 'page' : undefined}
      onclick={() => onchange(tab.id)}
    >
      {tab.label}
    </button>
  {/each}
</nav>

<style>
  .nav {
    display: flex;
    gap: 8px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 24px;
  }

  .nav-btn {
    background: none;
    border: 0;
    border-radius: 0;
    color: var(--muted);
    border-bottom: 2px solid transparent;
    padding: 10px 16px;
    margin-bottom: -1px;
    font-size: 15px;
    font-weight: 500;
    min-height: 44px;
    white-space: nowrap;
  }

  .nav-btn:hover {
    color: var(--text);
    border-color: transparent;
  }

  .nav-btn.active {
    color: var(--accent);
    border-bottom-color: var(--accent);
    font-weight: 600;
  }

  @media (max-width: 760px) {
    .nav {
      gap: 4px;
      justify-content: space-between;
      margin-bottom: 18px;
    }

    .nav-btn {
      flex: 1 1 auto;
      min-width: 0;
      padding: 10px 6px;
      font-size: 13px;
      text-align: center;
    }
  }

  @media (max-width: 360px) {
    .nav {
      gap: 2px;
    }

    .nav-btn {
      font-size: 12px;
      padding: 10px 4px;
    }
  }
</style>
