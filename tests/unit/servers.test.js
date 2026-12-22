import { describe, test, expect, vi, afterEach } from "vitest";
import { probeServer, pickServer, ServerMonitor } from "../../app/lib/servers.js";

const json = (body, status = 200) => ({ ok: status === 200, status, redirected: false, type: "cors", json: async () => body });
function fakeFetch(map) {
  return vi.fn(async (url) => {
    const host = new URL(url).host;
    const entry = map[host];
    if (!entry) throw new TypeError("network");
    if (entry.delay) await new Promise((r) => setTimeout(r, entry.delay));
    if (entry.opaque) return { ok: false, status: 0, type: "opaqueredirect", json: async () => ({}) };
    return json(entry.body ?? { ok: true, name: host, version: "1" });
  });
}
const goodWs = () => class { constructor() { setTimeout(() => this.onopen?.(), 1); } close() {} };
const badWs = () => class { constructor() { setTimeout(() => this.onerror?.(), 1); } close() {} };

describe("probeServer", () => {
  test("healthy server", async () => {
    const r = await probeServer("https://a.example", { fetchImpl: fakeFetch({ "a.example": {} }), wsImpl: goodWs() });
    expect(r).toMatchObject({ base: "https://a.example", ok: true, name: "a.example" });
    expect(typeof r.ms).toBe("number");
  });
  test("login redirect means sign in needed", async () => {
    const r = await probeServer("https://a.example", { fetchImpl: fakeFetch({ "a.example": { opaque: true } }), wsImpl: goodWs() });
    expect(r).toMatchObject({ ok: false, reason: "login" });
  });
  test("wrong version", async () => {
    const r = await probeServer("https://a.example", { fetchImpl: fakeFetch({ "a.example": { body: { ok: true, version: "0" } } }), wsImpl: goodWs() });
    expect(r.reason).toBe("version");
  });
  test("wisp failure", async () => {
    const r = await probeServer("https://a.example", { fetchImpl: fakeFetch({ "a.example": {} }), wsImpl: badWs() });
    expect(r.reason).toBe("wisp");
  });
  test("timeout", async () => {
    const r = await probeServer("https://a.example", { fetchImpl: fakeFetch({ "a.example": { delay: 200 } }), wsImpl: goodWs(), timeoutMs: 50 });
    expect(r.reason).toBe("timeout");
  });
  test("unreachable", async () => {
    const r = await probeServer("https://a.example", { fetchImpl: fakeFetch({}), wsImpl: goodWs() });
    expect(r.reason).toBe("error");
  });
});

describe("pickServer", () => {
  test("fastest healthy wins", async () => {
    const fetchImpl = fakeFetch({ "slow.example": { delay: 40 }, "fast.example": { delay: 5 }, "down.example": { opaque: true } });
    const { best, results } = await pickServer(["https://slow.example", "https://fast.example", "https://down.example"], { fetchImpl, wsImpl: goodWs() });
    expect(best.base).toBe("https://fast.example");
    expect(results).toHaveLength(3);
  });
  test("none healthy", async () => {
    const { best } = await pickServer(["https://x.example"], { fetchImpl: fakeFetch({}), wsImpl: goodWs() });
    expect(best).toBeNull();
  });
  test("dedupes and caps at 30", async () => {
    const bases = [...Array.from({ length: 40 }, (_, i) => `https://s${i}.example`), "https://s0.example"];
    const fetchImpl = fakeFetch({});
    const { results } = await pickServer(bases, { fetchImpl, wsImpl: goodWs() });
    expect(results).toHaveLength(30);
  });
});

describe("ServerMonitor", () => {
  let monitor;
  afterEach(() => { monitor?.stop(); monitor = null; vi.useRealTimers(); });

  test("switches to the other healthy server when the current one fails", async () => {
    const down = new Set(["a.example"]);
    const fetchImpl = vi.fn(async (url) => {
      const host = new URL(url).host;
      if (down.has(host)) throw new TypeError("network");
      return json({ ok: true, name: host, version: "1" });
    });
    monitor = new ServerMonitor(() => ["https://a.example", "https://b.example"], { fetchImpl, wsImpl: goodWs() });
    const events = [];
    monitor.onChange((e) => events.push(e));

    await monitor.check();
    expect(monitor.current.base).toBe("https://b.example");

    // Simulate the previously-chosen server going bad while the other stays healthy.
    monitor.current = { base: "https://a.example", ok: true, ms: 1 };
    down.clear();
    down.add("a.example");
    events.length = 0;
    const next = await monitor.reportFailure();
    expect(next.base).toBe("https://b.example");
    expect(monitor.current.base).toBe("https://b.example");
    expect(events.at(-1)).toMatchObject({ changed: true });
    expect(events.at(-1).current.base).toBe("https://b.example");
  });

  test("stays on the current server while it is healthy, even if another is faster", async () => {
    const fetchImpl = fakeFetch({ "a.example": {}, "b.example": {} });
    monitor = new ServerMonitor(() => ["https://a.example", "https://b.example"], { fetchImpl, wsImpl: goodWs() });
    await monitor.check();
    const first = monitor.current.base;
    const other = first === "https://a.example" ? "https://b.example" : "https://a.example";
    const events = [];
    monitor.onChange((e) => events.push(e));
    for (let i = 0; i < 5; i++) await monitor.check();
    expect(monitor.current.base).toBe(first);
    expect(events.every((e) => e.changed === false)).toBe(true);
    expect(other).not.toBe(first);
  });

  test("a server picked by hand wins while healthy, falls back when down, and comes back when it recovers", async () => {
    const map = { "a.example": {}, "b.example": {} };
    let pref = "https://b.example/";
    monitor = new ServerMonitor(() => ["https://a.example", "https://b.example"], { fetchImpl: fakeFetch(map), wsImpl: goodWs(), getPreferred: () => pref });
    await monitor.check();
    expect(monitor.current.base).toBe("https://b.example");
    delete map["b.example"];
    await monitor.check();
    expect(monitor.current.base).toBe("https://a.example");
    map["b.example"] = {};
    await monitor.check();
    expect(monitor.current.base).toBe("https://b.example");
    pref = "";
    await monitor.check();
    expect(monitor.current.base).toBe("https://b.example"); // automatic again: stays where it is
  });

  test("use() switches at once to a healthy server and tells listeners it was manual", async () => {
    monitor = new ServerMonitor(() => ["https://a.example", "https://b.example"], { fetchImpl: fakeFetch({ "a.example": {}, "b.example": {} }), wsImpl: goodWs() });
    await monitor.check();
    const other = monitor.current.base === "https://a.example" ? "https://b.example" : "https://a.example";
    const events = [];
    monitor.onChange((e) => events.push(e));
    expect(monitor.use(other + "/")).toBe(true);
    expect(monitor.current.base).toBe(other);
    expect(events.at(-1)).toMatchObject({ changed: true, manual: true });
    expect(monitor.use("https://nope.example")).toBe(false);
    expect(monitor.current.base).toBe(other);
  });

  test("start() schedules a recheck at intervalMs", async () => {
    vi.useFakeTimers();
    const fetchImpl = fakeFetch({ "a.example": {} });
    monitor = new ServerMonitor(() => ["https://a.example"], { fetchImpl, wsImpl: goodWs(), intervalMs: 1000 });
    const check = vi.spyOn(monitor, "check").mockResolvedValue(null);
    monitor.start();
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(999);
    expect(check).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(check).toHaveBeenCalledTimes(2);
    monitor.stop();
  });
});

