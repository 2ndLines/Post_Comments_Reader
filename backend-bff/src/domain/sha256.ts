const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const H_INIT = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
] as const;

const encoder = new TextEncoder();

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function padSha256Input(data: Uint8Array): Uint8Array {
  const bitLen = data.byteLength * 8;
  const paddedLen = Math.ceil((data.byteLength + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data, 0);
  padded[data.byteLength] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  return padded;
}

function expandMessageSchedule(view: DataView, blockOffsetBytes: number, w: Uint32Array): void {
  for (let t = 0; t < 16; t++) {
    w[t] = view.getUint32(blockOffsetBytes + t * 4, false);
  }
  for (let t = 16; t < 64; t++) {
    const w15 = w[t - 15] ?? 0;
    const w2 = w[t - 2] ?? 0;
    const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
    const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
    w[t] = ((w[t - 16] ?? 0) + s0 + (w[t - 7] ?? 0) + s1) >>> 0;
  }
}

function runCompressionRounds(state: Uint32Array, w: Uint32Array): void {
  let [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = state;

  for (let t = 0; t < 64; t++) {
    const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    const ch = (e & f) ^ (~e & g);
    const kt = K[t] as number | undefined;
    const wt = w[t] as number | undefined;
    const temp1 = (h + s1 + ch + (kt || 0) + (wt || 0)) >>> 0;
    const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (s0 + maj) >>> 0;
    h = g;
    g = f;
    f = e;
    e = (d + temp1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) >>> 0;
  }

  state[0] = ((state[0] || 0) + a) >>> 0;
  state[1] = ((state[1] || 0) + b) >>> 0;
  state[2] = ((state[2] || 0) + c) >>> 0;
  state[3] = ((state[3] || 0) + d) >>> 0;
  state[4] = ((state[4] || 0) + e) >>> 0;
  state[5] = ((state[5] || 0) + f) >>> 0;
  state[6] = ((state[6] || 0) + g) >>> 0;
  state[7] = ((state[7] || 0) + h) >>> 0;
}

function compressBlock(
  view: DataView,
  blockOffsetBytes: number,
  hash: Uint32Array,
  w: Uint32Array,
): void {
  expandMessageSchedule(view, blockOffsetBytes, w);
  runCompressionRounds(hash, w);
}

export function sha256BytesSync(input: Uint8Array): Uint8Array {
  const padded = padSha256Input(input);
  const view = new DataView(padded.buffer);
  const hash = new Uint32Array(H_INIT);
  const w = new Uint32Array(64);

  for (let offsetBytes = 0; offsetBytes < padded.byteLength; offsetBytes += 64) {
    compressBlock(view, offsetBytes, hash, w);
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) {
    outView.setUint32(i * 4, hash[i] ?? 0, false);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function sha256HexSync(input: string): string {
  return bytesToHex(sha256BytesSync(encoder.encode(input)));
}

export function computeUnitSha256(unitId: string, authorId: string, cleanText: string): string {
  return sha256HexSync(`${unitId}||${authorId}||${cleanText}`);
}

export function sha256Uint32Sync(input: string): number {
  const digest = sha256BytesSync(encoder.encode(input));
  const view = new DataView(digest.buffer);
  return view.getUint32(0, false) >>> 0;
}

export function computeUnitsMerkleRootHex(
  units: readonly { readonly unit_id: string; readonly text_sha256: string }[],
): string {
  if (units.length === 0) {
    return sha256HexSync("empty_units");
  }
  let level = units.map((u) => sha256HexSync(`${u.unit_id}:${u.text_sha256}`));
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i] ?? "";
      const right = level[i + 1] ?? left;
      next.push(sha256HexSync(`${left}|${right}`));
    }
    level = next;
  }
  return level[0] ?? sha256HexSync("empty_units");
}
