/** How far a mask is from a reference mask of the same size (both 0 to 255). */
export function compareMasks(mask: Uint8ClampedArray, reference: Uint8ClampedArray, width: number, height: number) {
  let difference = 0, largest = 0, both = 0, either = 0;
  for (let i = 0; i < mask.length; i++) {
    const d = Math.abs(mask[i] - reference[i]);
    difference += d;
    if (d > largest) largest = d;
    const a = mask[i] >= 128, b = reference[i] >= 128;
    if (a && b) both++;
    if (a || b) either++;
  }
  const edges = (m: Uint8ClampedArray) => {
    const edge = new Uint8Array(m.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x, v = m[i] >= 128;
        if ((x > 0 && (m[i - 1] >= 128) !== v) || (x < width - 1 && (m[i + 1] >= 128) !== v) || (y > 0 && (m[i - width] >= 128) !== v) || (y < height - 1 && (m[i + width] >= 128) !== v)) edge[i] = 1;
      }
    }
    return edge;
  };
  // Share of one outline that lies within 2 pixels of the other.
  const near = (from: Uint8Array, to: Uint8Array) => {
    let total = 0, hit = 0;
    for (let i = 0; i < from.length; i++) {
      if (!from[i]) continue;
      total++;
      const x = i % width, y = (i - x) / width;
      search: for (let v = Math.max(0, y - 2); v <= Math.min(height - 1, y + 2); v++) {
        for (let u = Math.max(0, x - 2); u <= Math.min(width - 1, x + 2); u++) if (to[v * width + u]) { hit++; break search; }
      }
    }
    return total ? hit / total : 1;
  };
  const a = edges(mask), b = edges(reference);
  const precision = near(a, b), recall = near(b, a);
  return {
    meanDifference: difference / mask.length,
    largestDifference: largest,
    iou: either ? both / either : 1,
    boundaryF: precision + recall ? (2 * precision * recall) / (precision + recall) : 0
  };
}
