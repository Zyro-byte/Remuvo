// Turns any image the browser can decode into a file the rest of the app can process.
const PASSTHROUGH = ["image/png", "image/jpeg", "image/webp"];
const EXTENSIONS = /\.(png|jpe?g|jfif|webp|gif|bmp|dib|avif|svg|ico|cur|apng|heic|heif|tiff?)$/i;
const SVG_TARGET_SIDE = 2048;

export const ACCEPT = "image/*,.jfif,.avif,.heic,.heif,.tif,.tiff,.svg,.ico";

export async function loadImage(file: File, maxPixels: number): Promise<File> {
  // Some systems report no MIME type for newer formats, so the extension counts too.
  if (!file.type.startsWith("image/") && !EXTENSIONS.test(file.name)) {
    throw new Error("That file is not an image.");
  }
  const passthrough = PASSTHROUGH.includes(file.type);

  const isSvg = file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
  // An <img> needs the SVG type to render it.
  const url = URL.createObjectURL(isSvg ? new Blob([file], { type: "image/svg+xml" }) : file);
  const image = new Image();
  try {
    image.src = url;
    try {
      await image.decode();
    } catch {
      const kind = file.name.split(".").pop()?.toUpperCase() ?? "this";
      throw new Error(`Your browser can't open ${kind} images. Save it as PNG or JPG and try again.`);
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
    if (passthrough) return file;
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
