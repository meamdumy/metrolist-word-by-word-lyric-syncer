/* Whisper Lyric Fetcher — rewrites 64-bit float (DOUBLE) constants in an ONNX model as 32-bit floats.
 *
 * The Demucs export does its inverse STFT overlap-add in DOUBLE, and onnxruntime-web has no DOUBLE
 * kernels for those ops. Nothing else in the model produces DOUBLE, so turning those constants into
 * FLOAT makes the whole chain FLOAT. Only Constant / ConstantOfShape node attributes are touched; the
 * protobuf around them is re-encoded with corrected lengths.
 *
 * onnx.proto field numbers used: ModelProto.graph = 7; GraphProto.node = 1; NodeProto.attribute = 5;
 * AttributeProto.t = 5; TensorProto: data_type = 2, float_data = 4, raw_data = 9, double_data = 10.
 */
const DOUBLE = 11, FLOAT = 1;

export function readVarint(b, p) {
  let v = 0, mul = 1, byte;
  do { byte = b[p++]; v += (byte & 0x7f) * mul; mul *= 128; } while (byte & 0x80);
  return [v, p];
}
export function varint(v) {
  const out = [];
  do { let byte = v % 128; v = Math.floor(v / 128); if (v > 0) byte |= 0x80; out.push(byte); } while (v > 0);
  return Uint8Array.from(out);
}

/** Split a message into fields: [{field, wire, start, end, dataStart, dataEnd}]. */
export function fields(b, from, to) {
  const out = [];
  let p = from;
  while (p < to) {
    const start = p;
    let key; [key, p] = readVarint(b, p);
    const field = Math.floor(key / 8), wire = key & 7;
    let dataStart = p, dataEnd;
    if (wire === 0) { [, p] = readVarint(b, p); dataEnd = p; }
    else if (wire === 1) { p += 8; dataEnd = p; }
    else if (wire === 5) { p += 4; dataEnd = p; }
    else if (wire === 2) { let len; [len, p] = readVarint(b, p); dataStart = p; p += len; dataEnd = p; }
    else throw new Error('Unsupported protobuf wire type ' + wire);
    out.push({ field, wire, start, end: p, dataStart, dataEnd });
  }
  return out;
}

export function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
export const lenField = (field, data) => [varint(field * 8 + 2), varint(data.length), data];

/** TensorProto bytes → patched bytes (or null when it isn't DOUBLE). */
function patchTensor(b, from, to) {
  const fs = fields(b, from, to);
  const dt = fs.find((f) => f.field === 2 && f.wire === 0);
  if (!dt || readVarint(b, dt.dataStart)[0] !== DOUBLE) return null;
  const parts = [];
  for (const f of fs) {
    if (f === dt) { parts.push(varint(2 * 8 + 0), varint(FLOAT)); continue; }
    if (f.field === 9 && f.wire === 2) {             // raw_data: little-endian doubles → floats
      const n = (f.dataEnd - f.dataStart) / 8, dv = new DataView(b.buffer, b.byteOffset + f.dataStart, n * 8);
      const fl = new Float32Array(n);
      for (let i = 0; i < n; i++) fl[i] = dv.getFloat64(i * 8, true);
      parts.push(...lenField(9, new Uint8Array(fl.buffer)));
      continue;
    }
    if (f.field === 10 && f.wire === 2) {            // packed double_data → packed float_data
      const n = (f.dataEnd - f.dataStart) / 8, dv = new DataView(b.buffer, b.byteOffset + f.dataStart, n * 8);
      const fl = new Float32Array(n);
      for (let i = 0; i < n; i++) fl[i] = dv.getFloat64(i * 8, true);
      parts.push(...lenField(4, new Uint8Array(fl.buffer)));
      continue;
    }
    if (f.field === 10 && f.wire === 1) {            // unpacked double_data
      const fl = new Float32Array([new DataView(b.buffer, b.byteOffset + f.dataStart, 8).getFloat64(0, true)]);
      parts.push(varint(4 * 8 + 5), new Uint8Array(fl.buffer));
      continue;
    }
    parts.push(b.subarray(f.start, f.end));
  }
  return concat(parts);
}

/** Generic: rewrite one length-delimited child field of a message using fn(childBytes...) → new bytes | null. */
function rewriteChildren(b, from, to, childField, fn) {
  const fs = fields(b, from, to);
  let changed = false;
  const parts = fs.map((f) => {
    if (f.field === childField && f.wire === 2) {
      const nb = fn(b, f.dataStart, f.dataEnd);
      if (nb) { changed = true; return concat(lenField(childField, nb)); }
    }
    return b.subarray(f.start, f.end);
  });
  return changed ? concat(parts) : null;
}

const patchAttribute = (b, from, to) => rewriteChildren(b, from, to, 5, patchTensor);
const patchNode = (b, from, to) => rewriteChildren(b, from, to, 5, patchAttribute);
const patchGraph = (b, from, to) => rewriteChildren(b, from, to, 1, patchNode);

/** Returns {bytes, changed}: the model with every DOUBLE constant tensor turned into FLOAT. */
export function doublesToFloats(bytes) {
  const out = rewriteChildren(bytes, 0, bytes.length, 7, patchGraph);
  return out ? { bytes: out, changed: true } : { bytes, changed: false };
}
