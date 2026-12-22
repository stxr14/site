const KEY = "stxry.settings";
export const MAX_SERVERS = 30;
export const MAX_SAVED_TABS = 20;
export const SETTINGS_VERSION = 3;

export const THEMES = Object.freeze(["christmas", "night", "orbs", "aurora", "ocean", "galaxy", "snowfall", "minimal"]);
export const ACCENTS = Object.freeze(["sky", "ice", "cobalt", "teal", "violet"]);

const sc = (name, url) => ({ name, url, icon: "globe" });

export const DEFAULTS = Object.freeze({
  version: SETTINGS_VERSION,
  theme: "christmas", themeAuto: true, stars: true, shootingStars: true, bootScreen: true,
  accent: "sky", tileSize: "medium", tileLabels: true, showClock: false, clock24: false,
  animations: "full", uiScale: 100,
  aboutBlankCloak: false, blobCloak: false, preventClose: false,
  devtoolsLock: true, clearHistoryOnClose: false, askPrompts: true, allowNsfw: false,
  disguise: { title: "", icon: "" },
  engine: "google",
  servers: ["https://proxy.learnyai.net", "https://proxy2.learnyai.net"],
  preferredServer: "", // a server picked by hand in Settings > Prxy ("" = automatic)
  shortcuts: [
    sc("YouTube", "https://www.youtube.com/"),
    sc("TikTok", "https://www.tiktok.com/"),
    sc("Twitch", "https://www.twitch.tv/"),
    sc("Snapchat", "https://www.snapchat.com/"),
    sc("Instagram", "https://www.instagram.com/"),
    sc("Discord", "https://discord.com/"),
    sc("Spotify", "https://open.spotify.com/"),
    sc("YouTube Music", "https://music.youtube.com/"),
  ],
  shortcutTarget: "current",
  restoreTabs: true, savedTabs: [], savedActive: 0,
  volume: 0.8,
});

// The default shortcut lists shipped before settings had a version (Geometry Dash moved during R1).
const OLD_LIST = (gd) => [
  ["YouTube", "https://www.youtube.com", "youtube"], ["TikTok", "https://www.tiktok.com", "tiktok"],
  ["GeForce Now", "https://play.geforcenow.com", "geforce"], ["Roblox", "https://www.roblox.com", "roblox"],
  ["Geometry Dash", gd, "gd"], ["Kick", "https://kick.com", "kick"], ["Twitch", "https://www.twitch.tv", "twitch"],
  ["Snapchat", "https://web.snapchat.com", "snapchat"], ["Instagram", "https://www.instagram.com", "instagram"],
  ["Discord", "https://discord.com/app", "discord"], ["Music", "https://music.youtube.com", "music"],
].map(([name, url, icon]) => ({ name, url, icon }));
export const OLD_DEFAULT_SHORTCUTS = Object.freeze([OLD_LIST("https://www.geometrydash.com/"), OLD_LIST("https://geometrydash.io")]);

const listeners = new Set();
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isBool = (v) => typeof v === "boolean";
const oneOf = (...list) => (v) => list.includes(v);
const isHttpsUrl = (v) => { try { return new URL(v).protocol === "https:"; } catch { return false; } };
// Tabs worth restoring: web pages and stxry:// pages only.
export const isRestorableUrl = (v) => {
  if (typeof v !== "string" || v.length > 4000) return false;
  if (/^stxry:\/\/[a-z]+$/.test(v)) return true;
  try { return ["http:", "https:"].includes(new URL(v).protocol); } catch { return false; }
};

const RULES = {
  version: (v) => Number.isInteger(v) && v >= 1 && v <= SETTINGS_VERSION,
  theme: (v) => THEMES.includes(v),
  themeAuto: isBool,
  stars: isBool, shootingStars: isBool, bootScreen: isBool,
  accent: (v) => ACCENTS.includes(v),
  tileSize: oneOf("small", "medium", "large"),
  tileLabels: isBool, showClock: isBool, clock24: isBool,
  animations: oneOf("full", "reduced", "off"),
  uiScale: oneOf(90, 100, 110),
  aboutBlankCloak: isBool, blobCloak: isBool, preventClose: isBool,
  devtoolsLock: isBool, clearHistoryOnClose: isBool, askPrompts: isBool, allowNsfw: isBool,
  disguise: (v) => v && typeof v.title === "string" && typeof v.icon === "string" && v.title.length <= 80 && v.icon.length <= 2048,
  engine: oneOf("google", "duckduckgo", "bing", "brave", "yahoo", "startpage", "ecosia", "ask"),
  servers: (v) => Array.isArray(v) && v.length >= 1 && v.length <= MAX_SERVERS && v.every(isHttpsUrl),
  preferredServer: (v) => v === "" || (typeof v === "string" && v.length <= 2048 && isHttpsUrl(v)),
  shortcuts: (v) => Array.isArray(v) && v.length <= 48 && v.every((s) => s && typeof s.name === "string" && s.name.length <= 40 && isHttpsUrl(s.url) && typeof s.icon === "string"),
  shortcutTarget: oneOf("current", "new"),
  restoreTabs: isBool,
  savedTabs: (v) => Array.isArray(v) && v.length <= MAX_SAVED_TABS && v.every(isRestorableUrl),
  savedActive: (v) => Number.isInteger(v) && v >= 0 && v < MAX_SAVED_TABS,
  volume: (v) => typeof v === "number" && v >= 0 && v <= 1,
};

function validate(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return false;
  return Object.entries(patch).every(([k, v]) => Object.hasOwn(RULES, k) && RULES[k](v));
}

// One-time upgrade of stored settings from older versions. Only an untouched old default shortcut list is replaced.
export function migrate(stored) {
  const out = { ...stored };
  if (!(out.version >= 2)) {
    if (OLD_DEFAULT_SHORTCUTS.some((old) => same(out.shortcuts, old))) delete out.shortcuts;
    out.version = 2;
  }
  // v3 turns tab restore on by default. Before it, every save wrote the old default (off) into storage, so drop it.
  if (out.version < 3) {
    delete out.restoreTabs;
    out.version = 3;
  }
  // Before themeAuto existed, only an untouched default theme should keep following the season.
  if (!Object.hasOwn(out, "themeAuto")) out.themeAuto = out.theme === undefined || out.theme === "christmas";
  return out;
}

export function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const stored = raw && typeof raw === "object" && !Array.isArray(raw) ? migrate(raw) : {};
    const good = Object.fromEntries(Object.entries(stored).filter(([k, v]) => Object.hasOwn(RULES, k) && RULES[k](v)));
    return { ...clone(DEFAULTS), ...good, version: SETTINGS_VERSION };
  } catch { return clone(DEFAULTS); }
}

function write(next) {
  localStorage.setItem(KEY, JSON.stringify(next));
  for (const fn of listeners) fn(next);
  return next;
}

export function saveSettings(patch) {
  if (!validate(patch)) throw new Error("Invalid settings");
  return write({ ...loadSettings(), ...clone(patch), version: SETTINGS_VERSION });
}
export function onSettings(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function exportSettings() { return JSON.stringify(loadSettings(), null, 2); }
export function importSettings(text) {
  let parsed; try { parsed = JSON.parse(text); } catch { throw new Error("Invalid settings"); }
  if (!validate(parsed)) throw new Error("Invalid settings");
  return write({ ...clone(DEFAULTS), ...migrate(parsed), version: SETTINGS_VERSION });
}
export function resetSettings() { localStorage.removeItem(KEY); return write(clone(DEFAULTS)); }
