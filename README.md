# Remove

A free, open-source background remover inspired by the simplicity of remove.bg. AI inference runs locally in the visitor's browser: photos are not uploaded to an image-processing server.

## What is implemented

- React, Vite and TypeScript interface.
- BiRefNet Lite inference in a dedicated Web Worker.
- WebGPU-first inference using an ONNX graph adapted for browser WebGPU.
- Smaller models for phones and browsers without working WebGPU.
- Original-resolution transparent PNG export.
- Drag-and-drop and file picker.
- Erase and restore brushes, undo, and a faint-area strength slider.
- Solid cutout by default (no see-through areas), an edge sharpening switch, plus a retry with a brightened AI input.
- PNG, JPEG, WebP, GIF (first frame), BMP, AVIF, SVG and ICO input; HEIC and TIFF where the browser can decode them (such as Safari).
- Local preview and download; no account or watermark.
- Vercel static deployment configuration.

## AI model

The preferred WebGPU model is [wonfy/BiRefNet_lite-ONNX-webgpu](https://huggingface.co/wonfy/BiRefNet_lite-ONNX-webgpu). It uses the BiRefNet Lite weights in a graph adapted for browser WebGPU. Its FP16 model file is approximately 123 MB. The code loads it with Transformers.js using the model card's documented model_file_name configuration.

Phones and low-memory devices use the smallest model below. Computers without a suitable GPU use [studioludens/birefnet-lite-512](https://huggingface.co/studioludens/birefnet-lite-512), a third-party MIT export of BiRefNet Lite at 512px (about 94 MB), pinned to a fixed revision. If it fails or crashes, and on phones, the app uses [onnx-community/ormbg-ONNX](https://huggingface.co/onnx-community/ormbg-ONNX) (Apache-2.0, about 44 MB), which is aimed at photos of people.

Each model is downloaded from Hugging Face on first use and kept in the browser's cache. Model weights are not committed to this repository.

## Run locally

~~~bash
npm install
npm run dev
~~~

## Production build

~~~bash
npm run build
npm run preview
~~~

## Deploy to Vercel

Import this repository into Vercel. The included vercel.json builds the Vite app and serves the dist directory as a static site. There is intentionally no image-processing API or server-side model: inference runs on the visitor's device, which avoids per-image server costs and keeps uploaded photos private.

The same static build can be hosted on other static hosting providers.

## Performance and limits

The model predicts a 1024 × 1024 mask. The app scales that mask to the source image's original dimensions before compositing it into a PNG, so the exported file keeps the source dimensions (including Full HD). Upscaling the mask does not invent detail that was not present in the model output. Browser memory varies by device; the current UI rejects images above 40 megapixels to reduce the risk of tab crashes. WebGPU availability and performance vary by browser, operating system and GPU.

## Licensing

The application code is MIT licensed. The BiRefNet Lite model cards identify the model as MIT licensed; the WebGPU graph adaptation also states that it retains the original weights and MIT licensing. Review the model repositories and their notices before redistributing model files or using the project commercially. The model's training-data terms are separate from the model-code licence.