import { normalizeFingerprintText } from '../domain/fingerprint';
import {
  COUNTERPARTY_STOP_TERMS,
  OWN_TRANSFER_STRONG_TERMS,
} from '../domain/constants';

export type OwnTransferDetectionInput = {
  description?: string;
  counterparty?: string;
};

export function normalizeCounterparty(value?: string | null): string | undefined {
  if (!value) {
    return undefined;
  }

  let normalizedValue = normalizeCounterpartyText(value);

  if (!normalizedValue) {
    return undefined;
  }

  for (const term of COUNTERPARTY_STOP_TERMS) {
    normalizedValue = normalizedValue.replace(buildWholeWordRegex(term), ' ');
  }

  normalizedValue = normalizedValue.replace(/\s+/g, ' ').trim();

  return normalizedValue || undefined;
}

export function detectOwnTransfer(input: OwnTransferDetectionInput): boolean | undefined {
  // Marcadores completos de operação. Nomes de empresas nunca completam
  // uma frase iniciada na descrição, nem indicam titularidade por substring.
  const description = normalizeFingerprintText(input.description ?? '');
  const counterparty = normalizeFingerprintText(input.counterparty ?? '');
  if (OWN_TRANSFER_STRONG_TERMS.some(term => description === term)) return true;
  if (counterparty === 'conta propria' || counterparty === 'mesma titularidade') return true;
  if (/^(?:pix (?:enviado|recebido)|transferencia|ted) [-–] conta propria$/.test(description)) return true;
  if (/^(?:pix|transferencia|transf|ted)\b.*\s[-–·]\smesma titularidade$/.test(description)) return true;
  return undefined;
}

function normalizeCounterpartyText(value?: string): string {
  if (!value) {
    return '';
  }

  return normalizeFingerprintText(value)
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildWholeWordRegex(value: string): RegExp {
  return new RegExp(`\\b${escapeRegExp(value)}\\b`, 'g');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
