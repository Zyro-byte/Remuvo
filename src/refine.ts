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

/**
 * Tidies a finished cutout in place (RGBA, alpha in the 4th channel):
 * - loose specks far smaller than the main subject are removed,
 * - small holes completely surrounded by the subject are filled,
 * - the largest piece is never removed, so a cutout cannot come out empty.
 * Works on a reduced copy, so large photos stay cheap.
 */
export function tidyAlpha(data: Uint8ClampedArray, width: number, height: number) {
  const k = Math.max(1, Math.ceil(Math.max(width, height) / 800));
  const sw = Math.ceil(width / k), sh = Math.ceil(height / k);
  const small = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    const sy = Math.min(height - 1, y * k + (k >> 1));
    for (let x = 0; x < sw; x++) {
      small[y * sw + x] = data[(sy * width + Math.min(width - 1, x * k + (k >> 1))) * 4 + 3] >= 128 ? 1 : 0;
    }
  }

  // Connected pieces of one kind (subject = 1, background = 0), with their sizes.
  const queue = new Int32Array(sw * sh);
  function pieces(kind: number) {
    const label = new Int32Array(sw * sh);
    const sizes: number[] = [0];
    const touchesBorder: boolean[] = [false];
    for (let start = 0; start < label.length; start++) {
      if (label[start] || small[start] !== kind) continue;
      const id = sizes.length;
      let head = 0, tail = 0, border = false;
      label[start] = id;
      queue[tail++] = start;
      while (head < tail) {
        const i = queue[head++];
        const x = i % sw, y = (i - x) / sw;
        if (x === 0 || y === 0 || x === sw - 1 || y === sh - 1) border = true;
        const next = [x > 0 ? i - 1 : -1, x < sw - 1 ? i + 1 : -1, y > 0 ? i - sw : -1, y < sh - 1 ? i + sw : -1];
        for (const n of next) {
          if (n >= 0 && !label[n] && small[n] === kind) { label[n] = id; queue[tail++] = n; }
        }
      }
      sizes.push(tail);
      touchesBorder.push(border);
    }
    return { label, sizes, touchesBorder };
  }

  const subject = pieces(1);
  const largest = Math.max(0, ...subject.sizes);
  if (largest === 0) return;
  const background = pieces(0);

  // 1 = fill, 2 = clear.
  const decision = new Uint8Array(sw * sh);
  let any = false;
  for (let i = 0; i < decision.length; i++) {
    if (small[i]) {
      if (subject.sizes[subject.label[i]] < largest * 0.01) { decision[i] = 2; any = true; }
    } else {
      const id = background.label[i];
      if (!background.touchesBorder[id] && background.sizes[id] < largest * 0.005) { decision[i] = 1; any = true; }
    }
  }
  if (!any) return;
  // Grow removals by one cell so no faint rim of a speck is left behind.
  const grown = decision.slice();
  for (let i = 0; i < decision.length; i++) {
    if (decision[i] !== 2) continue;
    const x = i % sw, y = (i - x) / sw;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const u = x + dx, v = y + dy;
        if (u >= 0 && v >= 0 && u < sw && v < sh && small[v * sw + u] === 1 && grown[v * sw + u] === 0) grown[v * sw + u] = 2;
      }
    }
  }
  for (let y = 0; y < height; y++) {
    const row = Math.min(sh - 1, Math.floor(y / k)) * sw;
    for (let x = 0; x < width; x++) {
      const d = grown[row + Math.min(sw - 1, Math.floor(x / k))];
      if (d === 1) data[(y * width + x) * 4 + 3] = 255;
      else if (d === 2) data[(y * width + x) * 4 + 3] = 0;
    }
  }
}

/**
 * Removes the old background's colour from soft edge pixels. Colours from solid
 * pixels are carried outward over up to three rings and mixed in by how
 * transparent each edge pixel is. Solid pixels are never changed.
 */
export function cleanEdgeColour(data: Uint8ClampedArray, width: number, height: number) {
  const ring = new Uint8Array(width * height); // 0: soft, 1: solid, 2+: filled in a pass, 255: clear
  let count = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = data[i * 4 + 3];
    if (a >= 245) ring[i] = 1;
    else if (a > 0) count++;
    else ring[i] = 255;
  }
  if (!count) return;
  // Typed arrays of the exact size: far smaller than growing JavaScript arrays.
  const soft = new Int32Array(count);
  for (let i = 0, n = 0; i < ring.length; i++) if (ring[i] === 0) soft[n++] = i;
  const original = new Uint8ClampedArray(soft.length * 3);
  soft.forEach((i, n) => original.set(data.subarray(i * 4, i * 4 + 3), n * 3));

  const found = new Int32Array(count);
  for (let pass = 1; pass <= 3; pass++) {
    let foundCount = 0;
    for (const i of soft) {
      if (ring[i] !== 0) continue;
      const x = i % width, y = (i - x) / width;
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const u = x + dx, v = y + dy;
          if (u < 0 || v < 0 || u >= width || v >= height) continue;
          const j = v * width + u;
          // Only pixels known before this pass, so the colour spreads one ring at a time.
          if (ring[j] === 0 || ring[j] === 255 || ring[j] > pass) continue;
          r += data[j * 4]; g += data[j * 4 + 1]; b += data[j * 4 + 2]; n++;
        }
      }
      if (n) { data[i * 4] = r / n; data[i * 4 + 1] = g / n; data[i * 4 + 2] = b / n; found[foundCount++] = i; }
    }
    for (let k = 0; k < foundCount; k++) ring[found[k]] = pass + 1;
  }
  for (let n = 0; n < count; n++) {
    const i = soft[n];
    if (ring[i] === 0) continue; // out of reach: keep the photo's own colour
    const a = data[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) data[i * 4 + c] = original[n * 3 + c] * a + data[i * 4 + c] * (1 - a);
  }
}
