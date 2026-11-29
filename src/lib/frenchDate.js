// Audit fix phase 3: French date helpers. The stored format stays
// ISO YYYY-MM-DD; only the displayed/typed format is jj/mm/aaaa, so
// existing records, filters and PDFs keep working. Kept in this
// module (not in the component file) so the component file only
// exports the component, per the react-refresh lint rule.

// ISO YYYY-MM-DD -> jj/mm/aaaa. Returns '' for anything else
// (empty value, or a non-ISO string such as a datetime).
export const isoToFrench = (iso) => {
  if (!iso || typeof iso !== 'string') return '';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  return `${m[3]}/${m[2]}/${m[1]}`;
};

// jj/mm/aaaa (slashes optional — digits only is enough) -> ISO
// YYYY-MM-DD, or null when it is not a real calendar date
// (31/02/2026, 29/02/2025, partial input, 2-digit year, ...).
export const frenchToIso = (text) => {
  const digits = String(text || '').replace(/\D/g, '');
  if (digits.length !== 8) return null;
  const day = Number(digits.slice(0, 2));
  const month = Number(digits.slice(2, 4));
  const year = Number(digits.slice(4, 8));
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

// "28112026" -> "28/11/2026", "2811" -> "28/11", "28" -> "28".
export const formatFrenchDateDigits = (digits) => {
  const d = digits.slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
};
