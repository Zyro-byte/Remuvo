const HUGGING_FACE_HOST = "https://huggingface.co";

type ModelEnvironment = {
  remoteHost: string;
  remotePathTemplate: string;
  fetch?: typeof fetch;
};

/**
 * Prefer an optional, public CDN mirror for pinned Hugging Face model files.
 * The mirror keeps the same model/revision layout; failed or missing mirror
 * files fall back to the canonical Hugging Face URL.
 */
export function configureModelDelivery(
  environment: ModelEnvironment,
  configuredBaseUrl: string | undefined,
  fetchImpl: typeof fetch = globalThis.fetch
): boolean {
  const value = configuredBaseUrl?.trim();
  if (!value) return false;

  let base: URL;
  try {
    base = new URL(value);
  } catch {
    throw new Error("VITE_MODEL_CDN_BASE_URL must be a valid absolute URL.");
  }

  const isLocalHttp = base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname);
  if (base.protocol !== "https:" && !isLocalHttp) {
    throw new Error("The model CDN URL must use HTTPS.");
  }
  if (base.search || base.hash) {
    throw new Error("The model CDN URL must not include a query string or hash.");
  }

  const basePath = base.pathname.replace(/\/+$/, "");
  const host = base.origin + basePath;
  const mirrorPrefix = `${basePath}/models/`.replace(/^\//, "/");

  environment.remoteHost = host;
  environment.remotePathTemplate = "models/{model}/resolve/{revision}/{file}";
  environment.fetch = async (input, init) => {
    let requestUrl: URL;
    try {
      const rawUrl = typeof input === "string" || input instanceof URL ? input : input.url;
      requestUrl = new URL(rawUrl);
    } catch {
      return fetchImpl(input, init);
    }

    if (requestUrl.origin !== base.origin || !requestUrl.pathname.startsWith(mirrorPrefix)) {
      return fetchImpl(input, init);
    }

    // Blob keys are models/<repo>/resolve/<revision>/<file>; Hugging Face
    // uses <repo>/resolve/<revision>/<file>, so remove only the mirror prefix.
    const fallbackPath = requestUrl.pathname.slice(mirrorPrefix.length - 1);
    const fallbackUrl = new URL(fallbackPath + requestUrl.search, HUGGING_FACE_HOST);

    try {
      const mirrored = await fetchImpl(input, init);
      if (mirrored.ok || init?.signal?.aborted) return mirrored;
    } catch (error) {
      if (init?.signal?.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
    }

    return fetchImpl(fallbackUrl, init);
  };

  return true;
}
