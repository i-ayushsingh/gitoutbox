(() => {
  try {
    const validThemes = new Set(["graphite", "oled", "light", "system"]);
    const validDensities = new Set(["comfortable", "compact"]);
    const validMotions = new Set(["system", "full", "reduced", "off"]);
    const validScales = new Set(["90", "100", "110", "125"]);
    const rawTheme = localStorage.getItem("gitoutbox.theme");
    const theme = rawTheme && validThemes.has(rawTheme) ? rawTheme : "graphite";
    const prefersDark =
      window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const resolved = theme === "system" ? (prefersDark ? "graphite" : "light") : theme;
    const rawDensity = localStorage.getItem("gitoutbox.density");
    const density = rawDensity && validDensities.has(rawDensity) ? rawDensity : "comfortable";
    const rawMotion = localStorage.getItem("gitoutbox.motion");
    const motion = rawMotion && validMotions.has(rawMotion) ? rawMotion : "system";
    const rawScale = localStorage.getItem("gitoutbox.text_scale");
    const scale = rawScale && validScales.has(rawScale) ? rawScale : "100";
    const root = document.documentElement;
    root.setAttribute("data-theme", resolved);
    root.setAttribute("data-density", density);
    root.setAttribute("data-motion", motion);
    root.setAttribute("data-text-scale", scale);
    root.classList.toggle("dark", resolved !== "light");
    root.style.colorScheme = resolved === "light" ? "light" : "dark";
    root.style.backgroundColor =
      resolved === "light" ? "#eceef2" : resolved === "oled" ? "#000000" : "#0b0c0e";
  } catch {}
})();
