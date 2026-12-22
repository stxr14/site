import { el } from "../dom.js";
import { saveSettings } from "../../lib/settings.js";
import { reasonText, needsSignIn, normaliseServer, checkNewServer } from "../../lib/settings-ui.js";
import { section, textInput, button, message } from "./controls.js";

const hostOf = (base) => { try { return new URL(base).host; } catch { return base; } };

export function renderPrxy(ctx) {
  const root = el("div");
  const msg = message();
  let checking = false;
  let off = null;

  const recheck = async () => {
    if (!ctx.servers?.check) return;
    checking = true; draw();
    try { await ctx.servers.check(); } catch { /* results stay as they were */ }
    checking = false; draw();
  };

  const signIn = (base) => {
    window.open(`${base}/health`, "_blank", "noopener");
    window.addEventListener("focus", () => { ctx.servers?.check?.(); }, { once: true });
  };

  const removeServer = (base) => {
    const next = ctx.settings.servers.filter((b) => b !== base);
    const pref = normaliseServer(ctx.settings.preferredServer) === normaliseServer(base) ? { preferredServer: "" } : {};
    try { saveSettings({ servers: next, ...pref }); msg.clear(); ctx.servers?.check?.(); } catch { msg.error("Keep at least one server"); }
    draw();
  };

  // "Use": pick a server by hand (saved, so it sticks after a reload). "Auto" goes back to automatic.
  const useServer = (base) => {
    try { saveSettings({ preferredServer: normaliseServer(base) }); } catch { msg.error("Could not switch to that server"); return; }
    msg.clear();
    if (ctx.servers?.use && !ctx.servers.use(base)) msg.error(`${hostOf(base)} isn't responding right now; stxry will switch when it is`);
    draw();
  };
  const autoServer = () => {
    try { saveSettings({ preferredServer: "" }); } catch { return; }
    msg.clear(); draw();
  };

  const input = textInput("Server address", "", { placeholder: "https://proxy.example.com" });
  const add = () => {
    const res = checkNewServer(ctx.settings.servers, input.value);
    if (res.error) { msg.error(res.error); return; }
    try { saveSettings({ servers: [...ctx.settings.servers, res.value] }); } catch { msg.error("Could not add that server"); return; }
    input.value = ""; msg.clear(); ctx.servers?.check?.(); draw();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  const addRow = el("div", "sm-add");
  addRow.append(input, button("Add", add, "btn-primary"));


  const headBox = el("div");
  const listBox = el("div");
  root.append(section("Prxy", headBox, listBox, addRow, msg.el)); // built once so the add input keeps focus and text

  function draw() {
    const servers = ctx.settings.servers;
    const results = new Map((ctx.servers?.results ?? []).map((r) => [normaliseServer(r.base), r]));
    const cur = ctx.servers?.current;

    const list = el("div", "sm-servers");
    for (const base of servers) {
      const r = results.get(normaliseServer(base));
      const r1 = el("div", "sm-server", { "data-base": base });
      r1.append(el("i", `sm-dot ${r ? (r.ok ? "ok" : "bad") : "wait"}`));
      const names = el("div", "sm-server-name");
      names.append(el("span", "", { text: r?.name ?? hostOf(base) }), el("small", "", { text: hostOf(base) }));
      const status = el("span", "sm-server-status", { text: reasonText(r) });
      const ms = el("span", "sm-server-ms", { text: r?.ok && r.ms != null ? `${r.ms} ms` : "" });
      r1.append(names, ms, status);
      const inUse = !!cur && normaliseServer(cur.base) === normaliseServer(base);
      if (inUse) r1.append(el("span", "sm-in-use", { text: "In use" }));
      else if (r?.ok) {
        const use = button("Use", () => useServer(base), "sm-small btn-primary");
        use.setAttribute("aria-label", `Use ${hostOf(base)}`);
        r1.append(use);
      }
      if (needsSignIn(r)) r1.append(button("Sign in", () => signIn(base), "sm-small"));
      const rm = button("Remove", () => removeServer(base), "sm-small sm-danger");
      rm.setAttribute("aria-label", `Remove ${hostOf(base)}`);
      if (servers.length <= 1) rm.disabled = true;
      r1.append(rm);
      list.append(r1);
    }

    const head = el("div", "sm-row");
    const picked = !!ctx.settings.preferredServer;
    head.append(el("span", "sm-row-title", { text: `Current: ${cur ? hostOf(cur.base) : "none"}${picked ? " (picked by you)" : " (automatic)"}` }));
    if (picked) head.append(button("Auto", autoServer, "sm-small"));
    const re = button(checking ? "Checking…" : "Re-check", recheck);
    re.disabled = checking || !ctx.servers;
    head.append(re);

    headBox.replaceChildren(head);
    listBox.replaceChildren(list);
  }

  draw();
  // The monitor may not exist yet when the modal opens (early boot); poll briefly until it does.
  let poll = null;
  const subscribe = () => { off?.(); off = ctx.servers?.onChange?.(draw) ?? null; };
  if (ctx.servers) subscribe();
  else {
    const t0 = Date.now();
    poll = setInterval(() => {
      if (ctx.servers) { clearInterval(poll); poll = null; subscribe(); draw(); }
      else if (Date.now() - t0 > 10_000) { clearInterval(poll); poll = null; }
    }, 500);
  }
  return { el: root, destroy() { off?.(); if (poll) clearInterval(poll); } };
}
