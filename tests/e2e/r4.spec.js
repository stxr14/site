import { test, expect } from "./fixtures.js";

const ORIGIN = "http://127.0.0.1:8715";
const CORS = { "access-control-allow-origin": ORIGIN, "access-control-allow-credentials": "true" };
const sounds = (prefix, n) => ({ sounds: Array.from({ length: n }, (_, i) => ({ name: `${prefix} ${i + 1}`, sound: `/sound?p=%2Fmedia%2Fsounds%2F${prefix}-${i + 1}.mp3` })), more: false });

// A fake proxy: /health, /sounds, /sound, and a proxy frame that reports the page it was asked for.
async function fakeProxy(page, { list = sounds("trend", 6), seen } = {}) {
  await page.route(/proxy2\.learnyai\.net/, (r) => r.abort());
  await page.route(/https:\/\/proxy\.learnyai\.net\/.*/, (route) => {
    const url = new URL(route.request().url());
    seen?.push(url.pathname + url.search);
    if (url.pathname === "/health") return route.fulfill({ status: 200, contentType: "application/json", headers: CORS, body: JSON.stringify({ ok: true, version: "1", name: "Test" }) });
    if (url.pathname === "/sounds") return route.fulfill({ status: 200, contentType: "application/json", headers: CORS, body: JSON.stringify(url.searchParams.get("q") ? sounds(url.searchParams.get("q"), 3) : list) });
    if (url.pathname === "/sound") return route.fulfill({ status: 200, contentType: "audio/mpeg", headers: CORS, body: Buffer.alloc(0) });
    if (url.pathname === "/favicon") return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><title>frame</title><script>
      const P = ${JSON.stringify(ORIGIN)};
      const target = decodeURIComponent(location.hash.slice(3));
      parent.postMessage({ type: "stxry:ready" }, P);
      parent.postMessage({ type: "stxry:nav", url: target, title: "Page " + new URL(target).hostname }, P);
    </script>` });
  });
  await page.routeWebSocket(/wisp-ping/, () => { /* mocked */ });
}
async function ready(page) {
  await page.goto("/index.svg");
  await expect(page.locator(".shell")).toBeVisible({ timeout: 15000 });
}
async function go(page, url) {
  await page.locator(".urlbar").fill(url);
  await page.locator(".urlbar").press("Enter");
}
async function openEffects(page) {
  await page.locator('.dock-btn[data-open="stxry://effects"]').click();
  await expect(page.locator(".fx")).toBeVisible();
}

test.describe("soundboard", () => {
  test("press and hold an NSFW tile for 2 s on a touch screen unlocks it without playing it", async ({ page }) => {
    const seen = [];
    await fakeProxy(page, { list: { sounds: [{ name: "f*ck one", sound: "/sound?p=%2Fmedia%2Fsounds%2Fa.mp3" }], more: false }, seen });
    await ready(page);
    await openEffects(page);
    const tile = page.locator(".fx-nsfw").first();
    await expect(tile).toBeVisible({ timeout: 15000 });
    const touch = { pointerType: "touch", isPrimary: true, bubbles: true };
    // a short press does nothing
    await tile.dispatchEvent("pointerdown", touch);
    await page.waitForTimeout(600);
    await tile.dispatchEvent("pointerup", touch);
    await expect(tile).not.toHaveClass(/fx-open/);
    // a 2 s hold unlocks it; the tap that ends the hold doesn't play it
    await tile.dispatchEvent("pointerdown", touch);
    await expect(tile).toHaveClass(/holding/);
    await expect(tile).toHaveClass(/fx-open/, { timeout: 3000 });
    await tile.dispatchEvent("pointerup", touch);
    await tile.dispatchEvent("click");
    await page.waitForTimeout(300);
    expect(seen.filter((p) => p.startsWith("/sound?"))).toHaveLength(0);
    await expect(tile).toHaveAttribute("title", "f*ck one");
    // the next tap plays it
    const req = page.waitForRequest((r) => r.url().includes("%2Fa.mp3"));
    await tile.click();
    await req;
  });

  test("starred sounds sit in a Favorites shelf above Trending, survive a reload, and hide while searching", async ({ page }) => {
    await fakeProxy(page);
    await ready(page);
    await openEffects(page);
    await expect(page.locator(".fx-tile")).toHaveCount(6, { timeout: 15000 });
    await expect(page.locator(".fx-favs")).toBeHidden();
    const trending = page.locator(".fx-scroll > .fx-grid .fx-cell");
    const cell = trending.nth(2);
    await cell.hover();
    await cell.locator(".fx-star").click();
    await expect(cell.locator(".fx-star")).toHaveAttribute("aria-pressed", "true");
    const favs = page.locator(".fx-favs .fx-tile");
    await expect(page.locator(".fx-favs")).toBeVisible();
    await expect(favs).toHaveText(["trend 3"]);
    await expect(page.locator(".fx-main-label")).toHaveText("Trending");
    await trending.nth(5).hover();
    await trending.nth(5).locator(".fx-star").click();
    await expect(favs).toHaveText(["trend 6", "trend 3"]);
    // a favorite plays like any tile
    const req = page.waitForRequest((r) => r.url().includes("trend-3.mp3"));
    await favs.nth(1).click();
    await req;
    await page.reload();
    await expect(page.locator(".fx")).toBeVisible({ timeout: 15000 });
    await expect(page.locator(".fx-favs .fx-tile")).toHaveText(["trend 6", "trend 3"], { timeout: 15000 });
    // searching shows only results
    await page.locator(".fx-search-input").fill("bruh");
    await expect(page.locator(".fx-tile")).toHaveText(["bruh 1", "bruh 2", "bruh 3"]);
    await expect(page.locator(".fx-favs")).toBeHidden();
    await page.locator(".fx-search-input").fill("");
    await expect(page.locator(".fx-favs .fx-tile")).toHaveCount(2);
    // un-starring from the shelf removes it from the shelf and clears its star in Trending
    await page.locator(".fx-favs .fx-cell").first().hover();
    await page.locator(".fx-favs .fx-cell").first().locator(".fx-star").click();
    await expect(page.locator(".fx-favs .fx-tile")).toHaveText(["trend 3"]);
    await expect(page.locator(".fx-cell.fav")).toHaveCount(2); // the shelf copy and the Trending tile
  });
});

test.describe("tab restore", () => {
  test("is on by default and brings back every tab, the exact page and the tab that was in front", async ({ page }) => {
    await fakeProxy(page);
    await ready(page);
    await go(page, "https://example.com/start");
    await expect(page.locator(".tab.active .tab-title")).toHaveText("Page example.com", { timeout: 15000 });
    await openEffects(page);
    await page.locator(".tab-new").click();
    await go(page, "https://news.example.org/a/b?c=1");
    await expect(page.locator(".tab.active .tab-title")).toHaveText("Page news.example.org", { timeout: 15000 });
    await page.locator(".tab").nth(1).click(); // Effects in front
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("stxry.settings")).savedActive)).toBe(1);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("stxry.settings")).savedTabs)).toEqual(["https://example.com/start", "stxry://effects", "https://news.example.org/a/b?c=1"]);
    await page.reload();
    await expect(page.locator(".tab")).toHaveCount(3, { timeout: 15000 });
    await expect(page.locator(".tab").nth(1)).toHaveClass(/active/);
    await expect(page.locator(".fx")).toBeVisible();
    // background tabs wait until they are opened
    await expect(page.locator(".web-frame")).toHaveCount(0);
    await page.locator(".tab").nth(2).click();
    await expect(page.locator(".web-frame")).toHaveCount(1);
    await expect.poll(() => page.locator(".urlbar").evaluate((e) => e.value)).toBe("https://news.example.org/a/b?c=1");
  });

  test("turning it off starts with a single New Tab", async ({ page }) => {
    await fakeProxy(page);
    await ready(page);
    await openEffects(page);
    await page.evaluate(() => { const s = JSON.parse(localStorage.getItem("stxry.settings")); s.restoreTabs = false; localStorage.setItem("stxry.settings", JSON.stringify(s)); });
    await page.reload();
    await expect(page.locator(".shell")).toBeVisible({ timeout: 15000 });
    await expect(page.locator(".tab")).toHaveCount(1);
    await expect(page.locator(".tab .tab-title")).toHaveText("New Tab");
  });
});

test.describe("history and bookmarks", () => {
  test("visited pages are recorded; History searches, removes, opens and clears", async ({ page }) => {
    await fakeProxy(page);
    await ready(page);
    await go(page, "https://example.com/one");
    await expect(page.locator(".tab.active .tab-title")).toHaveText("Page example.com", { timeout: 15000 });
    await go(page, "https://other.example.net/two");
    await expect(page.locator(".tab.active .tab-title")).toHaveText("Page other.example.net", { timeout: 15000 });
    await page.keyboard.press("Control+h");
    await expect(page.locator(".pl[data-kind=history]")).toBeVisible();
    await expect.poll(() => page.locator(".urlbar").evaluate((e) => e.value)).toBe("stxry://history");
    await expect(page.locator(".pl-day").first()).toHaveText("Today");
    await expect(page.locator(".pl-host")).toHaveText(["other.example.net", "example.com"]);
    await page.locator(".pl-search-input").fill("other");
    await expect(page.locator(".pl-host")).toHaveText(["other.example.net"]);
    await page.locator(".pl-search-input").fill("zzz");
    await expect(page.locator(".pl-empty")).toHaveText('Nothing matches "zzz"');
    await page.locator(".pl-search-input").fill("");
    await page.locator(".pl-row").first().hover();
    await page.locator(".pl-row").first().locator(".pl-x").click();
    await expect(page.locator(".pl-host")).toHaveText(["example.com"]);
    await page.locator(".pl-link").first().click();
    await expect.poll(() => page.locator(".urlbar").evaluate((e) => e.value)).toBe("https://example.com/one");
    await page.locator('.tool[aria-label="History"]').click();
    const clear = page.locator(".pl-clear");
    await clear.click();
    await expect(clear).toHaveText("Click again to clear");
    await expect(page.locator(".pl-row")).toHaveCount(1);
    await clear.click();
    await expect(page.locator(".pl-empty")).toHaveText("Pages you visit show up here");
    await expect(clear).toBeDisabled();
  });

  test("the address-bar star and Ctrl+D bookmark a page; Bookmarks lists, opens and removes them", async ({ page }) => {
    await fakeProxy(page);
    await ready(page);
    await expect(page.locator(".url-star")).toBeHidden(); // not on stxry:// pages
    await go(page, "https://example.com/saved");
    await expect(page.locator(".tab.active .tab-title")).toHaveText("Page example.com", { timeout: 15000 });
    const star = page.locator(".url-star");
    await expect(star).toBeVisible();
    await expect(star).toHaveAttribute("aria-pressed", "false");
    await star.click();
    await expect(star).toHaveAttribute("aria-pressed", "true");
    await page.locator(".tab-new").click();
    await go(page, "https://second.example.org/");
    await expect(page.locator(".tab.active .tab-title")).toHaveText("Page second.example.org", { timeout: 15000 });
    await page.keyboard.press("Control+d");
    await expect(star).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Control+Shift+O");
    await expect(page.locator(".pl[data-kind=bookmarks]")).toBeVisible();
    await expect(page.locator(".pl-name")).toHaveText(["Page second.example.org", "Page example.com"]);
    await page.locator(".pl-row").first().hover();
    await page.locator(".pl-row").first().locator(".pl-x").click();
    await expect(page.locator(".pl-name")).toHaveText(["Page example.com"]);
    await page.locator(".pl-link").first().click();
    await expect.poll(() => page.locator(".urlbar").evaluate((e) => e.value)).toBe("https://example.com/saved");
    await expect(star).toHaveAttribute("aria-pressed", "true");
    await star.click();
    await expect(star).toHaveAttribute("aria-pressed", "false");
    await page.locator('.tool[aria-label="Bookmarks"]').click();
    await expect(page.locator(".pl-empty")).toContainText("Bookmark a page");
  });
});

test.describe("seasonal theme", () => {
  test("Christmas switches to Aurora at midnight after Dec 25, live, and stays Aurora on Dec 26", async ({ page }) => {
    await page.clock.install({ time: new Date(2026, 11, 25, 23, 59, 50) });
    await ready(page);
    const root = page.locator(".stxry-root");
    await expect(root).toHaveAttribute("data-theme", "christmas");
    await page.clock.fastForward("00:30");
    await expect(root).toHaveAttribute("data-theme", "aurora");
    // the Christmas countdown now counts to next year
    await page.locator('.dock-btn[data-action="settings"]').click();
    await expect(page.locator(".sm-xmas")).toContainText(/Christmas in 36\dd/);
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(page.locator(".shell")).toBeVisible({ timeout: 15000 });
    await expect(root).toHaveAttribute("data-theme", "aurora");
  });

  test("Dec 1 brings Christmas back, and a theme picked by hand never changes", async ({ page }) => {
    await page.clock.install({ time: new Date(2026, 10, 30, 23, 59, 50) });
    await ready(page);
    const root = page.locator(".stxry-root");
    await expect(root).toHaveAttribute("data-theme", "aurora");
    await page.clock.fastForward("00:30");
    await expect(root).toHaveAttribute("data-theme", "christmas");
    await page.evaluate(() => { const s = JSON.parse(localStorage.getItem("stxry.settings") || "{}"); localStorage.setItem("stxry.settings", JSON.stringify({ ...s, theme: "galaxy", themeAuto: false })); });
    await page.reload();
    await expect(root).toHaveAttribute("data-theme", "galaxy", { timeout: 15000 });
    await page.clock.fastForward("48:00:00");
    await expect(root).toHaveAttribute("data-theme", "galaxy");
  });
});

test.describe("picking a proxy server", () => {
  // Two healthy fake servers; each frame reports the page it was asked for.
  async function twoServers(page) {
    await page.route(/https:\/\/proxy2?\.learnyai\.net\/.*/, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/health") return route.fulfill({ status: 200, contentType: "application/json", headers: CORS, body: JSON.stringify({ ok: true, version: "1", name: "home" }) });
      return route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><title>frame</title><script>
        const P = ${JSON.stringify(ORIGIN)};
        parent.postMessage({ type: "stxry:ready" }, P);
        parent.postMessage({ type: "stxry:nav", url: decodeURIComponent(location.hash.slice(3)), title: "Page" }, P);
      </script>` });
    });
    await page.routeWebSocket(/wisp-ping/, () => { /* mocked */ });
  }
  const frameHost = (page) => page.locator(".web-frame").evaluate((f) => new URL(f.src).host);
  const openPrxy = async (page) => {
    await page.locator('.dock-btn[data-action="settings"]').click();
    await page.locator('.sm-nav-item[data-section="prxy"]').click();
    await expect(page.locator(".sm-server .sm-dot.ok")).toHaveCount(2, { timeout: 15000 });
  };

  test("Use switches open pages to that server, sticks after a reload, and Auto goes back to automatic", async ({ page }) => {
    await twoServers(page);
    await ready(page);
    await go(page, "https://example.com/");
    await expect(page.locator(".tab.active .tab-title")).toHaveText("Page", { timeout: 15000 });
    const first = await frameHost(page);
    const other = first === "proxy.learnyai.net" ? "proxy2.learnyai.net" : "proxy.learnyai.net";
    await openPrxy(page);
    await expect(page.locator(`.sm-server[data-base="https://${first}"] .sm-in-use`)).toHaveText("In use");
    await expect(page.locator(".sm-row-title")).toContainText("(automatic)");
    await page.getByRole("button", { name: `Use ${other}` }).click();
    await expect(page.locator(`.sm-server[data-base="https://${other}"] .sm-in-use`)).toHaveText("In use");
    await expect(page.locator(".sm-row-title")).toContainText(`Current: ${other} (picked by you)`);
    await page.keyboard.press("Escape");
    await expect.poll(() => frameHost(page)).toBe(other);
    // the pick is saved
    await page.reload();
    await expect(page.locator(".web-frame")).toHaveCount(1, { timeout: 15000 });
    await expect.poll(() => frameHost(page), { timeout: 15000 }).toBe(other);
    // Auto clears the pick (the page stays where it is)
    await openPrxy(page);
    await page.getByRole("button", { name: "Auto" }).click();
    await expect(page.locator(".sm-row-title")).toContainText("(automatic)");
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("stxry.settings")).preferredServer)).toBe("");
  });
});
