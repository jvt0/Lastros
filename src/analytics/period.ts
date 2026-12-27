import type { Transaction } from '../domain/types';
import { normalizeTransactionDate } from '../normalization/date';

export type PeriodPreset =
  | 'all'
  | 'current_month'
  | 'previous_month'
  | 'last_30_days'
  | 'last_90_days'
  | 'last_365_days'
  | 'custom';

export type PeriodSelection = {
  preset: PeriodPreset;
  customStart?: string;
  customEnd?: string;
};

export type ResolvedPeriodStatus = 'all' | 'active' | 'incomplete_custom' | 'invalid_custom';

export type ResolvedPeriod = {
  preset: PeriodPreset;
  label: string;
  status: ResolvedPeriodStatus;
  startDate: string | null;
  endDate: string | null;
  error: string | null;
};

export const PERIOD_OPTIONS: ReadonlyArray<{ value: PeriodPreset; label: string }> = [
  { value: 'all', label: 'Todo o período' },
  { value: 'current_month', label: 'Mês atual' },
  { value: 'previous_month', label: 'Mês anterior' },
  { value: 'last_30_days', label: 'Últimos 30 dias' },
  { value: 'last_90_days', label: 'Últimos 90 dias' },
  { value: 'last_365_days', label: 'Últimos 365 dias' },
  { value: 'custom', label: 'Intervalo personalizado' },
];

type CalendarParts = {
  year: number;
  month: number;
  day: number;
};

const PRESET_LABELS: Record<PeriodPreset, string> = {
  all: 'Todo o período',
  current_month: 'Mês atual',
  previous_month: 'Mês anterior',
  last_30_days: 'Últimos 30 dias',
  last_90_days: 'Últimos 90 dias',
  last_365_days: 'Últimos 365 dias',
  custom: 'Intervalo personalizado',
};

function formatIsoCalendarDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function getLocalCalendarIsoDate(now: Date = new Date()): string {
  return formatIsoCalendarDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function parseIsoCalendarDate(iso: string | undefined | null): string | null {
  if (!iso) return null;
  const trimmed = iso.trim();
  if (!trimmed) return null;
  try {
    return normalizeTransactionDate(trimmed, 'yyyy-MM-dd').date;
  } catch {
    return null;
  }
}

function splitVerifiedIsoDate(iso: string): CalendarParts {
  const [year, month, day] = iso.split('-').map(Number);
  return { year, month, day };
}

function addCalendarDays(iso: string, deltaDays: number): string {
  const { year, month, day } = splitVerifiedIsoDate(iso);
  const utc = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatIsoCalendarDate(
    utc.getUTCFullYear(),
    utc.getUTCMonth() + 1,
    utc.getUTCDate(),
  );
}

function getMonthBounds(year: number, month: number): { startDate: string; endDate: string } {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const last = new Date(Date.UTC(year, month, 0));
  return {
    startDate: formatIsoCalendarDate(
      first.getUTCFullYear(),
      first.getUTCMonth() + 1,
      first.getUTCDate(),
    ),
    endDate: formatIsoCalendarDate(
      last.getUTCFullYear(),
      last.getUTCMonth() + 1,
      last.getUTCDate(),
    ),
  };
}

export function formatBrPeriodDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

export function formatBrPeriodRange(startDate: string, endDate: string): string {
  if (startDate === endDate) {
    return formatBrPeriodDate(startDate);
  }
  return `${formatBrPeriodDate(startDate)} a ${formatBrPeriodDate(endDate)}`;
}

export function resolvePeriodRange(
  selection: PeriodSelection,
  referenceDate: Date | string = new Date(),
): ResolvedPeriod {
  const { preset } = selection;
  const label = PRESET_LABELS[preset];

  if (preset === 'all') {
    return {
      preset,
      label,
      status: 'all',
      startDate: null,
      endDate: null,
      error: null,
    };
  }

  if (preset === 'custom') {
    const rawStart = selection.customStart?.trim() ?? '';
    const rawEnd = selection.customEnd?.trim() ?? '';

    if (!rawStart && !rawEnd) {
      return {
        preset,
        label,
        status: 'incomplete_custom',
        startDate: null,
        endDate: null,
        error: null,
      };
    }

    if (!rawStart || !rawEnd) {
      return {
        preset,
        label,
        status: 'incomplete_custom',
        startDate: null,
        endDate: null,
        error: 'Informe a data inicial e a data final para aplicar o intervalo personalizado.',
      };
    }

    const startDate = parseIsoCalendarDate(rawStart);
    const endDate = parseIsoCalendarDate(rawEnd);

    if (!startDate || !endDate) {
      return {
        preset,
        label,
        status: 'invalid_custom',
        startDate: null,
        endDate: null,
        error: 'Informe datas válidas do calendário para o intervalo personalizado.',
      };
    }

    if (startDate > endDate) {
      return {
        preset,
        label,
        status: 'invalid_custom',
        startDate,
        endDate,
        error: 'A data inicial não pode ser posterior à data final.',
      };
    }

    return {
      preset,
      label,
      status: 'active',
      startDate,
      endDate,
      error: null,
    };
  }

  const refIso =
    typeof referenceDate === 'string'
      ? parseIsoCalendarDate(referenceDate) ?? getLocalCalendarIsoDate()
      : getLocalCalendarIsoDate(referenceDate);

  const refParts = splitVerifiedIsoDate(refIso);

  switch (preset) {
    case 'current_month': {
      const bounds = getMonthBounds(refParts.year, refParts.month);
      return {
        preset,
        label,
        status: 'active',
        startDate: bounds.startDate,
        endDate: bounds.endDate,
        error: null,
      };
    }
    case 'previous_month': {
      const bounds = getMonthBounds(refParts.year, refParts.month - 1);
      return {
        preset,
        label,
        status: 'active',
        startDate: bounds.startDate,
        endDate: bounds.endDate,
        error: null,
      };
    }
    case 'last_30_days': {
      return {
        preset,
        label,
        status: 'active',
        startDate: addCalendarDays(refIso, -29),
        endDate: refIso,
        error: null,
      };
    }
    case 'last_90_days': {
      return {
        preset,
        label,
        status: 'active',
        startDate: addCalendarDays(refIso, -89),
        endDate: refIso,
        error: null,
      };
    }
    case 'last_365_days': {
      return {
        preset,
        label,
        status: 'active',
        startDate: addCalendarDays(refIso, -364),
        endDate: refIso,
        error: null,
      };
    }
  }
}

export function isDateInPeriod(date: string, period: ResolvedPeriod): boolean {
  if (period.status === 'all') return true;
  if (period.status !== 'active' || !period.startDate || !period.endDate) return false;
  return date >= period.startDate && date <= period.endDate;
}

export function filterTransactionsByPeriod<T extends Pick<Transaction, 'date'>>(
  transactions: readonly T[],
  period: ResolvedPeriod,
): T[] {
  return transactions.filter(tx => isDateInPeriod(tx.date, period));
}
