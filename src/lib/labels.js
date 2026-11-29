// Display-time label normalisation (Audit fix phase 1, copy only).
// Stored values are NEVER changed here: these helpers only decide how
// labels are grouped and shown. The same record can be written
// "beton", "Beton" or "BETON" (or "FUITE" vs "FUITE " with a trailing
// space) — for display they are one label.
//
// Rules:
// - Grouping key: accents stripped, punctuation/whitespace removed,
//   upper-cased. So "T.N" and "Tn" share a key, "C.D" and "CD" share
//   a key, "FUITE " and "FUITE" share a key. "CDR" stays its own key:
//   ambiguous abbreviations are NOT merged (needs Michael's call on
//   what C.D / CD / CDR each mean).
// - Display: a SMALL alias map only for clear typos / canonical
//   French spellings (Fiance -> Faïence, Betn -> Béton). Everything
//   else is title-cased from its own spelling, keeping dotted
//   acronyms (C.D, T.N) and known short acronyms (CD, PVC, …) as-is.
// - A label that is blank after trimming displays as "Non renseigné",
//   never as an empty cell.

export const LABEL_ALIASES = {
  FAIENCE: 'Faïence',
  FIANCE: 'Faïence',
  BETON: 'Béton',
  BETN: 'Béton',
};

const KNOWN_ACRONYMS = new Set([
  'CD', 'CDR', 'TN', 'PVC', 'PEHD', 'PE', 'AC', 'FG', 'FD', 'DN', 'RNVL', 'FUITE', 'SRM',
]);

// Grouping key for a label: accents + punctuation + whitespace removed,
// upper-cased. '' for a blank/missing label.
export function labelKey(value) {
  if (value == null) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '')
    .toUpperCase();
}

// Canonical display label for a raw stored value.
export function displayLabel(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return 'Non renseigné';
  const key = labelKey(raw);
  if (!key) return 'Non renseigné';
  if (LABEL_ALIASES[key]) return LABEL_ALIASES[key];
  return raw
    .split(/\s+/)
    .map((word) => {
      if (word.includes('.')) return word; // C.D, T.N keep their dots
      const upper = word.toUpperCase();
      if (KNOWN_ACRONYMS.has(upper)) return upper;
      return upper.charAt(0) + word.slice(1).toLowerCase();
    })
    .join(' ');
}

// Canonical grouping key: the alias map folds clear typos into their
// canonical label (Betn -> Béton, Fiance -> Faïence), so typo variants
// merge with the correctly-spelled group instead of forming a second
// slice that merely displays the same name.
export function canonicalKey(value) {
  const key = labelKey(value);
  if (!key) return '';
  if (LABEL_ALIASES[key]) return labelKey(LABEL_ALIASES[key]);
  return key;
}

// Group items by label key. Returns [{ name, value }] sorted by count
// desc, where name is the canonical display label (first-seen spelling
// within the group). Blank labels group under "Non renseigné".
export function groupByLabel(items, getValue) {
  const groups = new Map();
  for (const item of items) {
    const raw = getValue(item);
    const key = canonicalKey(raw);
    const existing = groups.get(key);
    if (existing) {
      existing.value += 1;
    } else {
      groups.set(key, { raw: String(raw ?? '').trim(), value: 1 });
    }
  }
  return [...groups.values()]
    .map((g) => ({ name: displayLabel(g.raw), value: g.value }))
    .sort((a, b) => b.value - a.value);
}
