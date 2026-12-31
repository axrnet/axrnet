/** Escape untrusted text before interpolating it into an HTML text/attribute context. */
export function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

/** Convert untrusted percentage data to a finite value in the inclusive 0..100 range. */
export function clampPercentage(value) {
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(numeric)) return 0;
  return Math.min(100, Math.max(0, numeric));
}

/** Prefix formula-like CSV values so spreadsheet programs treat them as text. */
export function safeCsvCell(value) {
  const text = String(value ?? '');
  const leading = text.replace(/^[\s\u0000-\u001f\ufeff]+/u, '');
  const startsWithControl = /^[\t\r\n\u0000-\u001f]/u.test(text);
  const startsWithFormula = /^[=+\-@]/u.test(leading);
  return startsWithControl || startsWithFormula ? `'${text}` : text;
}
