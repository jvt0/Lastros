import { normalizeFingerprintText } from '../domain/fingerprint';

export function normalizeBankTransactionId(value?: string): string | undefined {
  const id = value?.trim();
  if (!id) return undefined;

  // Só a comparação de marcadores usa texto normalizado. O ID real mantém
  // maiúsculas, acentos, pontuação, espaços internos e zeros à esquerda.
  const marker = normalizeFingerprintText(id);
  if (/^(?:[-–—]+|0+|n\s*\/?\s*a|null)$/.test(marker) ||
      /^(?:sem |s\s*\/\s*)(?:id|identifica(?:cao|dor)|informacao|registro|referencia)$/.test(marker) ||
      /^(?:nao (?:informad[oa]|disponivel|identificad[oa]|se aplica|fornecid[oa])|indisponivel|inexistente)$/.test(marker)) {
    return undefined;
  }
  return id;
}

export function trustedId(value: string) {
  const id = normalizeBankTransactionId(value)
  return id && !/^(?:n\/?d|none|undefined|0+([.,-]0+)+)$/i.test(id) ? id : undefined
}
