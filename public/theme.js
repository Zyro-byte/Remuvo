// First-paint theme selection. Press D or use the header button to switch.
(() => {
  const root = document.documentElement;
  const key = "remuvo_theme";
  const legacyKey = "remove_theme";
  const apply = (theme) => {
    root.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0a0a0a" : "#ffffff");
  };
  let saved;
  try { saved = localStorage.getItem(key) ?? localStorage.getItem(legacyKey); } catch {}
  apply(saved === "light" ? "light" : "dark");
  const toggle = () => {
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    apply(next);
    try { localStorage.setItem(key, next); localStorage.removeItem(legacyKey); } catch {}
  };
  document.addEventListener("click", (event) => {
    if (event.target.closest?.("[data-theme-toggle]")) toggle();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key.toLowerCase() === "d" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.repeat) toggle();
  });
})();
