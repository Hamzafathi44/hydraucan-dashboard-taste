import React, { useState } from 'react';
import { isoToFrench, frenchToIso, formatFrenchDateDigits } from '../lib/frenchDate';

// Audit fix phase 3: dates are entered and displayed as jj/mm/aaaa
// everywhere, whatever the browser locale is. A native <input
// type="date"> renders mm/dd/yyyy in a US-locale browser, while the
// tables show dd/mm/yyyy — so the input is a text field with a
// jj/mm/aaaa placeholder, dd/mm/yyyy validation and auto-inserted
// slashes. The STORED format is unchanged (ISO YYYY-MM-DD), so
// existing records, filters and PDFs keep working.
//
// onChange mimics a native input event:
//   { target: { name, value: <ISO YYYY-MM-DD or ''>, type: 'text' } }
// so every existing handleChange works unchanged. The value is only
// committed on blur (or when the field is emptied); an invalid date
// reverts to the last valid value and gets a red ring.

export const FrenchDateInput = ({
  name,
  value,
  onChange,
  className,
  required,
  title,
  placeholder = 'jj/mm/aaaa',
  disabled,
}) => {
  const [text, setText] = useState(() => isoToFrench(value));
  const [invalid, setInvalid] = useState(false);

  // The displayed text follows the stored value when the parent
  // changes it (form reset after save, edit prefill, filter clear)
  // — the "adjust state during render" pattern, same as
  // SrmReportModal's form reset, instead of setState in an effect.
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    setText(isoToFrench(value));
    setInvalid(false);
  }

  const handleChange = (e) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 8);
    setText(formatFrenchDateDigits(digits));
    setInvalid(false);
  };

  const commit = () => {
    const trimmed = text.trim();
    if (trimmed === '') {
      if (value) onChange({ target: { name, value: '', type: 'text' } });
      setInvalid(false);
      return;
    }
    const iso = frenchToIso(trimmed);
    if (iso === null) {
      // Invalid date (e.g. 31/02/2026, partial input): revert to the
      // last valid value and flag it, instead of storing garbage.
      setText(isoToFrench(value));
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (iso !== value) {
      onChange({ target: { name, value: iso, type: 'text' } });
    } else {
      setText(isoToFrench(iso));
    }
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      name={name}
      value={text}
      onChange={handleChange}
      onBlur={commit}
      placeholder={placeholder}
      required={required}
      title={title || 'Date au format jj/mm/aaaa'}
      disabled={disabled}
      autoComplete="off"
      style={invalid ? { borderColor: '#ef4444', boxShadow: '0 0 0 1px #ef4444' } : undefined}
      className={className}
    />
  );
};

export default FrenchDateInput;
