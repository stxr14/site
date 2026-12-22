import { beforeEach, describe, test, expect } from "vitest";
import { DEFAULTS, loadSettings, saveSettings, importSettings, exportSettings, resetSettings, migrate, OLD_DEFAULT_SHORTCUTS, THEMES, isRestorableUrl } from "../../app/lib/settings.js";

beforeEach(() => localStorage.clear());
const put = (v) => localStorage.setItem("stxry.settings", JSON.stringify(v));

describe("R2 defaults", () => {
  test("the 8 default shortcuts in order", () => {
    expect(DEFAULTS.shortcuts.map((s) => s.name)).toEqual(["YouTube", "TikTok", "Twitch", "Snapchat", "Instagram", "Discord", "Spotify", "YouTube Music"]);
    expect(DEFAULTS.shortcuts.map((s) => s.url)).toEqual(["https://www.youtube.com/", "https://www.tiktok.com/", "https://www.twitch.tv/", "https://www.snapchat.com/", "https://www.instagram.com/", "https://discord.com/", "https://open.spotify.com/", "https://music.youtube.com/"]);
  });
  test("new keys have the asked-for defaults", () => {
    expect(DEFAULTS).toMatchObject({ version: 3, accent: "sky", tileSize: "medium", tileLabels: true, showClock: false, clock24: false, animations: "full", uiScale: 100, devtoolsLock: true, clearHistoryOnClose: false, askPrompts: true, shortcutTarget: "current", restoreTabs: true, savedTabs: [], savedActive: 0 });
    expect(THEMES).toHaveLength(8);
  });
});

describe("migration", () => {
  test("an untouched old default list is replaced (both Geometry Dash variants)", () => {
    for (const old of OLD_DEFAULT_SHORTCUTS) { put({ shortcuts: old, theme: "night" }); const s = loadSettings(); expect(s.shortcuts).toEqual(DEFAULTS.shortcuts); expect(s.theme).toBe("night"); }
  });
  test("an edited list is kept", () => {
    const edited = OLD_DEFAULT_SHORTCUTS[0].slice(1);
    put({ shortcuts: edited });
    expect(loadSettings().shortcuts).toEqual(edited);
  });
  test("version 2 lists are never touched, even if they equal an old default", () => {
    put({ version: 2, shortcuts: OLD_DEFAULT_SHORTCUTS[0] });
    expect(loadSettings().shortcuts).toEqual(OLD_DEFAULT_SHORTCUTS[0]);
  });
  test("migrate is pure and sets version", () => {
    const input = { shortcuts: OLD_DEFAULT_SHORTCUTS[1] };
    expect(migrate(input)).toEqual({ version: 3, themeAuto: true });
    expect(input.shortcuts).toBeDefined();
  });
  test("saving writes version 3", () => {
    saveSettings({ theme: "galaxy" });
    expect(JSON.parse(localStorage.getItem("stxry.settings")).version).toBe(3);
  });
  test("v3 turns tab restore on for v2 settings (they always stored the old default), then respects the choice", () => {
    put({ version: 2, restoreTabs: false, theme: "night" });
    expect(loadSettings().restoreTabs).toBe(true);
    expect(loadSettings().theme).toBe("night");
    saveSettings({ restoreTabs: false });
    expect(loadSettings().restoreTabs).toBe(false);
  });
});

describe("validation of new keys", () => {
  const good = { theme: "aurora", accent: "violet", tileSize: "large", tileLabels: false, showClock: true, clock24: true, animations: "off", uiScale: 110, devtoolsLock: false, clearHistoryOnClose: true, askPrompts: false, shortcutTarget: "new", restoreTabs: true, savedTabs: ["https://a.example/", "http://b.example/x", "stxry://newtab"], savedActive: 2 };
  test("accepts valid values", () => { expect(saveSettings(good)).toMatchObject(good); });
  test.each([
    ["theme", "pink"], ["accent", "red"], ["tileSize", "huge"], ["tileLabels", "yes"], ["showClock", 1], ["clock24", null],
    ["animations", "some"], ["uiScale", 120], ["uiScale", "100"], ["devtoolsLock", "on"], ["clearHistoryOnClose", 0], ["askPrompts", "no"],
    ["shortcutTarget", "popup"], ["restoreTabs", 1], ["savedTabs", ["javascript:alert(1)"]], ["savedTabs", "https://a"], ["savedTabs", Array(21).fill("https://a.example/")], ["version", 4], ["savedActive", -1], ["savedActive", 20], ["savedActive", 1.5],
  ])("rejects %s = %j", (k, v) => { expect(() => saveSettings({ [k]: v })).toThrow("Invalid settings"); });
  test("export/import round-trips the new keys", () => {
    saveSettings(good);
    const text = exportSettings();
    resetSettings();
    expect(importSettings(text)).toMatchObject(good);
  });
  test("restorable urls", () => {
    expect(isRestorableUrl("stxry://games")).toBe(true);
    expect(isRestorableUrl("file:///c:/x")).toBe(false);
    expect(isRestorableUrl("data:text/html,x")).toBe(false);
  });
});

describe("preferredServer", () => {
  test("defaults to automatic and accepts an https address or empty", () => {
    expect(DEFAULTS.preferredServer).toBe("");
    expect(saveSettings({ preferredServer: "https://p.example" }).preferredServer).toBe("https://p.example");
    expect(saveSettings({ preferredServer: "" }).preferredServer).toBe("");
    for (const bad of ["http://p.example", "javascript:x", 5, null]) expect(() => saveSettings({ preferredServer: bad })).toThrow("Invalid settings");
  });
});
