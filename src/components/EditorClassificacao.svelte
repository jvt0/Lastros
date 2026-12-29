<script lang="ts">
  import { tick } from 'svelte'
  import {
    distinctLabels, draftTags, labelKey, type ClassificationRule, type ClassificationTarget,
  } from '../analytics/classification'
  import { financeStore } from '../stores/financeStore.svelte'

  let dialog: HTMLDialogElement
  let target = $state.raw<ClassificationTarget>()
  let name = $state('')
  let context = $state('')
  function makeDraft(rule: ClassificationRule = {}, inherited: ClassificationRule = {}) {
    return {
      // Preserve a referência do rascunho inicial fora do proxy de $state.
      original: () => rule,
      defaults: inherited,
      category: rule.category === undefined ? inherited.category ?? '' : rule.category ?? '',
      override: rule.category !== undefined,
      tags: rule.tags?.join(', ') ?? '',
      excluded: [...(rule.excludedTags ?? [])],
      error: '',
    }
  }

  let group = $state.raw<ReturnType<typeof financeStore.classificationDraft>['group']>()
  let collective = $state(false)
  let primary = $state(makeDraft())
  let standard = $state(makeDraft())
  let saving = $state(false)

  const selected = $derived(collective ? group?.target : target)
  const draft = $derived(collective ? standard : primary)
  const individual = $derived(selected?.kind === 'transaction')
  const suggestions = $derived(distinctLabels([
    ...financeStore.transacoes.map(tx => tx.category ?? ''),
    'Alimentação', 'Casa', 'Educação', 'Lazer', 'Saúde', 'Transporte', 'Trabalho',
  ]))

  export async function open(selection: ClassificationTarget, title: string, detail: string) {
    const initial = financeStore.classificationDraft(selection)
    target = selection
    name = title
    context = detail
    group = initial.group
    collective = false
    primary = makeDraft(initial.rule, initial.inherited)
    standard = group ? makeDraft(financeStore.classificationDraft(group.target).rule) : makeDraft()
    await tick()
    dialog.showModal()
  }

  function reset() {
    draft.category = draft.defaults.category ?? ''
    draft.override = false
    draft.tags = ''
    draft.excluded = []
    draft.error = ''
  }

  function isExcluded(tag: string) {
    return draft.excluded.some(value => labelKey(value) === labelKey(tag))
  }

  function toggle(tag: string) {
    // Uma etiqueta individual pode ter sido incorporada ao padrão depois.
    draft.tags = draft.tags.split(',').filter(value => labelKey(value) !== labelKey(tag)).join(',')
    draft.excluded = isExcluded(tag)
      ? draft.excluded.filter(value => labelKey(value) !== labelKey(tag))
      : [...draft.excluded, tag]
  }

  async function save(event: SubmitEvent) {
    event.preventDefault()
    if (!selected || saving) return
    saving = true
    draft.error = ''
    try {
      await financeStore.updateClassification(selected, {
        category: individual && !draft.override ? undefined : draft.category.trim() || (individual ? null : undefined),
        ...draftTags(draft.tags, draft.excluded),
      }, draft.original())
      dialog.close()
    } catch (cause) {
      draft.error = cause instanceof Error ? cause.message : 'Não foi possível salvar a classificação.'
    } finally {
      saving = false
    }
  }
</script>

<dialog
  bind:this={dialog}
  aria-labelledby="classification-title"
  aria-describedby="classification-context"
  oncancel={event => { if (saving) event.preventDefault() }}
  onclose={() => {
    if (dialog.open) return
    target = undefined
    group = undefined
    primary = makeDraft()
    standard = makeDraft()
    // A linha editada pode ter saído do filtro ativo.
    if (document.activeElement === document.body) dialog.closest('section')?.focus()
  }}
