// Turns any image the browser can decode into a file the rest of the app can process.
const PASSTHROUGH = ["image/png", "image/jpeg", "image/webp"];
const EXTENSIONS = /\.(png|jpe?g|jfif|webp|gif|bmp|dib|avif|svg|ico|cur|apng|heic|heif|tiff?)$/i;
const SVG_TARGET_SIDE = 2048;

export const ACCEPT = "image/*,.jfif,.avif,.heic,.heif,.tif,.tiff,.svg,.ico";

const HEIC = /\.(heic|heif)$/i;

// Chrome and Firefox can't open HEIC photos. Only the converter's code is downloaded; the photo
// stays on this device. It runs in a sandboxed frame (public/heic/frame.html).
function convertInFrame(file: File) {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts");
  frame.hidden = true;
  frame.src = "/heic/frame.html";
  let listener: (event: MessageEvent) => void = () => {};
  let timer = 0;
  return new Promise<Blob>((resolve, reject) => {
    const unavailable = () => reject(new Error("The HEIC converter couldn't be downloaded. Check your connection, or save the photo as JPG."));
    timer = window.setTimeout(unavailable, 90_000);
    listener = (event) => {
      if (event.source !== frame.contentWindow) return;
      if (event.data.ready === true) frame.contentWindow!.postMessage(file, "*");
      else if (event.data.ready === false) unavailable();
      else if (event.data.blob) resolve(event.data.blob);
      else reject(new Error("This HEIC photo couldn't be converted. Save it as JPG and try again."));
    };
    window.addEventListener("message", listener);
    document.body.appendChild(frame);
  }).finally(() => {
    clearTimeout(timer);
    window.removeEventListener("message", listener);
    frame.remove();
  });
}

async function convertHeic(file: File): Promise<File> {
  const blob = await convertInFrame(file);
  return new File([blob], file.name.replace(HEIC, ".jpg"), { type: "image/jpeg" });
}

export async function loadImage(picked: File, maxPixels: number): Promise<File> {
  let file = picked;
  // Some systems report no MIME type for newer formats, so the extension counts too.
  if (!file.type.startsWith("image/") && !EXTENSIONS.test(file.name)) {
    throw new Error("That file is not an image.");
  }

  const isSvg = file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
  // An <img> needs the SVG type to render it.
  let url = URL.createObjectURL(isSvg ? new Blob([file], { type: "image/svg+xml" }) : file);
  const image = new Image();
  try {
    image.src = url;
    try {
      await image.decode();
    } catch {
      if (HEIC.test(file.name) || /heic|heif/i.test(file.type)) {
        // Not opened by this browser: convert it, then decode the result.
        file = await convertHeic(file);
        URL.revokeObjectURL(url);
        url = URL.createObjectURL(file);
        image.src = url;
        try { await image.decode(); } catch { throw new Error("This HEIC photo couldn't be opened. Save it as JPG and try again."); }
      } else {
      const kind = file.name.split(".").pop()?.toUpperCase() ?? "this";
      throw new Error(`Your browser can't open ${kind} images. Save it as PNG or JPG and try again.`);
      }
    }
    let width = image.naturalWidth || 1024;
    let height = image.naturalHeight || 1024;
    if (isSvg) {
      // Vector images can be rendered sharp at any size.
      const scale = SVG_TARGET_SIDE / Math.max(width, height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
    }
    // Size is checked for every format, before the preview decodes a huge image.
    if (width * height > maxPixels) {
      throw new Error(`This image is too large for this device. Please use an image under ${Math.round(maxPixels / 1_000_000)} megapixels.`);
    }
    if (PASSTHROUGH.includes(file.type)) return file;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Your browser could not create an image canvas.");
    context.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    canvas.width = canvas.height = 0; // Free canvas memory now (matters on iOS).
    if (!blob) throw new Error("Could not read this image.");
    return new File([blob], file.name, { type: "image/png" });
  } finally {
    image.src = "";
    URL.revokeObjectURL(url);
  }
}
