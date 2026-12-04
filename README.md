<p align="center">
  <img width="195" alt="Remuvo logo" src="src/assets/logo.png" />
</p>

<h1 align="center">Remuvo</h1>

<p align="center">
  A free, open-source AI background remover that runs directly in your browser.
  <br />
  Private by default. No account. No watermark.
</p>

---

## About

**Remuvo** removes backgrounds from images using AI, with a focus on keeping the experience simple, fast, and accessible.

The AI runs locally on your device in your browser. Your images are processed on your own device instead of being sent to an image-processing server.

- **Local AI processing** — your images stay on your device.
- **WebGPU acceleration** — uses your GPU when supported.
- **Device-aware models** — selects smaller models for phones and less powerful devices.
- **Full-resolution export** — save transparent PNGs at the original image dimensions.
- **Built-in editing tools** — refine the result with erase and restore brushes.

## Features

- Drag and drop images or choose them from your device.
- Remove image backgrounds with BiRefNet-based AI models.
- WebGPU-first inference in a dedicated Web Worker.
- Fallback models for browsers without suitable WebGPU support and for mobile devices.
- Erase and restore brushes, undo, and a faint-area strength control.
- Optional edge sharpening and a brightened-input retry.
- Export transparent PNG images without a watermark.
- No account required.

**Supported input formats:** PNG, JPEG, WebP, GIF (first frame), BMP, AVIF, SVG and ICO. HEIC and TIFF depend on browser decoding support.

## How it works

1. Choose or drop an image into Remuvo.
2. Remuvo loads the appropriate AI model in your browser.
3. The model generates a foreground mask and the app creates the transparent cutout.
4. Refine the result if needed, then export it as a PNG.

AI models are downloaded from Hugging Face when needed and cached by the browser. Model weights are not stored in this repository.

## AI models

Remuvo uses different model options depending on browser and device capabilities:

| Model | Purpose |
| --- | --- |
| [BiRefNet Lite WebGPU](https://huggingface.co/wonfy/BiRefNet_lite-ONNX-webgpu) | Preferred model for supported WebGPU devices |
| [BiRefNet Lite 512](https://huggingface.co/studioludens/birefnet-lite-512) | Fallback for computers without suitable WebGPU support |
| [ORMBG ONNX](https://huggingface.co/onnx-community/ormbg-ONNX) | Smaller fallback, also used on phones |

Model files are fetched on first use, so the first removal may take longer depending on your internet connection. After caching, later uses can be faster.

## Run locally

You’ll need [Node.js](https://nodejs.org/) and npm.

~~~bash
git clone https://github.com/Zyro-byte/Remove.git
cd Remove
npm install
npm run dev
~~~

Open the local URL printed by Vite in your browser.

## Production build

~~~bash
npm run build
npm run preview
~~~

The production-ready files are generated in the `dist` directory.

## Deployment

Remuvo is designed to work as a static web app and can be deployed to Vercel or another static hosting provider.

The repository includes a `vercel.json` configuration. There is no image-processing API in the current implementation: inference happens in the visitor’s browser.

## Performance and limitations

- The model predicts a 1024 × 1024 mask. Remuvo scales that mask to the original image dimensions for export.
- Exported PNGs retain the source image dimensions, including Full HD and larger images.
- Upscaling a mask does not create detail that was not present in the model output.
- Images above 40 megapixels are currently rejected to reduce the risk of browser memory issues.
- WebGPU support and performance vary by browser, operating system, and GPU.
- The first run may require downloading a large model.

## Tech stack

- **React 19** — user interface
- **TypeScript** — application logic
- **Vite** — development and production builds
- **Transformers.js** — in-browser model inference
- **ONNX Runtime / WebGPU** — accelerated AI execution

## License

The application code is licensed under the [MIT License](LICENSE).

The AI models have their own licences and notices. Check the linked model repositories before redistributing model files or using them commercially. Model training-data terms may be separate from the model licence.

---

<p align="center">
  Made as an open-source project.
</p>
