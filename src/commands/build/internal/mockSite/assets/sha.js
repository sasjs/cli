// Compact SHA-1 and SHA-256 (FIPS 180-4) returning lowercase hex. Used by the
// crypto shim alongside md5.js, so a service that mints an id or a checksum
// sees the digests node gives for the same call.
//
// Kept synchronous, like node's createHash: WebCrypto's subtle.digest is
// promise-based, so it cannot serve `.update(x).digest('hex')` in one
// expression, and a service that does exactly that is the shape this serves.
const SHA_PAD = (input) => {
  const bytes = new TextEncoder().encode(String(input))
  const bitLen = bytes.length * 8
  const withPad = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64)
  withPad.set(bytes)
  withPad[bytes.length] = 0x80
  // both hashes read the length as a big-endian double word at the end
  const dv = new DataView(withPad.buffer)
  dv.setUint32(withPad.length - 8, Math.floor(bitLen / 4294967296), false)
  dv.setUint32(withPad.length - 4, bitLen >>> 0, false)
  return withPad
}

const SHA_HEX = (words) =>
  words.map((w) => (w >>> 0).toString(16).padStart(8, '0')).join('')

const rotl32 = (x, c) => (x << c) | (x >>> (32 - c))

const SHA1 = (input) => {
  const data = SHA_PAD(input)
  const dv = new DataView(data.buffer)
  const w = new Array(80)
  let h0 = 0x67452301
  let h1 = 0xefcdab89
  let h2 = 0x98badcfe
  let h3 = 0x10325476
  let h4 = 0xc3d2e1f0

  for (let off = 0; off < data.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false)
    for (let i = 16; i < 80; i++)
      w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1)

    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4
    for (let i = 0; i < 80; i++) {
      let f, k
      if (i < 20) {
        f = (b & c) | (~b & d)
        k = 0x5a827999
      } else if (i < 40) {
        f = b ^ c ^ d
        k = 0x6ed9eba1
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = 0x8f1bbcdc
      } else {
        f = b ^ c ^ d
        k = 0xca62c1d6
      }
      const t = (rotl32(a, 5) + f + e + k + w[i]) | 0
      e = d
      d = c
      c = rotl32(b, 30)
      b = a
      a = t
    }
    h0 = (h0 + a) | 0
    h1 = (h1 + b) | 0
    h2 = (h2 + c) | 0
    h3 = (h3 + d) | 0
    h4 = (h4 + e) | 0
  }

  return SHA_HEX([h0, h1, h2, h3, h4])
}

const SHA256 = (() => {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]

  return function sha256(input) {
    const data = SHA_PAD(input)
    const dv = new DataView(data.buffer)
    const w = new Array(64)
    const h = [
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
      0x1f83d9ab, 0x5be0cd19
    ]

    for (let off = 0; off < data.length; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false)
      for (let i = 16; i < 64; i++) {
        const s0 =
          rotl32(w[i - 15], 25) ^ rotl32(w[i - 15], 14) ^ (w[i - 15] >>> 3)
        const s1 =
          rotl32(w[i - 2], 15) ^ rotl32(w[i - 2], 13) ^ (w[i - 2] >>> 10)
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0
      }

      let [a, b, c, d, e, f, g, hh] = h
      for (let i = 0; i < 64; i++) {
        const S1 = rotl32(e, 26) ^ rotl32(e, 21) ^ rotl32(e, 7)
        const ch = (e & f) ^ (~e & g)
        const t1 = (hh + S1 + ch + K[i] + w[i]) | 0
        const S0 = rotl32(a, 30) ^ rotl32(a, 19) ^ rotl32(a, 10)
        const maj = (a & b) ^ (a & c) ^ (b & c)
        const t2 = (S0 + maj) | 0
        hh = g
        g = f
        f = e
        e = (d + t1) | 0
        d = c
        c = b
        b = a
        a = (t1 + t2) | 0
      }
      h[0] = (h[0] + a) | 0
      h[1] = (h[1] + b) | 0
      h[2] = (h[2] + c) | 0
      h[3] = (h[3] + d) | 0
      h[4] = (h[4] + e) | 0
      h[5] = (h[5] + f) | 0
      h[6] = (h[6] + g) | 0
      h[7] = (h[7] + hh) | 0
    }

    return SHA_HEX(h)
  }
})()
