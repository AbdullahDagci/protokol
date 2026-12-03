// Türkiye plaka formatı: yazarken "25A" → "25 A", "25ABC1" → "25 ABC 1"
export function formatPlate(value) {
  if (!value) return '';
  const raw = value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  let result = '';
  let i = 0;
  // İl kodu: 1-2 rakam
  while (i < raw.length && i < 2 && /\d/.test(raw[i])) { result += raw[i]; i++; }
  // Harf grubu öncesi boşluk
  if (i < raw.length && /[A-Z]/.test(raw[i])) result += ' ';
  // Harfler: 1-3 harf
  let lc = 0;
  while (i < raw.length && lc < 3 && /[A-Z]/.test(raw[i])) { result += raw[i]; i++; lc++; }
  // Rakam grubu öncesi boşluk
  if (i < raw.length && /\d/.test(raw[i])) result += ' ';
  // Son rakamlar: 2-4 rakam
  let dc = 0;
  while (i < raw.length && dc < 4 && /\d/.test(raw[i])) { result += raw[i]; i++; dc++; }
  // Kalan karakterler (desene uymayanlar)
  if (i < raw.length) result += raw.slice(i);
  return result;
}
