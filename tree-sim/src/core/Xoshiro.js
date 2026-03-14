/**
 * src/core/Xoshiro.js
 *
 * xoshiro256** — the recommended general-purpose PRNG by Blackman & Vigna (2021).
 * Reference: David Blackman and Sebastiano Vigna, "Scrambled Linear Pseudorandom
 *            Number Generators", ACM Trans. Math. Softw. 47, 4 (2021).
 *            https://prng.di.unimi.it/
 *
 * Properties:
 *   - 256-bit state → period 2^256 − 1
 *   - Passes BigCrush, PractRand, and Hamming-weight dependencies tests
 *   - Deterministic: identical seed → identical sequence on all platforms
 *
 * All simulation code that requires randomness must use this class, seeded
 * from the tree's genomeId + simulation seed, never Math.random().
 */

export class Xoshiro256 {
  /**
   * @param {bigint|string|number} seed — arbitrary seed; string seeds are hashed
   */
  constructor(seed) {
    // Four 64-bit state words (stored as two 32-bit halves each for JS compat)
    this._s = new BigUint64Array(4);
    this._initState(seed);
  }

  // ---------------------------------------------------------------------------
  // SEEDING
  // ---------------------------------------------------------------------------

  _initState(seed) {
    // Convert seed to a 64-bit BigInt
    let s;
    if (typeof seed === 'bigint') {
      s = seed;
    } else if (typeof seed === 'string') {
      s = BigInt(this._hashString(seed));
    } else {
      s = BigInt(Math.floor(seed) >>> 0);
    }

    // Use SplitMix64 to expand the seed into four 64-bit words.
    // Reference: Guy Steele et al., "Fast Splittable Pseudorandom Number Generators"
    //            OOPSLA 2014
    let x = s;
    for (let i = 0; i < 4; i++) {
      x += 0x9e3779b97f4a7c15n;
      let z = x;
      z = (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n;
      z = (z ^ (z >> 27n)) * 0x94d049bb133111ebn;
      z = z ^ (z >> 31n);
      this._s[i] = BigInt.asUintN(64, z);
    }
  }

  _hashString(str) {
    // djb2 hash — fast, sufficient for seeding
    let h = 5381n;
    for (let i = 0; i < str.length; i++) {
      h = BigInt.asUintN(64, (h << 5n) + h + BigInt(str.charCodeAt(i)));
    }
    return h;
  }

  // ---------------------------------------------------------------------------
  // CORE GENERATOR
  // ---------------------------------------------------------------------------

  /**
   * Advance state and return a 64-bit unsigned integer as BigInt.
   * @returns {bigint}
   */
  nextBigInt() {
    const s0 = this._s[0];
    const s1 = this._s[1];
    const s2 = this._s[2];
    const s3 = this._s[3];

    // xoshiro256** output function: rotl(s1*5, 7) * 9
    const tmp = BigInt.asUintN(64, s1 * 5n);
    const result = BigInt.asUintN(64, this._rotl(tmp, 7n) * 9n);

    // State advance
    const t = BigInt.asUintN(64, s1 << 17n);
    this._s[2] = BigInt.asUintN(64, s2 ^ s0);
    this._s[3] = BigInt.asUintN(64, s3 ^ s1);
    this._s[1] = BigInt.asUintN(64, s1 ^ this._s[2]);
    this._s[0] = BigInt.asUintN(64, s0 ^ this._s[3]);
    this._s[2] = BigInt.asUintN(64, this._s[2] ^ t);
    this._s[3] = this._rotl(this._s[3], 45n);

    return result;
  }

  _rotl(x, k) {
    return BigInt.asUintN(64, (x << k) | (x >> (64n - k)));
  }

  // ---------------------------------------------------------------------------
  // CONVENIENCE METHODS
  // ---------------------------------------------------------------------------

  /**
   * Uniform float in [0, 1).
   * Uses upper 53 bits for full double mantissa resolution.
   * @returns {number}
   */
  nextFloat() {
    return Number(this.nextBigInt() >> 11n) / 9007199254740992; // 2^53
  }

  /**
   * Uniform integer in [min, max] inclusive.
   * @param {number} min
   * @param {number} max
   * @returns {number}
   */
  nextInt(min, max) {
    return Math.floor(this.nextFloat() * (max - min + 1)) + min;
  }

  /**
   * Normal (Gaussian) sample via Box-Muller transform.
   * @param {number} [mean=0]
   * @param {number} [stddev=1]
   * @returns {number}
   */
  nextGaussian(mean = 0, stddev = 1) {
    const u1 = this.nextFloat() + 1e-10;
    const u2 = this.nextFloat();
    const z0 = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return z0 * stddev + mean;
  }

  /**
   * Pick a random element from an array.
   * @template T
   * @param {T[]} arr
   * @returns {T}
   */
  pick(arr) {
    return arr[this.nextInt(0, arr.length - 1)];
  }

  /**
   * Clone the current PRNG state (for checkpointing).
   * @returns {Xoshiro256}
   */
  clone() {
    const c = new Xoshiro256(0n);
    c._s.set(this._s);
    return c;
  }

  /**
   * Serialize state to a plain object for snapshot/restore.
   * @returns {{s: string[]}}
   */
  serialize() {
    return { s: Array.from(this._s).map(v => v.toString()) };
  }

  /**
   * Restore state from a serialized snapshot.
   * @param {{s: string[]}} state
   */
  restore(state) {
    for (let i = 0; i < 4; i++) this._s[i] = BigInt(state.s[i]);
  }
}
