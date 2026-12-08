/** The dashboard's light or dark theme: the choice saved on this device, else the system setting, set as data-theme on <html>. */
type Theme = "light" | "dark";

const THEME_STORAGE_KEY = "unliq:theme";

const SYSTEM_DARK = "(prefers-color-scheme: dark)";

/** Runs in the root layout's <head> while the page is parsed, so the first paint already has the right theme. */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");if(t!=="light"&&t!=="dark")t=matchMedia("${SYSTEM_DARK}").matches?"dark":"light";document.documentElement.dataset.theme=t}catch(e){}})()`;

function savedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

/** The theme to show: the saved choice, or the system setting when nothing is saved. */
export function preferredTheme(): Theme {
  return savedTheme() ?? (matchMedia(SYSTEM_DARK).matches ? "dark" : "light");
}

export const currentTheme = (): Theme => (document.documentElement.dataset.theme === "dark" ? "dark" : "light");

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
}

/** Saves the trader's choice on this device and shows it. */
export function chooseTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    /** Storage can be blocked (private windows); the theme still applies for this visit. */
  }
  applyTheme(theme);
}

/** Calls `onChange` when the theme attribute changes, and follows the system setting while no choice is saved. */
export function subscribeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  const system = matchMedia(SYSTEM_DARK);
  const followSystem = () => {
    if (!savedTheme()) applyTheme(system.matches ? "dark" : "light");
  };
  system.addEventListener("change", followSystem);
  return () => {
    observer.disconnect();
    system.removeEventListener("change", followSystem);
  };
}
