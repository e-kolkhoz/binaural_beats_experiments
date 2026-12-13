export function isPowerOfTwo(value: number): boolean {
  return Number.isInteger(value) && value > 0 && (value & (value - 1)) === 0;
}

/** In-place iterative radix-2 complex FFT, forward sign exp(-2πi kn/N). */
export class Radix2FFT {
  readonly size: number;
  readonly re: Float64Array;
  readonly im: Float64Array;
  private readonly bitReverse: Uint32Array;
  private readonly twiddleRe: Float64Array;
  private readonly twiddleIm: Float64Array;
  private readonly stageOffsets: Uint32Array;

  constructor(size: number) {
    if (!isPowerOfTwo(size) || size < 2) throw new Error('Размер FFT должен быть степенью двух, минимум 2');
    this.size = size;
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.bitReverse = new Uint32Array(size);

    const levels = Math.log2(size);
    for (let i = 1; i < size; i++) {
      this.bitReverse[i] = (this.bitReverse[i >> 1] >> 1) | ((i & 1) << (levels - 1));
    }

    this.twiddleRe = new Float64Array(size - 1);
    this.twiddleIm = new Float64Array(size - 1);
    this.stageOffsets = new Uint32Array(levels + 1);
    let offset = 0;
    let stage = 0;
    for (let length = 2; length <= size; length *= 2) {
      const half = length / 2;
      this.stageOffsets[stage++] = offset;
      for (let j = 0; j < half; j++) {
        const angle = -2 * Math.PI * j / length;
        this.twiddleRe[offset + j] = Math.cos(angle);
        this.twiddleIm[offset + j] = Math.sin(angle);
      }
      offset += half;
    }
  }

  transform(realInput: Float64Array, imagInput: Float64Array): void {
    if (realInput.length !== this.size || imagInput.length !== this.size) {
      throw new Error(`Ожидались массивы длины ${this.size}`);
    }
    for (let i = 0; i < this.size; i++) {
      const j = this.bitReverse[i];
      this.re[j] = realInput[i];
      this.im[j] = imagInput[i];
    }
    this.runButterflies();
  }

  /** Inverse transform using IFFT(Z)=conj(FFT(conj(Z)))/N. */
  inverse(realInput: Float64Array, imagInput: Float64Array): void {
    if (realInput.length !== this.size || imagInput.length !== this.size) {
      throw new Error(`Ожидались массивы длины ${this.size}`);
    }
    for (let i = 0; i < this.size; i++) {
      const j = this.bitReverse[i];
      this.re[j] = realInput[i];
      this.im[j] = -imagInput[i];
    }
    this.runButterflies();
    for (let i = 0; i < this.size; i++) {
      this.re[i] /= this.size;
      this.im[i] = -this.im[i] / this.size;
    }
  }

  private runButterflies(): void {
    const re = this.re;
    const im = this.im;
    let stage = 0;
    for (let length = 2; length <= this.size; length *= 2) {
      const half = length / 2;
      const twiddleOffset = this.stageOffsets[stage++];
      for (let block = 0; block < this.size; block += length) {
        for (let j = 0; j < half; j++) {
          const even = block + j;
          const odd = even + half;
          const wr = this.twiddleRe[twiddleOffset + j];
          const wi = this.twiddleIm[twiddleOffset + j];
          const oddRe = re[odd];
          const oddIm = im[odd];
          const tRe = oddRe * wr - oddIm * wi;
          const tIm = oddRe * wi + oddIm * wr;
          const evenRe = re[even];
          const evenIm = im[even];
          re[even] = evenRe + tRe;
          im[even] = evenIm + tIm;
          re[odd] = evenRe - tRe;
          im[odd] = evenIm - tIm;
        }
      }
    }
  }
}
