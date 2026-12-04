const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "static", "js", "visitors.js"), "utf8");
const flush = () => new Promise((resolve) => setImmediate(resolve));

class Element {
  constructor() {
    this.textContent = "";
    this.hidden = false;
  }
}

function setup({ signedIn = true, ready = Promise.resolve(), firstResponse } = {}) {
  const elements = new Map(["visitor-online-count", "visitor-error"].map((id) => [id, new Element()]));
  const timers = new Map();
  const documentEvents = new Map();
  const windowEvents = new Map();
  const calls = [];
  const responses = firstResponse ? [firstResponse] : [];
  const warnings = [];
  let nextTimer = 0;
  const data = { online: 2 };
  const success = () => ({ ok: true, status: 200, json: async () => data });
  const document = {
    hidden: false,
    getElementById: (id) => elements.get(id) || null,
    addEventListener: (name, callback) => documentEvents.set(name, callback),
  };
  const window = {
    SA: signedIn ? { ready, t: (key, values) => key + (values ? JSON.stringify(values) : "") } : undefined,
    location: { pathname: "/", href: "" },
    setTimeout: (callback, delay) => { timers.set(++nextTimer, { callback, delay }); return nextTimer; },
    clearTimeout: (id) => timers.delete(id),
    addEventListener: (name, callback) => windowEvents.set(name, callback),
  };
  const context = vm.createContext({
    window, document, AbortController,
    console: { warn: (...args) => warnings.push(args) },
    fetch: async (url, options) => {
      calls.push({ url, options });
      return responses.length ? responses.shift()() : success();
    },
  });
  vm.runInContext(source, context);
  return {
    elements, timers, document, documentEvents, windowEvents, window, responses, calls, warnings,
    poll: () => {
      const entry = [...timers.entries()].find(([, timer]) => timer.delay === 5000);
      assert.ok(entry, "A five-second refresh should be scheduled");
      timers.delete(entry[0]);
      return entry[1].callback();
    },
  };
}

test("login page heartbeats without SA; hidden/unloaded pages pause and resume", async () => {
  const env = setup({ signedIn: false });
  await flush();
  assert.equal(env.calls[0].url, "/api/visitors/presence");
  assert.equal(env.calls[0].options.method, "POST");
  assert.equal(env.elements.get("visitor-online-count").textContent, 2);
  env.document.hidden = true;
  env.documentEvents.get("visibilitychange")();
  assert.equal(env.timers.size, 0);
  env.document.hidden = false;
  env.documentEvents.get("visibilitychange")();
  await flush();
  assert.equal(env.calls.length, 2);
  env.windowEvents.get("pagehide")();
  assert.equal(env.timers.size, 0);
  env.windowEvents.get("pageshow")();
  await flush();
  assert.equal(env.calls.length, 3);
});

test("waits for translations and prevents overlapping heartbeats", async () => {
  let markReady;
  let complete;
  const env = setup({
    ready: new Promise((resolve) => { markReady = resolve; }),
    firstResponse: () => new Promise((resolve) => { complete = resolve; }),
  });
  env.windowEvents.get("pageshow")();
  assert.equal(env.calls.length, 0);
  markReady();
  await flush();
  env.windowEvents.get("pageshow")();
  env.documentEvents.get("visibilitychange")();
  assert.equal(env.calls.length, 1);
  complete({ ok: true, status: 200, json: async () => ({ online: 3 }) });
  await flush();
  assert.equal(env.elements.get("visitor-online-count").textContent, 3);
  assert.equal([...env.timers.values()].filter((timer) => timer.delay === 5000).length, 1);
});

test("count-only polling clears stale values on failure and recovers", async () => {
  const env = setup();
  await flush();
  assert.equal(env.calls[0].url, "/api/visitors/presence");
  assert.equal(env.calls[0].options.method, "POST");
  env.responses.push(() => ({ ok: false, status: 500, json: async () => ({ error: "Disk unavailable" }) }));
  await env.poll();
  assert.equal(env.elements.get("visitor-online-count").textContent, "\u2014");
  assert.equal(env.elements.get("visitor-error").hidden, false);
  assert.equal(env.elements.get("visitor-error").title, "Disk unavailable");
  assert.equal(env.warnings.length, 1);
  await env.poll();
  assert.equal(env.elements.get("visitor-error").hidden, true);
  assert.equal(env.elements.get("visitor-online-count").textContent, 2);
  assert.ok(env.calls.every((call) => call.url === "/api/visitors/presence"));
});

test("unauthorized response redirects to login and stops refreshing", async () => {
  const env = setup({
    firstResponse: () => ({ ok: false, status: 401 }),
  });
  await flush();
  assert.equal(env.window.location.href, "/login?next=%2F");
  assert.equal(env.timers.size, 0);
});