describe("probe hardening", () => {
  test("hung WebSocket is closed when the probe times out", async () => {
    const closeSpy = vi.fn();
    const hung = class { close() { closeSpy(); } };
    const r = await probeServer("https://a.example", { fetchImpl: fakeFetch({ "a.example": {} }), wsImpl: hung, timeoutMs: 50 });
    expect(r.reason).toBe("timeout");
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  test("wisp check connects to /wisp-ping/", async () => {
    const urls = [];
    const rec = class { constructor(u) { urls.push(u); setTimeout(() => this.onopen?.(), 1); } close() {} };
    const r = await probeServer("https://a.example", { fetchImpl: fakeFetch({ "a.example": {} }), wsImpl: rec });
    expect(r.ok).toBe(true);
    expect(urls).toEqual(["wss://a.example/wisp-ping/"]);
  });

  test("bases are normalised before dedupe", async () => {
    const { results } = await pickServer(["https://a.example/", "https://a.example", " https://a.example/// "], { fetchImpl: fakeFetch({}), wsImpl: goodWs() });
    expect(results.map((r) => r.base)).toEqual(["https://a.example"]);
  });
});

describe("ServerMonitor races", () => {
  let monitor;
  afterEach(() => { monitor?.stop(); monitor = null; });

  test("overlapping rounds: the newest result wins even if the older round finishes last", async () => {
    let bases = ["https://old.example"];
    const fetchImpl = fakeFetch({ "old.example": { delay: 60 }, "new.example": { delay: 5 } });
    monitor = new ServerMonitor(() => bases, { fetchImpl, wsImpl: goodWs() });
    const seen = [];
    monitor.onChange((e) => seen.push(e.current?.base ?? null));
    const older = monitor.check();
    bases = ["https://new.example"];
    const newer = monitor.start();
    await Promise.all([older, newer]);
    expect(monitor.current.base).toBe("https://new.example");
    expect(seen).toEqual(["https://new.example"]);
  });

  test("reportFailure during an in-flight round queues at most one extra round", async () => {
    const getBases = vi.fn(() => ["https://a.example"]);
    monitor = new ServerMonitor(getBases, { fetchImpl: fakeFetch({ "a.example": { delay: 20 } }), wsImpl: goodWs() });
    const round = monitor.check();
    monitor.reportFailure();
    monitor.reportFailure();
    monitor.reportFailure();
    await round;
    expect(getBases).toHaveBeenCalledTimes(2);
  });

  test("check() during a round after the bases changed reruns once and includes the new base", async () => {
    let bases = ["https://a.example"];
    monitor = new ServerMonitor(() => bases, { fetchImpl: fakeFetch({ "a.example": { delay: 20 }, "b.example": {} }), wsImpl: goodWs() });
    const round = monitor.check();
    bases = ["https://a.example", "https://b.example"];
    monitor.check();
    monitor.check();
    await round;
    expect(monitor.results.map((r) => r.base).sort()).toEqual(["https://a.example", "https://b.example"]);
  });

  test("no notification after stop()", async () => {
    monitor = new ServerMonitor(() => ["https://a.example"], { fetchImpl: fakeFetch({ "a.example": { delay: 20 } }), wsImpl: goodWs() });
    const listener = vi.fn();
    monitor.onChange(listener);
    const round = monitor.check();
    monitor.stop();
    await round;
    expect(listener).not.toHaveBeenCalled();
  });

  test("a throwing listener does not block the others", async () => {
    monitor = new ServerMonitor(() => ["https://a.example"], { fetchImpl: fakeFetch({}), wsImpl: goodWs() });
    const after = vi.fn();
    monitor.onChange(() => { throw new Error("boom"); });
    monitor.onChange(after);
    await monitor.check();
    expect(after).toHaveBeenCalledTimes(1);
  });
});
