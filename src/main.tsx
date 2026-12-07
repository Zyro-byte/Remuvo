import React, { Suspense, lazy } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

// Loaded only when asked for.
const Benchmark = lazy(() => import("./Benchmark"));
const benchmarking = new URLSearchParams(location.search).has("benchmark");

// Offline support, only in real builds so development always loads fresh files.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    try {
      await navigator.serviceWorker.register("/sw.js");
      const { active } = await navigator.serviceWorker.ready;
      const send = (entries: PerformanceEntry[]) =>
        active?.postMessage({ type: "cache", urls: entries.map((entry) => entry.name) });
      active?.postMessage({ type: "cache", urls: ["/", "/theme.js"] });
      new PerformanceObserver((list) => send(list.getEntries())).observe({ type: "resource", buffered: true });
    } catch (error) {
      console.warn("Offline support is unavailable.", error);
    }
  });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {benchmarking ? <Suspense fallback={null}><Benchmark /></Suspense> : <App />}
  </React.StrictMode>
);