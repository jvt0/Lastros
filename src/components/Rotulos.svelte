<script lang="ts">
  import type { ClassificationRule } from '../analytics/classification'
  const { value }: { value?: ClassificationRule } = $props()
</script>

{#if value?.category || value?.tags?.length}
  <span class="labels">
    {#if value.category}<span class="category">{value.category}</span>{/if}
    {#each value.tags ?? [] as tag}<span>#{tag}</span>{/each}
  </span>
{/if}

<style>
  .labels {
    display: flex;
    flex-wrap: wrap;
    gap: 2px 8px;
    color: var(--muted);
    font-weight: 450;
    line-height: 1.4;
    font-size: 12px;
    margin-top: 3px;
    overflow-wrap: anywhere;
  }
  .category { color: var(--accent); font-weight: 550; }
</style>
