type Rgb = [number, number, number];

const MAGMA_STOPS: Array<[number, Rgb]> = [
  [0.0, [0, 0, 4]],
  [0.13, [28, 16, 68]],
  [0.25, [59, 15, 112]],
  [0.38, [100, 26, 128]],
  [0.5, [140, 41, 129]],
  [0.63, [183, 54, 121]],
  [0.75, [222, 73, 104]],
  [0.88, [254, 137, 97]],
  [1.0, [252, 253, 191]],
];

function interpolateStop(x: number): Rgb {
  for (let i = 1; i < MAGMA_STOPS.length; i++) {
    if (x <= MAGMA_STOPS[i][0]) {
      const [x0, c0] = MAGMA_STOPS[i - 1];
      const [x1, c1] = MAGMA_STOPS[i];
      const t = (x - x0) / (x1 - x0);
      return [
        Math.round(c0[0] + t * (c1[0] - c0[0])),
        Math.round(c0[1] + t * (c1[1] - c0[1])),
        Math.round(c0[2] + t * (c1[2] - c0[2])),
      ];
    }
  }
  return MAGMA_STOPS[MAGMA_STOPS.length - 1][1];
}

export const MAGMA: Rgb[] = Array.from({ length: 256 }, (_, i) => interpolateStop(i / 255));
