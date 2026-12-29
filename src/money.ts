import { ValidationError } from "./errors.js";

/** Currencies with no subunit in everyday use, so amounts must be whole units. */
const WHOLE_UNIT_ONLY = new Set(["UGX", "RWF", "XOF", "XAF"]);

/** Converts a decimal amount such as "2500.50" to hundredths, without float drift. */
export function toMinor(major: string | number): number {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(major).trim());
  if (!match) throw new ValidationError(`Not a decimal amount: ${String(major)}`);
  const fraction = (match[3] ?? "").replace(/0+$/, "");
  if (fraction.length > 2) {
    throw new ValidationError(`More than two decimal places: ${String(major)}`);
  }
  const value = Number(match[2]) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(value)) throw new ValidationError("Amount is too large");
  return match[1] && value ? -value : value;
}

/** Converts hundredths to a decimal number: 250050 becomes 2500.5. */
export function toMajor(minor: number): number {
  return minor / 100;
}

/** Reads a provider's decimal amount. Tolerates float noise like 10.000000001. */
export function readMajor(value: unknown): number {
  const n = typeof value === "string" ? Number(value.replace(/,/g, "")) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) {
    throw new ValidationError(`Provider sent an unreadable amount: ${String(value)}`);
  }
  return Math.round(n * 100);
}

export function checkCurrency(currency: string): void {
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new ValidationError(`currency must be an ISO code like "NGN", got ${currency}`);
  }
}

export function checkAmount(amount: number, currency?: string): void {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new ValidationError(
      `amount must be a positive integer in hundredths (NGN 50.00 is 5000), got ${amount}`,
    );
  }
  if (currency !== undefined) {
    checkCurrency(currency);
    if (WHOLE_UNIT_ONLY.has(currency) && amount % 100 !== 0) {
      throw new ValidationError(`${currency} has no subunit: amount must be a multiple of 100`);
    }
  }
}
