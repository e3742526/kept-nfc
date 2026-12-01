import type { UhfBits } from './identity.ts';

// GS1 TDS 2.2, §14.6.1. Both schemes have 44 bits of company prefix and item reference.
const COMPANY_PREFIX_BITS = [40, 37, 34, 30, 27, 24, 20];
const SERIAL_CHARACTER = /^[\da-z!"%&'()*+,./:;<=>?_-]$/i;

function serial198(bits: string): string | null {
  let serial = '';
  let padding = false;
  for (let offset = 58; offset < 198; offset += 7) {
    const value = parseInt(bits.slice(offset, offset + 7), 2);
    if (value === 0) {
      padding = true;
      continue;
    }
    const character = String.fromCharCode(value);
    if (padding || !SERIAL_CHARACTER.test(character)) return null;
    serial += character;
  }
  return serial || null;
}

export type Sgtin = {
  scheme: 'sgtin-96' | 'sgtin-198';
  gtin14: string;
  serial: string;
  filter: number;
};

/** Optional retail metadata. Unknown or malformed encodings leave the raw EPC usable. */
export function decodeSgtin(epc: UhfBits): Sgtin | null {
  const header = epc.hex.slice(0, 2);
  const is96 = header === '30' && epc.bitLength === 96;
  const is198 = header === '36' && epc.bitLength === 198;
  if (!is96 && !is198) return null;

  const bits = Array.from(epc.hex, (digit) =>
    parseInt(digit, 16).toString(2).padStart(4, '0'),
  ).join('');
  const partition = parseInt(bits.slice(11, 14), 2);
  const prefixBits = COMPANY_PREFIX_BITS[partition];
  if (prefixBits === undefined) return null;

  const company = parseInt(bits.slice(14, 14 + prefixBits), 2)
    .toString()
    .padStart(12 - partition, '0');
  const item = parseInt(bits.slice(14 + prefixBits, 58), 2)
    .toString()
    .padStart(1 + partition, '0');
  if (company.length !== 12 - partition || item.length !== 1 + partition) return null;

  const serial = is96 ? parseInt(bits.slice(58, 96), 2).toString() : serial198(bits);
  if (serial === null) return null;
  const body = `${item[0]}${company}${item.slice(1)}`;
  const sum = Array.from(body).reduce(
    (sum, digit, index) => sum + Number(digit) * (index % 2 === 0 ? 3 : 1),
    0,
  );
  return {
    scheme: is96 ? 'sgtin-96' : 'sgtin-198',
    gtin14: `${body}${(10 - (sum % 10)) % 10}`,
    serial,
    filter: parseInt(bits.slice(8, 11), 2),
  };
}
