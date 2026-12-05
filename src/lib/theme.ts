/**
 * Light or dark. The app follows the system until someone picks one with the switch (the sun and
 * moon from xerg.ai); the pick is kept in this browser. `<html data-theme>` always says which is
 * showing: THEME_SCRIPT sets it before the first paint, and again when the system changes while
 * nothing is picked. globals.css and the graphs read it.
 */
export type Theme = "light" | "dark";

const KEY = "xerg:theme";
/** Fired on window when the theme showing changes. */
const EVENT = "xerg:theme";

/** Runs in <head> (app/layout.tsx), so the first paint is already in the right theme. */
export const THEME_SCRIPT = `(function(){var d=document.documentElement,m=window.matchMedia("(prefers-color-scheme: dark)");function apply(){var t=null;try{t=localStorage.getItem("${KEY}")}catch(e){}if(t!=="light"&&t!=="dark")t=m.matches?"dark":"light";if(d.dataset.theme!==t){d.dataset.theme=t;window.dispatchEvent(new Event("${EVENT}"))}}apply();m.addEventListener("change",apply);window.addEventListener("storage",function(e){if(e.key==="${KEY}")apply()})})()`;

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // shown for this visit only
  }
  if (document.documentElement.dataset.theme === theme) return;
  document.documentElement.dataset.theme = theme;
  window.dispatchEvent(new Event(EVENT));
}

/** Calls `fn` when the theme showing changes; returns the unsubscribe. */
export function onTheme(fn: () => void): () => void {
  window.addEventListener(EVENT, fn);
  return () => window.removeEventListener(EVENT, fn);
}
