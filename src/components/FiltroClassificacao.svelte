<script lang="ts">
  import { distinctLabels } from '../analytics/classification'
  import { defaultClassificationFilter, hasClassificationFilter, type ClassificationFilter } from '../analytics/transactionFilters'
  import PopoverFiltro from './PopoverFiltro.svelte'

  interface Props {
    id: string
    value: ClassificationFilter
    categories: string[]
    tags: string[]
    onapply: (next: ClassificationFilter) => void
  }

  const { id, value, categories, tags, onapply }: Props = $props()
  let draft = $state(defaultClassificationFilter())

  // O último lançamento com o rótulo selecionado pode ter sido reclassificado.
  function withSelection(options: string[], selected: string | null) {
    return selected && !options.includes(selected) ? distinctLabels([selected, ...options]) : options
  }
</script>

<PopoverFiltro
  {id}
  summary="Rótulos"
  accessibleLabel="Rótulos"
  dialogLabel="Categoria e etiqueta"
  active={hasClassificationFilter(value)}
  valid={true}
  onopen={() => { draft = { ...value } }}
  onclear={() => { draft = defaultClassificationFilter() }}
  onapply={() => onapply({ ...draft })}
>
  <div>
    <label for={`${id}-category`}>Categoria</label>
    <select id={`${id}-category`} bind:value={draft.category}>
      <option value="">Todas</option>
      <option value={null}>Sem categoria</option>
      {#each withSelection(categories, value.category) as category (category)}
        <option value={category}>{category}</option>
      {/each}
    </select>
  </div>
  <div>
    <label for={`${id}-tag`}>Etiqueta</label>
    <select id={`${id}-tag`} bind:value={draft.tag}>
      <option value="">Todas</option>
      {#each withSelection(tags, value.tag) as tag (tag)}
        <option value={tag}>{tag}</option>
      {/each}
    </select>
  </div>
</PopoverFiltro>

<style>
  div { min-width: 0; }
</style>
