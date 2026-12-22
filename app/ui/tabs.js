// Pure helpers for the shell (no DOM), unit tested in tests/unit/shell-model.test.js.
export const PAGE_TITLES = { newtab: "New Tab", effects: "Effects", ai: "AI", games: "Games", movies: "Movies", history: "History", bookmarks: "Bookmarks" };

export function internalKey(url) {
  const m = /^stxry:\/\/([a-z]+)$/.exec(String(url));
  return m ? m[1] : null;
}

export function titleFor(url) {
  const key = internalKey(url);
  if (key) return PAGE_TITLES[key] ?? "stxry";
  try { return new URL(url).hostname || String(url); } catch { return String(url); }
}

export function nextActiveAfterClose(ids, closedId, activeId) {
  const i = ids.indexOf(closedId);
  if (i < 0) return activeId;
  if (closedId !== activeId) return activeId;
  const rest = ids.filter((id) => id !== closedId);
  if (!rest.length) return null;
  return rest[Math.min(i, rest.length - 1)];
}

export function cycle(ids, activeId, dir = 1) {
  if (!ids.length) return null;
  const i = ids.indexOf(activeId);
  return ids[(i + dir + ids.length) % ids.length];
}

// Status chip content derived from a ServerMonitor (may be null while booting).
export function chipState(servers) {
  if (!servers) return { state: "idle", text: "Starting…" };
  const cur = servers.current;
  if (cur) return { state: "ok", text: `${cur.name ?? "Server"} · ${Math.round(cur.ms)} ms` };
  const results = servers.results ?? [];
  if (!results.length) return { state: "idle", text: "Checking…" };
  if (results.some((r) => r.reason === "login")) return { state: "warn", text: "Sign in needed" };
  return { state: "bad", text: "Offline" };
}

const originOf = (base) => { try { return new URL(base).origin; } catch { return null; } };
export const isHttpUrl = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };

// What a web page view does when the ServerMonitor reports a round: "render" (build the frame), "refresh" (redraw the fallback) or "none".
// A fallback caused by a ready-timeout must not re-render on every re-probe, only when a different server took over.
// A working frame is never reloaded just because the monitor now prefers another server: only when the frame's own
// server failed its probe and a healthy one is available.
// A switch picked by hand in Settings (manual) moves open pages over at once.
export function serverChangeAction(mode, frameBase, { current, changed, results, manual } = {}) {
  if (mode === "fallback") return current && changed === true ? "render" : "refresh";
  if (mode === "frame" && current && originOf(current.base) !== originOf(frameBase)) {
    if (manual === true) return "render";
    const mine = (results ?? []).find((r) => originOf(r.base) === originOf(frameBase));
    return mine && !mine.ok ? "render" : "none";
  }
  return "none";
}
