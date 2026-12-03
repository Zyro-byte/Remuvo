# Remove

A free, open-source, browser-first background remover. Images are processed locally in a Web Worker; there is no image-upload API, account, watermark, or export-resolution paywall.

## Current status

Early MVP scaffold. The first implementation uses **BiRefNet Lite ONNX** through Transformers.js. It tries WebGPU first and falls back to WASM. The original image dimensions are preserved when exporting the transparent PNG. This is not yet a claim of remove.bg-equivalent edge quality: mask refinement, large-image testing, mobile testing, and performance benchmarking remain to be done.

## Stack

- Vite + React + TypeScript
- [Transformers.js](https://huggingface.co/docs/transformers.js)
- [BiRefNet Lite ONNX](https://huggingface.co/onnx-community/BiRefNet_lite-ONNX) (MIT model card)
- Web Worker for inference so the interface remains responsive
- WebGPU where supported, WASM fallback

The model weights are downloaded from Hugging Face on first use and cached by the browser/runtime where supported. The model is roughly 224 MB, so first load can take a while and uses the user's data. Model hosting can be self-hosted by changing the model configuration; do not commit model weights to this repository.

## Run locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
npm run preview
```

## Deploy

Import this repository into Vercel. The app is a static Vite site; no server functions or secrets are required. The same build can be hosted on any static host.

## Privacy

The selected image is read by the browser and passed to a local inference worker. The app does not upload image pixels to a backend. The model files are fetched from the configured model host.

## License

The application code is intended to be released under the MIT License. BiRefNet Lite weights have their own model licence and attribution; see the linked model card before redistributing weights or a modified model package.
