const SHA256_INIT = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
] as const;

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

export const DEFAULT_ADMIN_JWT_TEST_SECRET = "pcr_admin_hs256_inprocess_test_signing_key_v1";

function rotr32(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function padSha256Message(message: Uint8Array): Uint8Array {
  const msgLen = message.length;
  const totalLen = Math.ceil((msgLen + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(message, 0);
  padded[msgLen] = 0x80;

  const bitLen = msgLen * 8;
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, highBits, false);
  view.setUint32(totalLen - 4, lowBits, false);
  return padded;
}

function expandSha256Schedule(view: DataView, offset: number, words: Uint32Array): void {
  for (let i = 0; i < 16; i += 1) {
    words[i] = view.getUint32(offset + i * 4, false);
  }
  for (let i = 16; i < 64; i += 1) {
    const w15 = words[i - 15] ?? 0;
    const w2 = words[i - 2] ?? 0;
    const s0 = rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >>> 3);
    const s1 = rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >>> 10);
    words[i] = ((words[i - 16] ?? 0) + s0 + (words[i - 7] ?? 0) + s1) >>> 0;
  }
}

function compressSha256Block(hash: Uint32Array, words: Uint32Array): void {
  let a = hash[0] ?? 0;
  let b = hash[1] ?? 0;
  let c = hash[2] ?? 0;
  let d = hash[3] ?? 0;
  let e = hash[4] ?? 0;
  let f = hash[5] ?? 0;
  let g = hash[6] ?? 0;
  let h = hash[7] ?? 0;

  for (let i = 0; i < 64; i += 1) {
    const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + S1 + ch + (SHA256_K[i] ?? 0) + (words[i] ?? 0)) >>> 0;
    const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (S0 + maj) >>> 0;

    h = g;
    g = f;
    f = e;
    e = (d + temp1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) >>> 0;
  }

  const deltas = [a, b, c, d, e, f, g, h] as const;
  for (let i = 0; i < 8; i += 1) {
    hash[i] = ((hash[i] ?? 0) + (deltas[i] ?? 0)) >>> 0;
  }
}

function sha256Bytes(message: Uint8Array): Uint8Array {
  const padded = padSha256Message(message);
  const view = new DataView(padded.buffer);
  const hash = Uint32Array.from(SHA256_INIT);
  const words = new Uint32Array(64);

  for (let offset = 0; offset < padded.length; offset += 64) {
    expandSha256Schedule(view, offset, words);
    compressSha256Block(hash, words);
  }

  const digest = new Uint8Array(32);
  const digestView = new DataView(digest.buffer);
  for (let i = 0; i < 8; i += 1) {
    digestView.setUint32(i * 4, hash[i] ?? 0, false);
  }
  return digest;
}

export function hmacSha256Bytes(key: Uint8Array, message: Uint8Array): Uint8Array {
  const blockSize = 64;
  const normalizedKey = key.length > blockSize ? sha256Bytes(key) : key;
  const paddedKey = new Uint8Array(blockSize);
  paddedKey.set(normalizedKey, 0);

  const innerInput = new Uint8Array(blockSize + message.length);
  const outerPad = new Uint8Array(blockSize + 32);
  for (let i = 0; i < blockSize; i += 1) {
    const k = paddedKey[i] ?? 0;
    innerInput[i] = k ^ 0x36;
    outerPad[i] = k ^ 0x5c;
  }
  innerInput.set(message, blockSize);
  const innerHash = sha256Bytes(innerInput);
  outerPad.set(innerHash, blockSize);
  return sha256Bytes(outerPad);
}

export function encodeBytesBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byteVal of bytes) {
    binary += String.fromCharCode(byteVal);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function signHs256Jwt(
  payload: Readonly<Record<string, unknown>>,
  secret: string = DEFAULT_ADMIN_JWT_TEST_SECRET,
): string {
  const encoder = new TextEncoder();
  const headerB64 = encodeBytesBase64Url(
    encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })),
  );
  const payloadB64 = encodeBytesBase64Url(encoder.encode(JSON.stringify(payload)));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sigBytes = hmacSha256Bytes(encoder.encode(secret), encoder.encode(signingInput));
  return `${signingInput}.${encodeBytesBase64Url(sigBytes)}`;
}
