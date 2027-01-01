// Indian number plates: CG 10 AB 1234, older ones without letters in the middle, and the 22 BH 1234 AA series.
const STATES = new Set('AN AP AR AS BR CG CH DD DL DN GA GJ HP HR JH JK KA KL LA LD MH ML MN MP MZ NL OD OR PB PY RJ SK TG TN TR TS UA UK UP WB'.split(' '));
const STATE = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/;
const BHARAT = /^(\d{2})BH(\d{4})([A-Z]{1,2})$/;

/** The one way a plate is stored, so that "cg-10 ab 12" and "CG10AB0012" are the same vehicle. Null if it is not a plate. */
export function readPlate(text) {
  const plain = String(text ?? '').toUpperCase().replace(/[\s.-]/g, '');
  if (BHARAT.test(plain)) return plain;
  const [, state, district, letters, number] = STATE.exec(plain) ?? [];
  if (!STATES.has(state) || Number(number) === 0 || Number(district) === 0) return null;
  return `${state}${district.padStart(2, '0')}${letters}${number.padStart(4, '0')}`;
}
