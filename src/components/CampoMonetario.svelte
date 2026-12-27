<script lang="ts">
  import { amountPasteText, formatAmountEdit, normalizeTransactionAmount } from '../analytics/transactionFilters'

  interface Props {
    id: string
    label: string
    value: string
    onchange: (value: string) => void
  }

  const { id, label, value, onchange }: Props = $props()

  function update(input: HTMLInputElement, raw: string, start: number, end = start) {
    const direction = input.selectionDirection ?? 'none'
    const edit = formatAmountEdit(raw, start, end)
    if (!edit) {
      if (input.value !== value) {
        input.value = value
        input.setSelectionRange(start, end, direction)
      }
      return
    }
    if (input.value !== edit.value) {
      input.value = edit.value
      input.setSelectionRange(edit.start, edit.end, direction)
    }
    if (value !== edit.value) onchange(edit.value)
  }

  function handleInput(event: Event & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget
    update(input, input.value, input.selectionStart ?? 0, input.selectionEnd ?? 0)
  }

  function handlePaste(event: ClipboardEvent & { currentTarget: HTMLInputElement }) {
    event.preventDefault()
    const pasted = amountPasteText(event.clipboardData?.getData('text/plain') ?? '')
    if (pasted === null) return
    const input = event.currentTarget
    const start = input.selectionStart ?? 0
    const end = input.selectionEnd ?? start
    update(input, input.value.slice(0, start) + pasted + input.value.slice(end), start + pasted.length)
  }

  function deleteAcrossSeparator(event: InputEvent & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget
    const caret = input.selectionStart ?? 0
    if (caret !== input.selectionEnd || !event.cancelable) return
    const backward = event.inputType === 'deleteContentBackward' && input.value[caret - 1] === '.'
    const forward = event.inputType === 'deleteContentForward' && input.value[caret] === '.'
    if (!backward && !forward) return

    event.preventDefault()
    const start = backward ? caret - 2 : caret
    const end = backward ? caret : caret + 2
    update(input, input.value.slice(0, start) + input.value.slice(end), start)
  }
</script>

<label for={id}>{label}</label>
<div class="amount">
  <span aria-hidden="true">R$</span>
  <input
    {id}
    type="text"
    inputmode="decimal"
    placeholder="0,00"
    title="Valor em reais. Use vírgula para separar os centavos."
    {value}
    onbeforeinput={deleteAcrossSeparator}
    oninput={handleInput}
    onpaste={handlePaste}
    onblur={() => onchange(normalizeTransactionAmount(value))}
  />
</div>

<style>
  label {
    display: block;
    color: var(--muted);
    font-size: 12px;
    margin-bottom: 4px;
  }

  .amount {
    position: relative;
  }

  input {
    width: 100%;
    padding-inline-start: 36px;
    background: var(--bg);
    font-size: 14px;
  }

  span {
    position: absolute;
    inset-inline-start: 12px;
    top: 50%;
    transform: translateY(-50%);
    color: var(--muted);
    font-size: 14px;
    pointer-events: none;
  }
</style>
