// Edge tools that work on the AI mask only. The photo's colours are never changed.

// Alpha at which a pixel counts as part of the subject. Below one half so that
// dark clothing the model is unsure about is kept.
const SOLID_THRESHOLD = 0.35;

/**
 * Makes every pixel fully solid or fully clear, apart from a very narrow ramp
 * that stops the outline looking jagged. Input and output: 0 to 255.
 */
export function solidAlpha(value: number) {
  const t = Math.min(1, Math.max(0, (value / 255 - (SOLID_THRESHOLD - 0.04)) / 0.08));
  return t * t * (3 - 2 * t) * 255;
}

/** Mean over a (2r+1) square window, using a summed-area table. */
function boxMean(input: Float32Array, width: number, height: number, r: number) {
  const stride = width + 1;
  const sums = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += input[y * width + x];
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row;
    }
  }
  const output = new Float32Array(input.length);
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - r), bottom = Math.min(height, y + r + 1);
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - r), right = Math.min(width, x + r + 1);
      const total = sums[bottom * stride + right] - sums[top * stride + right] - sums[bottom * stride + left] + sums[top * stride + left];
      output[y * width + x] = total / ((bottom - top) * (right - left));
    }
  }
  return output;
}

/**
 * Guided filter: moves soft mask edges onto the edges visible in the photo.
 * Only uncertain pixels change; clearly solid or clear ones are left alone.
 */
export function snapToEdges(photo: Uint8ClampedArray, mask: Uint8ClampedArray, width: number, height: number) {
  const size = width * height;
  const guide = new Float32Array(size), alpha = new Float32Array(size);
  const product = new Float32Array(size), square = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    guide[i] = (0.299 * photo[i * 4] + 0.587 * photo[i * 4 + 1] + 0.114 * photo[i * 4 + 2]) / 255;
    alpha[i] = mask[i * 4] / 255;
    product[i] = guide[i] * alpha[i];
    square[i] = guide[i] * guide[i];
  }
  const r = Math.max(2, Math.round(Math.max(width, height) / 160));
  const meanGuide = boxMean(guide, width, height, r), meanAlpha = boxMean(alpha, width, height, r);
  const meanProduct = boxMean(product, width, height, r), meanSquare = boxMean(square, width, height, r);
  // Reuse the two buffers for the linear coefficients to limit memory.
  for (let i = 0; i < size; i++) {
    const a = (meanProduct[i] - meanGuide[i] * meanAlpha[i]) / (meanSquare[i] - meanGuide[i] * meanGuide[i] + 0.0004);
    product[i] = a;
    square[i] = meanAlpha[i] - a * meanGuide[i];
  }
  const meanA = boxMean(product, width, height, r), meanB = boxMean(square, width, height, r);
  for (let i = 0; i < size; i++) {
    if (alpha[i] <= 0.03 || alpha[i] >= 0.97) continue;
    const value = Math.min(1, Math.max(0, meanA[i] * guide[i] + meanB[i])) * 255;
    mask[i * 4] = mask[i * 4 + 1] = mask[i * 4 + 2] = value;
  }
}
