import { loadSettings, onSettings } from "./lib/settings.js";
import { ServerMonitor } from "./lib/servers.js";
import { idb } from "./lib/idb.js";
import { bootWithSkip } from "./lib/boot.js";
import { mountBootScreen } from "./ui/boot-screen.js";
import { el } from "./ui/dom.js";
import { applyCloakOnBoot } from "./lib/cloak.js";

export async function start(root, base) {
  const ctx = { root, base, settings: loadSettings(), idb, servers: null, learny: false };
  window.stxry = ctx;
  onSettings((s) => { ctx.settings = s; });
  if (applyCloakOnBoot(ctx.settings)) return undefined; // cloak opened; this tab is being redirected
  const boot = ctx.settings.bootScreen ? mountBootScreen(root) : null;
  let shellP;
  const ensureShell = () => (shellP ??= import("./ui/shell.js").then(({ mountShell }) => mountShell(root, ctx)));
  const steps = [
    { id: "settings", label: "Loading settings", run: async () => { const { applyTheme } = await import("./ui/scene.js"); applyTheme(root, ctx.settings); } },
    { id: "storage", label: "Loading cookies & storage", run: async () => {
        const bad = [];
        try { localStorage.setItem("stxry.ping", "1"); localStorage.removeItem("stxry.ping"); } catch { bad.push("cookies/localStorage"); }
        try { await idb.ready(); } catch { bad.push("IndexedDB"); }
        if (bad.length) throw new Error(`${bad.join(" and ")} unavailable`);
      } },
    { id: "server", label: "Finding server", run: async () => {
        ctx.servers = new ServerMonitor(() => ctx.settings.servers, { getPreferred: () => ctx.settings.preferredServer });
        shellP?.then((sh) => sh.attachServers?.(ctx.servers)); // shell may already be mounted (boot skipped)
        const best = await ctx.servers.start();
        if (!best) {
          const login = ctx.servers.results.some((r) => r.reason === "login");
          throw new Error(login ? "Sign in to your proxy in Settings > Prxy" : "No server reachable, sites will open in new tabs");
        }
        return `${best.name} · ${best.ms} ms`;
      } },
    { id: "proxy", label: "Loading proxy", run: async () => { if (!ctx.servers?.current) throw new Error("Skipped, no server"); return "Ready"; } },
    { id: "learny", label: "Connecting to Learny AI", run: async () => {
        const { learnyAvailable } = await import("./lib/learny.js");
        ctx.learny = await learnyAvailable(ctx.servers?.current?.base); if (!ctx.learny) throw new Error("Learny AI unavailable right now");
      } },
    { id: "ui", label: "Loading UI", run: async () => { await ensureShell(); } },
  ];
  const showError = (err) => {
    const box = el("div", "boot-error"); box.setAttribute("role", "alert");
    const h = el("strong"); h.textContent = "stxry couldn't load its interface";
    const note = el("div"); note.textContent = err?.message ?? "Unknown error";
    const btn = el("button"); btn.textContent = "Reload"; btn.onclick = () => location.reload();
    box.append(h, note, btn); root.append(box);
  };
  const { shell } = await bootWithSkip({ steps, ensureShell, screen: boot, onError: showError });
  return shell ?? undefined;
}
