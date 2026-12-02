/** Masks phone numbers / long digit runs to their last 4 digits (contracts: never log full phone numbers). */
export function maskPhones(input: string): string {
  return input.replace(/\+?\d[\d\s-]{6,}\d/g, (m) => {
    const digits = m.replace(/\D/g, '');
    return `***${digits.slice(-4)}`;
  });
}

/** Removes bearer tokens / JWT-looking strings / api keys from free text. */
export function scrubSecrets(input: string): string {
  return maskPhones(
    input
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
      .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, '[jwt]')
      .replace(/(password|passwd|pwd|token|secret|api[_-]?key)(["'\s:=]+)([^"'\s,&}]+)/gi, '$1$2[redacted]'),
  );
}
