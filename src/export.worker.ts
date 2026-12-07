// Builds the saved file off the main thread, so the page stays responsive.
import { exportImage, releaseSnapCache, type ExportKind, type MaskOptions, type Stroke } from "./cutout";

type Input = { original: ImageBitmap; mask: ImageBitmap; options: MaskOptions; strokes: Stroke[]; kind: ExportKind; background: string | null };

self.onmessage = async (event: MessageEvent<Input>) => {
  const { original, mask, options, strokes, kind, background } = event.data;
  try {
    self.postMessage({ blob: await exportImage(original, mask, options, strokes, kind, background) });
  } catch (cause) {
    self.postMessage({ error: cause instanceof Error ? cause.message : "Export failed." });
  } finally {
    releaseSnapCache();
  }
};
