// Turns what a person types into +251XXXXXXXXX (or another international number).
// Returns null when it does not look like a phone number.
export function normalizePhone(raw) {
  let s = String(raw ?? '').trim().replace(/[\s\-().]/g, '');
  if (!s) return null;
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (/^\+?251\d{9}$/.test(s)) return '+' + s.replace(/^\+/, ''); // 251911223344, +251911223344
  if (/^0\d{9}$/.test(s)) return '+251' + s.slice(1); //               0911223344
  if (/^[79]\d{8}$/.test(s)) return '+251' + s; //                     911223344
  if (/^\+[1-9]\d{7,14}$/.test(s)) return s; //                        other countries
  return null;
}