>
  <form onsubmit={save}>
    <header>
      <p class="scope">{group ? 'Classificação' : individual ? 'Só este lançamento' : 'Pessoa ou empresa'}</p>
      <h2 id="classification-title">{name}</h2>
      <p id="classification-context">{context}</p>
    </header>
    {#if group}
      <fieldset disabled={saving}>
        <legend>Aplicar a</legend>
        <label>
          <input type="radio" name="scope" bind:group={collective} value={false} />
          Somente esta transação
        </label>
        <label>
          <input type="radio" name="scope" bind:group={collective} value={true} />
          Todas desta contraparte
        </label>
        {#if collective}
          <p role="status">
            Aplica-se {group.count === 1 ? 'a 1 lançamento existente' : 'aos ' + group.count.toLocaleString('pt-BR') + ' lançamentos existentes'} e aos futuros.
            Ajustes individuais têm prioridade.
          </p>
        {/if}
      </fieldset>
    {/if}
    <div>
      <label for="category">Categoria</label>
      <input
        id="category" type="text" list="categories" autocomplete="off" maxlength="40"
        placeholder="Ex. Alimentação" bind:value={draft.category} oninput={() => { draft.override = true }}
      />
      <datalist id="categories">
        {#each target ? suggestions : [] as item}
          <option value={item}></option>
        {/each}
      </datalist>
      {#if individual}
        <div class="options">
          {#if draft.override}
            <button type="button" class="link" onclick={() => { draft.category = draft.defaults.category ?? ''; draft.override = false }}>
              Herdar categoria{draft.defaults.category ? ' · ' + draft.defaults.category : ''}
            </button>
          {:else}
            <span>{draft.defaults.category ? 'Categoria herdada' : 'Seguir padrão da pessoa'}</span>
          {/if}
          {#if !draft.override || draft.category.trim()}
            <button type="button" class="link" onclick={() => { draft.category = ''; draft.override = true }}>Sem categoria</button>
          {:else}
            <span>Sem categoria</span>
          {/if}
        </div>
      {/if}
    </div>
    <div>
      <label for="tags">Etiquetas</label>
      {#if draft.defaults.tags?.length}
        <div class="inherited">
          {#each draft.defaults.tags as tag}
            <button type="button" aria-pressed={!isExcluded(tag)} onclick={() => toggle(tag)}>{tag}</button>
          {/each}
        </div>
        <p class="hint">Toque para incluir ou ignorar uma etiqueta herdada.</p>
      {/if}
      <input id="tags" type="text" autocomplete="off" placeholder="Ex. Viagem, família" bind:value={draft.tags} />
      <p>Separe as etiquetas com vírgula.</p>
    </div>
    {#if draft.error}<p role="alert">{draft.error}</p>{/if}
    <footer>
      <button type="button" class="link reset" disabled={saving} onclick={reset}>
        {individual ? 'Restaurar padrão' : 'Limpar'}
      </button>
      <button type="button" disabled={saving} onclick={() => dialog.close()}>Cancelar</button>
      <button type="submit" class="primary-btn" disabled={saving}>{saving ? 'Salvando…' : 'Salvar'}</button>
    </footer>
  </form>
</dialog>

<style>
  dialog {
    margin: auto;
    width: min(420px, calc(100% - 24px));
    max-width: 100%;
    max-height: calc(100dvh - 32px);
    border: 1px solid var(--border-input);
    border-radius: 14px;
    background: var(--surface);
    color: var(--text);
    overflow-wrap: anywhere;
    color-scheme: dark;
  }

  dialog::backdrop { background: rgb(0 0 0 / 58%); }
  form { padding: clamp(14px, 4vw, 22px); display: grid; gap: 14px; grid-template-columns: minmax(0, 1fr); }
  .scope { font-weight: 600; color: var(--accent); }
  h2 { font-size: 21px; line-height: 1.3; margin: 3px 0 6px; }
  p, .options { font-size: 13px; line-height: 1.45; color: var(--muted); }
  label { display: block; margin-bottom: 6px; font-size: 14px; font-weight: 600; }
  input { width: 100%; background: var(--bg); font-size: 16px; }
  fieldset { min-width: 0; border: 0; padding: 0; }
  legend { font-size: 14px; font-weight: 600; margin-bottom: 3px; }
  fieldset label {
    display: flex;
    gap: 9px;
    align-items: baseline;
    min-height: 32px;
    padding-block: 5px;
    line-height: 1.4;
    font-weight: 400;
    margin: 0;
    cursor: pointer;
  }
  input[type="radio"] {
    flex: none;
    width: 16px;
    height: 16px;
    min-height: 0;
    accent-color: var(--accent);
    align-self: flex-start;
    margin-top: 2px;
  }
  fieldset p { margin-top: 4px; }
  input + p { margin-top: 6px; }
  .options, .inherited, footer { display: flex; align-items: center; flex-wrap: wrap; gap: 0 8px; }
  .inherited { gap: 6px; }
  .options { justify-content: space-between; min-height: 44px; margin-bottom: -12px; }
  .hint { margin: 6px 0 10px; }
  button { padding: 8px 12px; font-size: 13px; overflow-wrap: anywhere; }
  .link { border: 0; padding-inline: 0; background: transparent; color: var(--muted); }
  .link:hover, .options button { color: var(--accent); }
  .reset { margin-right: auto; }
  [aria-pressed="true"] { color: var(--accent); border-color: var(--border-hero); background: #2a261b; }
  .inherited [aria-pressed="false"] { text-decoration: line-through; color: var(--muted); }
  [role="alert"] { color: var(--red); }
  footer { justify-content: flex-end; padding-top: 12px; border-top: 1px solid var(--border); }
</style>
