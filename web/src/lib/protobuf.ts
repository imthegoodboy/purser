/** A minimal protobuf reader/writer: just enough for Cosmos TxRaw/TxBody. */

export interface Field {
  num: number;
  wire: number;
  /** Offset of the field key. */
  start: number;
  /** Offset just past the field. */
  end: number;
  /** Payload of a length-delimited field. */
  payload?: Uint8Array;
  /** Value of a varint field. */
  value?: bigint;
}

export class ProtobufError extends Error {}

export function readVarint(buf: Uint8Array, pos: number): [bigint, number] {
  let result = 0n;
  let shift = 0n;
  for (let i = 0; i < 10; i++) {
    if (pos >= buf.length) throw new ProtobufError("truncated varint");
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [result, pos];
    shift += 7n;
  }
  throw new ProtobufError("varint too long");
}

export function fields(buf: Uint8Array): Field[] {
  const out: Field[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const start = pos;
    const [key, p1] = readVarint(buf, pos);
    pos = p1;
    const num = Number(key >> 3n);
    const wire = Number(key & 7n);
    if (wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      const end = p2 + Number(len);
      if (end > buf.length) throw new ProtobufError("truncated field");
      out.push({ num, wire, start, end, payload: buf.subarray(p2, end) });
      pos = end;
    } else if (wire === 0) {
      const [value, p2] = readVarint(buf, pos);
      out.push({ num, wire, start, end: p2, value });
      pos = p2;
    } else if (wire === 1 || wire === 5) {
      pos += wire === 1 ? 8 : 4;
      if (pos > buf.length) throw new ProtobufError("truncated fixed field");
      out.push({ num, wire, start, end: pos });
    } else {
      throw new ProtobufError(`unsupported wire type ${wire}`);
    }
  }
  return out;
}

export function varint(n: number | bigint): Uint8Array {
  let v = BigInt(n);
  const out: number[] = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Uint8Array.from(out);
}

export function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const utf8 = new TextEncoder();

/** A length-delimited field (wire type 2). */
export function lenField(num: number, payload: Uint8Array | string): Uint8Array {
  const bytes = typeof payload === "string" ? utf8.encode(payload) : payload;
  return concatBytes([varint((num << 3) | 2), varint(bytes.length), bytes]);
}
