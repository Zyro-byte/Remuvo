<div align="center">
  <br>

  <a href="https://github.com/Zyro-byte/Remuvo">
    <img src="./src/assets/remuvo-app-icon.png" alt="Remuvo app icon" width="180" height="180">
  </a>

  <br>

  <h1>Remuvo</h1>

  <p>
    <strong>Free, private, on-device AI background remover.</strong>
  </p>

  <p>
    Remove image backgrounds directly in your browser, refine the result,
    and export a transparent PNG at the image's available resolution.
  </p>

  <br>

  <p>
    <a href="https://github.com/Zyro-byte/Remuvo/stargazers">
      <img src="https://img.shields.io/github/stars/Zyro-byte/Remuvo?style=flat-square" alt="GitHub Stars">
    </a>
    <a href="https://github.com/Zyro-byte/Remuvo/issues">
      <img src="https://img.shields.io/github/issues/Zyro-byte/Remuvo?style=flat-square" alt="GitHub Issues">
    </a>
    <a href="LICENSE">
      <img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License">
    </a>
  </p>

  <p>
    <a href="#features">Features</a> •
    <a href="#how-it-works">How it works</a> •
    <a href="#compatibility">Compatibility</a> •
    <a href="#installation">Installation</a> •
    <a href="#ai-models">AI models</a> •
    <a href="#usage">Usage</a> •
    <a href="#limitations">Limitations</a> •
    <a href="#credits">Credits</a>
  </p>

</div>

> [!IMPORTANT]
> **Remuvo processes your images locally in your browser.** The AI model files are downloaded from Hugging Face when needed, but the images you select are not uploaded to an image-processing server.

## What is Remuvo?

**Remuvo** is a free and open-source AI background remover built for the browser.

It uses AI models powered by Transformers.js and ONNX Runtime to identify the foreground of an image and create a transparent cutout. You can then refine the mask with editing tools and export the result as a PNG.

Remuvo is designed to keep the process simple: no account, no watermark, and no need to send your photos to a background-removal service.

## Features

### AI Background Removal

- Remove image backgrounds using BiRefNet-based models.
- Run inference locally in your browser.
- Use WebGPU acceleration when a compatible GPU is available.
- Fall back to CPU/WASM processing when needed.
- Automatically select smaller models for phones and lower-memory devices.
- Download model files on demand and reuse the browser cache.

### Built-in Image Editor

After processing an image, refine the result before exporting:

- Erase unwanted areas with a brush.
- Tap to remove a leftover patch, or to fill a hole inside the subject.
- Zoom in while painting, with an outline showing the brush size.
- Paste an image from the clipboard.
- Restore parts of the original image.
- Undo, redo, and revert brush edits.
- The AI's soft edges are kept by default. Optional edge tools: Hard, Sharpen, and Clean up (removes loose specks and fills small holes).
- Preview the cutout on transparent, light, or dark backgrounds.

### Export

- Export transparent PNG images.
- Preserve the dimensions of the image loaded by Remuvo.
- No watermark.
- No account or subscription required.

### Image Support

Remuvo accepts common image formats, including:

- PNG
- JPEG / JPG
- WebP
- GIF (first frame)
- BMP
- AVIF
- SVG
- ICO
- HEIC / HEIF and TIFF where supported by the browser

Some formats are converted to PNG by the browser before processing. Format support therefore depends partly on the browser's image decoder.

## How it works

1. **Choose an image** — browse files on your device or drag an image into Remuvo.
2. **Load the AI model** — Remuvo selects a model tier based on the device and available processing support.
3. **Generate the mask** — the model identifies the foreground and creates a mask.
4. **Refine the cutout** — erase or restore details and adjust the result.
5. **Export** — save the finished image as a transparent PNG.

The AI runs in a dedicated Web Worker so model processing does not have to run directly on the page's main thread.

Model files are fetched from Hugging Face when first needed. The browser can cache them for later use.

## Compatibility

Remuvo is designed for modern browsers with support for the web APIs used by the app.

| Environment | Processing | Notes |
|:---|:---|:---|
| **WebGPU-compatible device** | WebGPU where supported | Can use the larger GPU model when the required GPU features are available |
| **Browser without suitable WebGPU** | CPU / WASM fallback | Uses smaller model tiers |
| **Phones and lower-memory devices** | Smaller model tier | Model selection is adjusted to reduce memory use |
| **Unsupported image format** | Browser-dependent | The browser must be able to decode the selected image |

> [!NOTE]
> **WebGPU is not required for every device.** Remuvo includes smaller fallback models that can run through the CPU/WASM path. Processing speed and the model that can be used depend on your browser, operating system, available memory, and hardware.

## Installation

You can use Remuvo from a hosted version of the project when one is available, or run the source code locally.

### Run locally

#### Requirements

