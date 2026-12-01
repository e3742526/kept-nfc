export type UhfBits = Readonly<{ raw: string; hex: string; bitLength: number }>;

export type UhfIdentity = Readonly<{
  epc: UhfBits;
  /** True only when the adapter has verified that these TID bits include a serial number. */
  tid?: UhfBits & { readonly serialized: boolean };
}>;

/** Canonical hex is MSB-first, with only zero padding in the final partial nibble. */
export function normalizeUhfBits(raw: string, bitLength = raw.length * 4): UhfBits {
  if (
    !Number.isInteger(bitLength) ||
    bitLength < 1 ||
    bitLength > 512 ||
    raw.length !== Math.ceil(bitLength / 4) ||
    !/^[\da-f]+$/i.test(raw)
  ) {
    throw new RangeError('Invalid UHF identifier.');
  }
  const padding = raw.length * 4 - bitLength;
  if (parseInt(raw.slice(-1), 16) % 2 ** padding !== 0) {
    throw new RangeError('Invalid UHF identifier padding.');
  }
  return { raw, hex: raw.toUpperCase(), bitLength };
}

export function uhfBitsKey({ hex, bitLength }: UhfBits): string {
  return `${bitLength}:${hex}`;
}
