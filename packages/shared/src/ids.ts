const RANDOM_BYTES = 10;
const TIMESTAMP_HEX_LENGTH = 12;
const UUID_VERSION_7 = 0x70;
const UUID_VARIANT_RFC4122 = 0x80;

/** UUIDv7 (RFC 9562): time-ordered, so ids sort roughly by creation time. */
export function newId(now: number = Date.now()): string {
  const random = crypto.getRandomValues(new Uint8Array(RANDOM_BYTES));
  random[0] = (random[0]! & 0x0f) | UUID_VERSION_7;
  random[2] = (random[2]! & 0x3f) | UUID_VARIANT_RFC4122;

  const hex =
    now.toString(16).padStart(TIMESTAMP_HEX_LENGTH, '0') +
    Array.from(random, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
