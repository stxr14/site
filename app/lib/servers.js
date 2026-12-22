import { MAX_SERVERS } from "./settings.js";

const VERSION = "1";
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const normaliseBase = (b) => String(b).trim().replace(/\/+$/, "");

// Rejects as soon as the signal aborts, so a hung request cannot hold a probe past its timeout.
function abortRejects(signal) {
  return new Promise((_, rej) => {
    const fail = () => rej(new Error("timeout"));
    if (signal.aborted) return fail();
    signal.addEventListener("abort", fail, { once: true });
  });
}

async function healthOnce(base, fetchImpl, now, signal) {
  const t0 = now();
  const res = await fetchImpl(`${base}/health`, { credentials: "include", cache: "no-store", redirect: "manual", signal });
  const ms = now() - t0;
  if (res.type === "opaqueredirect" || res.status === 0 || res.status === 302 || res.status === 401 || res.status === 403) return { login: true, ms };
  if (!res.ok) throw new Error("bad status");
  return { body: await res.json(), ms };
}

// Resolves true once the handshake opens. Any error or close resolves false; an abort closes the socket.
function wispCheck(base, WS, signal) {
  return new Promise((resolve) => {
    let ws = null;
    const finish = (ok) => { signal.removeEventListener("abort", onAbort); resolve(ok); };
    const onAbort = () => { try { ws?.close(); } catch { /* already closed */ } finish(false); };
    if (signal.aborted) return finish(false);
    signal.addEventListener("abort", onAbort);
    try { ws = new WS(`${base.replace(/^http/, "ws")}/wisp-ping/`); } catch { return finish(false); }
    ws.onopen = () => { try { ws.close(); } catch { /* already closed */ } finish(true); };
    ws.onerror = () => finish(false);
    ws.onclose = () => finish(false);
  });
}

async function probeInner(base, fetchImpl, wsImpl, now, signal) {
  const first = await healthOnce(base, fetchImpl, now, signal);
  if (first.login) return { base, ok: false, ms: null, reason: "login" };
  if (first.body?.ok !== true || first.body?.version !== VERSION) return { base, ok: false, ms: null, reason: "version" };
  if (!(await wispCheck(base, wsImpl, signal))) return { base, ok: false, ms: null, reason: "wisp" };
  const more = await Promise.all([healthOnce(base, fetchImpl, now, signal), healthOnce(base, fetchImpl, now, signal)]);
  return { base, ok: true, ms: Math.round(median([first.ms, ...more.map((m) => m.ms)])), name: first.body.name };
}

export async function probeServer(base, { fetchImpl = fetch, wsImpl = WebSocket, timeoutMs = 4000, now = () => performance.now() } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await Promise.race([probeInner(base, fetchImpl, wsImpl, now, ac.signal), abortRejects(ac.signal)]);
    return ac.signal.aborted ? { base, ok: false, ms: null, reason: "timeout" } : r;
  } catch {
    return { base, ok: false, ms: null, reason: ac.signal.aborted ? "timeout" : "error" };
  } finally {
    clearTimeout(timer);
  }
}

export async function pickServer(bases, opts = {}) {
  const unique = [...new Set(bases.map(normaliseBase).filter(Boolean))].slice(0, MAX_SERVERS);
  const results = await Promise.all(unique.map((b) => probeServer(b, opts)));
  const healthy = results.filter((r) => r.ok).sort((a, b) => a.ms - b.ms);
  return { best: healthy[0] ?? null, results };
}

export class ServerMonitor {
  constructor(getBases, opts = {}) {
    this.getBases = getBases;
    this.opts = opts;
    this.current = null;
    this.results = [];
    this.listeners = new Set();
    this.timer = null;
    this.inFlight = null;     // promise for the round in progress; check() calls coalesce onto it
    this.seq = 0;             // id of the newest round; older rounds' results are dropped
    this.roundKey = "";       // normalised base list the round in flight started with
    this.rerunQueued = false; // set by reportFailure() during a round; runs at most one extra round
    this.stopped = false;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  check() {
    // A round in flight probed the old list; if the bases changed since, queue one rerun so new servers get checked.
    if (this.inFlight && this.listKey() !== this.roundKey) this.rerunQueued = true;
    if (!this.inFlight) {
      const p = this.run().finally(() => { if (this.inFlight === p) this.inFlight = null; });
      this.inFlight = p;
    }
    return this.inFlight;
  }

  listKey() { return JSON.stringify([...new Set(this.getBases().map(normaliseBase).filter(Boolean))]); }

  async run() {
    const id = ++this.seq;
    this.rerunQueued = false;
    const bases = this.getBases();
    this.roundKey = JSON.stringify([...new Set(bases.map(normaliseBase).filter(Boolean))]);
    const picked = await pickServer(bases, this.opts);
    if (id !== this.seq) return this.current; // a newer round started (or stop() ran); this result is stale
    const { results } = picked;
    // Sticky: keep the server we're on while it stays healthy. Switching only because another one answered a few ms
    // faster would reload every open page (two servers on one PC flip back and forth all the time).
    const stay = this.current ? results.find((r) => r.ok && r.base === this.current.base) : null;
    // A server picked by hand wins whenever it is healthy; otherwise fall back as usual (and return to it once it recovers).
    const pref = normaliseBase(this.opts.getPreferred?.() ?? "");
    const chosen = pref ? results.find((r) => r.ok && r.base === pref) : null;
    const best = chosen ?? stay ?? picked.best;
    const changed = best?.base !== this.current?.base;
    this.current = best;
    this.results = results;
    if (!this.stopped) {
      for (const fn of this.listeners) {
        try { fn({ current: best, results, changed }); } catch { /* one bad listener must not block the rest */ }
      }
    }
    if (this.rerunQueued) return this.run();
    return best;
  }

  start() {
    this.stop();
    this.stopped = false;
    this.inFlight = null; // start() always begins a fresh round, superseding any round still in flight
    this.timer = setInterval(() => this.check(), this.opts.intervalMs ?? 60_000);
    return this.check();
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
    this.stopped = true;
    this.seq++; // invalidate any round in flight
  }

  // Switch to a server picked by hand, right away if its last probe was healthy. Listeners get { manual: true } so open
  // pages move over too. Returns false when that server isn't healthy (the next round will pick it once it is).
  use(base) {
    const want = normaliseBase(base);
    const r = this.results.find((x) => x.ok && x.base === want);
    if (!r) { this.check(); return false; }
    const changed = r.base !== this.current?.base;
    this.current = r;
    if (!this.stopped) {
      for (const fn of this.listeners) {
        try { fn({ current: r, results: this.results, changed, manual: true }); } catch { /* one bad listener must not block the rest */ }
      }
    }
    return true;
  }

  reportFailure() {
    if (!this.inFlight) return this.check();
    this.rerunQueued = true;
    return this.inFlight;
  }
}
