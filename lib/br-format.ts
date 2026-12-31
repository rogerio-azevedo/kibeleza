export function normalizeSearchText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function extractDigits(raw: string): string {
  return raw.replace(/\D+/g, "");
}

export type NormalizedPhone = {
  e164: string;
  formatted: string;
};

/**
 * Normaliza telefone brasileiro (com ou sem +55, DDD com 10 ou 11 dígitos)
 * ou internacional E.164 explícito (`+...`, 8 a 15 dígitos).
 */
export function normalizePhoneNumber(
  raw: string,
  defaultCountryCode: "55" = "55",
): NormalizedPhone | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const hasExplicitPlus = trimmed.startsWith("+");
  const digits = extractDigits(trimmed);

  if (hasExplicitPlus) {
    if (digits.length < 8 || digits.length > 15 || digits.startsWith("0")) {
      return null;
    }
    const e164 = `+${digits}`;
    return {
      e164,
      formatted: formatPhoneForDisplay(e164),
    };
  }

  let national = digits;
  if (national.startsWith("0") && (national.length === 11 || national.length === 12)) {
    national = national.slice(1);
  }
  if (
    national.startsWith(defaultCountryCode) &&
    (national.length === 12 || national.length === 13)
  ) {
    national = national.slice(defaultCountryCode.length);
  }

  if (national.length !== 10 && national.length !== 11) {
    return null;
  }

  const ddd = Number(national.slice(0, 2));
  if (!Number.isInteger(ddd) || ddd < 11 || ddd > 99) {
    return null;
  }

  const e164 = `+${defaultCountryCode}${national}`;
  return {
    e164,
    formatted: formatPhoneForDisplay(e164),
  };
}

export const PENDING_PHONE_DISPLAY = "Celular pendente";

export function formatPhoneOrPending(
  e164: string | null | undefined,
): string {
  if (!e164 || e164.trim().length === 0) {
    return PENDING_PHONE_DISPLAY;
  }
  return formatPhoneForDisplay(e164);
}

export function formatPhoneForDisplay(e164: string): string {
  const digits = extractDigits(e164);
  if (digits.startsWith("55") && digits.length === 13) {
    const ddd = digits.slice(2, 4);
    const p1 = digits.slice(4, 9);
    const p2 = digits.slice(9, 13);
    return `(${ddd}) ${p1}-${p2}`;
  }
  if (digits.startsWith("55") && digits.length === 12) {
    const ddd = digits.slice(2, 4);
    const p1 = digits.slice(4, 8);
    const p2 = digits.slice(8, 12);
    return `(${ddd}) ${p1}-${p2}`;
  }
  return e164.startsWith("+") ? e164 : `+${digits}`;
}

/**
 * Valida CPF com dígitos verificadores oficiais da Receita Federal.
 * Retorna somente os 11 dígitos como string (preservando zeros à esquerda).
 */
export function normalizeAndValidateCpf(raw: string): string | null {
  const digits = extractDigits(raw);
  if (digits.length !== 11) return null;
  if (/^(\d)\1{10}$/.test(digits)) return null;

  let sum1 = 0;
  for (let i = 0; i < 9; i++) {
    sum1 += Number(digits[i]) * (10 - i);
  }
  const rem1 = (sum1 * 10) % 11;
  const check1 = rem1 === 10 ? 0 : rem1;
  if (check1 !== Number(digits[9])) return null;

  let sum2 = 0;
  for (let i = 0; i < 10; i++) {
    sum2 += Number(digits[i]) * (11 - i);
  }
  const rem2 = (sum2 * 10) % 11;
  const check2 = rem2 === 10 ? 0 : rem2;
  if (check2 !== Number(digits[10])) return null;

  return digits;
}

export function formatCpfForDisplay(cpfDigits: string): string {
  const digits = extractDigits(cpfDigits);
  if (digits.length !== 11) return cpfDigits;
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`;
}

export function normalizeCep(raw: string): string | null {
  const digits = extractDigits(raw);
  if (digits.length !== 8) return null;
  return `${digits.slice(0, 5)}-${digits.slice(5, 8)}`;
}

export function formatBirthDatePtBr(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  return `${match[3]}/${match[2]}/${match[1]}`;
}