- [Node.js](https://nodejs.org/)
- npm
- A modern web browser

#### Steps

1. Clone the repository:

   ```bash
   git clone https://github.com/Zyro-byte/Remuvo.git
   ```

2. Open the project folder:

   ```bash
   cd Remuvo
   ```

3. Install dependencies:

   ```bash
   npm install
   ```

4. Start the development server:

   ```bash
   npm run dev
   ```

5. Open the local URL printed by Vite in your browser.

### Production build

To create a production build:

```bash
npm run build
```

To preview the generated build locally:

```bash
npm run preview
```

Run the tests with `npm test`. The old-versus-new browser comparison needs Playwright with Chromium: `node tests/browser/quality.mjs`.

The build output is written to the `dist` directory.

## AI models

Remuvo uses multiple model tiers so it can adapt to different devices and processing capabilities.

| Model | Role |
|:---|:---|
| [BiRefNet Lite WebGPU](https://huggingface.co/wonfy/BiRefNet_lite-ONNX-webgpu) | Preferred larger model for supported WebGPU devices |
| [BiRefNet Lite 512](https://huggingface.co/studioludens/birefnet-lite-512) | Smaller BiRefNet fallback |
| [ORMBG ONNX](https://huggingface.co/onnx-community/ormbg-ONNX) | Low level (smallest model) |
| [BiRefNet full](https://huggingface.co/wonfy/BiRefNet-ONNX-webgpu) (MIT) | Extra high level on computers with WebGPU, about 520 MB |

### Model selection

Remuvo starts with a model tier based on device information and available GPU support.

If a model cannot be loaded or processing fails, Remuvo can move to a smaller tier. This helps devices with limited memory complete processing instead of always attempting to run the largest model.

The model files are not included in the Git repository. They are downloaded when required and stored using the browser's caching support.

> [!NOTE]
> The first use may take longer because the selected model has to be downloaded. Later runs may be faster when the browser still has the model cached.

## Usage

### Removing a background

1. Open Remuvo.
2. Select **Choose an image**, or drag and drop an image into the upload area.
3. Select **Remove background**.
4. Wait for the model to finish processing.
5. Review the transparent result.

### Refining the result

Once the cutout is ready, use the editor to improve the mask:

1. Select the erase or restore brush.
2. Adjust the brush size.
3. Paint over the areas you want to remove or bring back.
4. Switch the preview background to check the result against light or dark surfaces.

### Exporting

Select **Download PNG** to save the transparent result.

The exported PNG is rendered at the dimensions of the image loaded into Remuvo. The AI mask itself is generated at model resolution and scaled for the final composition, so exporting a large image does not add detail that was not present in the model's prediction.

## Privacy

Remuvo is built around local image processing.

- Selected images are processed in the browser.
- Images are not sent to a Remuvo image-processing server.
- AI model files are downloaded from Hugging Face when required.
- The browser may cache model files for later use.
- No account is required to use the application.

Your browser, extensions, network provider, and the services used to download model files remain subject to their own privacy policies.

## Limitations

- **Input size limit:** images above a device-dependent size limit (16 to 40 megapixels) are rejected to reduce browser memory problems.
- **Model resolution:** the AI predicts a mask at its model's output resolution. Scaling the mask to a larger image cannot recreate missing detail.
- **Hardware differences:** WebGPU availability and performance vary between browsers and devices.
- **Memory use:** large images and AI models can require substantial memory, especially on phones.
- **Format support:** HEIC, TIFF, and some other formats depend on browser decoding support.
- **First-run download:** the first processing run may take longer while model files are downloaded.
- **AI accuracy:** complex edges, transparent objects, similar foreground/background colours, and fine details may need manual refinement.

## Troubleshooting

### Processing is taking a long time

The first run may be downloading the AI model. Check your internet connection and allow the download to finish.

### The browser tab closes or runs out of memory

Try closing other tabs and applications, then process the image again. You can also try a smaller image. Remuvo can step down to a smaller model tier after a failed run.

### WebGPU is unavailable

Remuvo can use its CPU/WASM fallback models. Processing may be slower, especially on less powerful devices.

### The result has missing or unwanted areas

Use the restore and erase brushes to correct the mask.

### An image cannot be opened

The selected format may not be supported by your browser's image decoder. Try saving the image as PNG or JPEG and importing it again.

## Tech stack

- **React 19** — user interface
- **TypeScript** — application logic
- **Vite** — development server and build tooling
- **Transformers.js** — model loading and inference pipeline
- **ONNX Runtime** — model execution
- **WebGPU / WASM** — GPU and CPU processing paths
- **Web Workers** — background AI processing
- **Canvas API** — mask editing and PNG export

## Project status

Remuvo is an open-source project under active development.

The current focus is on reliable in-browser background removal, device-aware model selection, editing tools, and full-size PNG export.

Features and model support may change as the project develops.

## License

The application source code is licensed under the [MIT License](LICENSE).

AI model weights and third-party dependencies have their own licences and terms. Check the relevant model repositories before redistributing model files or using them commercially.

## Credits

Remuvo uses open-source AI models and tooling from the wider machine-learning and web development communities.

- [Transformers.js](https://github.com/huggingface/transformers.js)
- [BiRefNet Lite WebGPU](https://huggingface.co/wonfy/BiRefNet_lite-ONNX-webgpu)
- [BiRefNet Lite 512](https://huggingface.co/studioludens/birefnet-lite-512)
- [ORMBG ONNX](https://huggingface.co/onnx-community/ormbg-ONNX)

---

<div align="center">
  <sub>Made with care as an open-source project.</sub>
</div>

## Speed settings and measuring

- On a computer the CPU engine uses up to 4 threads when the page is cross-origin isolated. Phones use 1. `?threads=N` overrides this.
- `?keepModel=1` keeps the model loaded between photos on a phone (a trial setting).
- Security headers live in `vercel.json`. If you edit the inline script in `public/heic/frame.html`, update its hash there (`npm test` checks it).
- Browser tests (need Playwright): `node tests/browser/engine.mjs`, `node tests/browser/quality.mjs`.
- High and Extra high are pinned to one upstream commit in `src/models.ts`. `node tests/verify-models.mjs` checks the files' SHA-256.
- The memory check on computers stops at twice what the chosen model needs (at least High's need), never above the previous limits. Phones are still estimated without taking memory.
