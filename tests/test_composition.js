const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "..", "static", "js", "composition.js"), "utf8");

class Element {
  constructor(tag = "div") {
    this.tag = tag;
    this.children = [];
    this.listeners = {};
    this.dataset = {};
    this.attributes = {};
    this.style = {};
    const classes = new Set();
    this.classList = {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value),
      contains: (value) => classes.has(value),
      toggle: (value, force) => {
        const enabled = force === undefined ? !classes.has(value) : force;
        if (enabled) classes.add(value); else classes.delete(value);
        return enabled;
      },
    };
    this.value = "";
    this.textContent = "";
    this.hidden = false;
  }
  append(...children) { this.children.push(...children); }
  set value(value) { this._value = String(value); }
  get value() { return this._value; }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attributes[name] = value; }
  focus() { this.focused = true; }
  getBoundingClientRect() { return { left: 0, bottom: 20, top: 0, width: 100, height: 20 }; }
  addEventListener(type, handler) { this.listeners[type] = handler; }
  dispatch(type, data = {}) {
    if (this.listeners[type]) this.listeners[type]({ target: this, preventDefault() {}, ...data });
  }
  querySelectorAll(selector) {
    if (selector === "[data-mode]") return this.buttons || [];
    if (selector === "input") return this.children.flatMap((child) => child.children.filter((item) => item.tag === "input"));
    return [];
  }
  checkValidity() {
    const value = Number(this.value);
    return this.value !== "" && Number.isInteger(value) && value >= Number(this.min) && value <= Number(this.max);
  }
}

function word(id, partOfSpeech) {
  return { id, word: id, reading: id, meaning: id, part_of_speech: partOfSpeech };
}

async function composition(words, saved, usageHandler = async () => ({ matches: [], grammar_matches: [] }), grammar = []) {
  const elements = new Map();
  const timers = new Map();
  let timerId = 0;
  const storage = new Map(saved ? [["sa.composition.v2", JSON.stringify(saved)]] : []);
  function get(id) {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  }
  get("grammar-count").value = "3";
  get("grammar-count").min = "0";
  get("grammar-count").max = "20";
  get("mode-group").buttons = ["free", "challenge"].map((mode) => {
    const button = new Element("button");
    button.dataset.mode = mode;
    return button;
  });
  const random = Object.create(Math);
  random.random = () => 0;
  const context = {
    document: {
      body: new Element(),
      getElementById: get,
      createElement: (tag) => new Element(tag),
      createElementNS: (_, tag) => new Element(tag),
      createTextNode: (text) => ({ textContent: text }),
      addEventListener() {},
      querySelectorAll: () => [],
    },
    window: { addEventListener() {}, innerWidth: 800, innerHeight: 600 },
    setTimeout: (callback) => { const id = ++timerId; timers.set(id, callback); return id; },
    clearTimeout: (id) => timers.delete(id),
    localStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
    },
    sessionStorage: { getItem: () => null },
    Math: random,
    SA: {
      ready: Promise.resolve(),
      api: async (url, options) => url === "/api/words" ? { words }
        : url === "/api/composition/used-words" ? usageHandler(options.body) : { items: grammar },
      t: (key, values) => key + (values ? " " + JSON.stringify(values) : ""),
      language: () => "en",
      toast: (message) => { throw new Error(message); },
    },
  };
  vm.runInNewContext(source, context);
  await new Promise((resolve) => setImmediate(resolve));
  function count(label, value) {
    const row = get("word-counts").children.find((item) => item.children[0].children[0].textContent === label);
    assert.ok(row, `missing category ${label}`);
    const input = row.children[1];
    if (value !== undefined) {
      input.value = String(value);
      input.dispatch("input");
    }
    return input;
  }
  async function flushUsage() {
    const callbacks = [...timers.values()];
    timers.clear();
    for (const callback of callbacks) callback();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { get, count, flushUsage, tooltip: context.document.body.children[0],
    saved: () => JSON.parse(storage.get("sa.composition.v2")) };
}

test("groups all supported labels into four non-overlapping categories", async () => {
  const words = [word("a1", "adj"), word("a2", "adj-na"), word("a3", "na-adj"),
    word("n1", "n"), word("n2", "exp"), word("n3", "vs"), word("n4", "n, vs"),
    word("n5", "n, adv"), word("v1", "v"), word("v2", "v1"), word("d1", "adv"),
    word("other", "unknown"), word("blank", "")];
  const ui = await composition(words, { mode: "challenge", wordCount: 0, grammarCount: 0, text: "draft" });
  assert.deepEqual(ui.get("word-counts").children.map((row) => row.children[0].children[0].textContent),
    ["adj", "n", "v", "adv"]);
  ui.count("adj", 3);
  ui.count("n", 7);
  ui.count("v", 2);
  ui.count("adv", 1);
  ui.get("draw-words").dispatch("click");
  const state = ui.saved();
  assert.equal(state.drawn.length, 13);
  assert.equal(new Set(state.drawn.map((item) => item.id)).size, 13);
  assert.deepEqual(state.drawn.slice(0, 3).map((item) => item.id).sort(), ["a1", "a2", "a3"]);
  assert.deepEqual(state.drawn.slice(3, 10).map((item) => item.id).sort(), ["blank", "n1", "n2", "n3", "n4", "n5", "other"]);
  const rows = ui.get("word-chips").children;
  assert.equal(rows.length, 7);
  assert.deepEqual(rows[2].children.map((cell) => cell.children.length), [1, 1, 0, 0]);
  assert.deepEqual(rows[6].children.map((cell) => cell.children.length), [0, 1, 0, 0]);
});

test("replaces a word within its merged category, including after reload", async () => {
  const words = [word("a1", "adj"), word("a2", "adj-na"), word("n1", "n")];
  const ui = await composition(words, { mode: "challenge", wordCount: 0, grammarCount: 0 });
  ui.count("adj", 1);
  ui.get("draw-words").dispatch("click");
  let state = ui.saved();
  const before = state.drawn[0].id;
  ui.get("word-chips").children[0].children[0].children[0].children[0].dispatch("click");
  state = ui.saved();
  assert.notEqual(state.drawn[0].id, before);
  assert.ok(["adj", "adj-na"].includes(state.drawn[0].part_of_speech));
  const restored = await composition(words, state);
  restored.get("word-chips").children[0].children[0].children[0].children[0].dispatch("click");
  assert.equal(restored.saved().drawn[0].id, before);
});

test("replaces an unrecognized word with an n-category word", async () => {
  const words = [word("unknown", "unknown"), word("noun", "n")];
  const ui = await composition(words, { mode: "challenge", wordCount: 0, grammarCount: 0 });
  ui.count("n", 1);
  ui.get("draw-words").dispatch("click");
  const before = ui.saved().drawn[0].id;
  ui.get("word-chips").children[0].children[1].children[0].children[0].dispatch("click");
  assert.notEqual(ui.saved().drawn[0].id, before);
  assert.deepEqual([before, ui.saved().drawn[0].id].sort(), ["noun", "unknown"]);
});

test("displays saved words in category columns while swaps target the original word", async () => {
  const words = [word("noun", "n"), word("verb", "v"), word("adjective", "adj"),
    word("other-adjective", "adj-na"), word("adverb", "adv")];
  const saved = { mode: "challenge", grammarCount: 0, wordCounts: { adj: "1", n: "1", v: "1", adv: "1" },
    drawn: [words[0], words[1], words[2], words[4]] };
  const ui = await composition(words, saved);
  const row = ui.get("word-chips").children[0];
  assert.deepEqual(row.children.map((cell) => cell.children[0].children[0].children[0].textContent),
    ["adjective", "noun", "verb", "adverb"]);
  row.children[0].children[0].children[0].dispatch("click");
  assert.deepEqual(ui.saved().drawn.map((item) => item.id), ["noun", "verb", "other-adjective", "adverb"]);
});

test("rejects unavailable categories and totals above 50 without changing the existing draw", async () => {
  const ui = await composition([word("n1", "n"), word("v1", "v")],
    { mode: "challenge", wordCount: 0, grammarCount: 0, drawn: [word("old", "n")] });
  ui.count("n", 2);
  ui.get("draw-words").dispatch("click");
  assert.match(ui.get("draw-status").textContent, /composition.need_category/);
  assert.equal(ui.saved().drawn[0].id, "old");
  ui.count("n", 50);
  ui.count("v", 1);
  ui.get("draw-words").dispatch("click");
  assert.equal(ui.get("draw-status").textContent, "composition.too_many_words");
  assert.equal(ui.saved().drawn[0].id, "old");
});

test("accepts exactly 50 words across categories", async () => {
  const words = Array.from({ length: 50 }, (_, index) => word(String(index), index < 20 ? "n" : "v"));
  const ui = await composition(words, { mode: "challenge", wordCount: 0, grammarCount: 0 });
  ui.count("n", 20);
  ui.count("v", 30);
  ui.get("draw-words").dispatch("click");
  assert.equal(ui.saved().drawn.length, 50);
  assert.equal(new Set(ui.saved().drawn.map((item) => item.id)).size, 50);
});

test("merges old counts and preserves the draft, warning when random counts move to n", async () => {
  const words = [word("n1", "n"), word("v1", "v")];
  const legacy = await composition(words, { mode: "challenge", grammarCount: 0, text: "draft",
    wordCounts: { any: "2", "pos:adj": "1", "pos:adj-na": "2", "pos:n": "1",
      "pos:exp": "1", "pos:vs": "1", "pos:n, vs": "1", "pos:v": "1" } });
  assert.equal(legacy.count("adj").value, "3");
  assert.equal(legacy.count("n").value, "6");
  assert.equal(legacy.count("v").value, "1");
  assert.equal(legacy.get("draw-status").textContent, "composition.migrated_counts");
  assert.equal(legacy.get("comp-text").value, "draft");
  const restored = await composition(words, legacy.saved());
  assert.equal(restored.count("adj").value, "3");
  assert.equal(restored.count("n").value, "6");
  assert.equal(restored.get("comp-text").value, "draft");
  const old = await composition(words, { mode: "challenge", wordCount: 2, grammarCount: 0, text: "older draft" });
  assert.equal(old.count("n").value, "2");
  assert.equal(old.get("draw-status").textContent, "composition.migrated_counts");
});

test("updates highlights as the draft changes and restores them on reload", async () => {
  const words = [word("猫", "n"), word("コーヒー", "n")];
  const ui = await composition(words, { mode: "challenge", grammarCount: 0, drawn: words, text: "猫とｺｰﾋｰ" },
    async () => ({ matches: [0, 1], grammar_matches: [] }));
  const chip = (row) => ui.get("word-chips").children[row].children[1].children[0].children[0];
  assert.equal(chip(0).classList.contains("used"), true);
  assert.equal(chip(1).classList.contains("used"), true);
  await ui.flushUsage();
  assert.match(chip(0).attributes["aria-label"], /composition.used/);
  assert.equal(chip(0).children.length, 1);
  ui.get("comp-text").value = "";
  ui.get("comp-text").dispatch("input");
  assert.equal(chip(0).classList.contains("used"), false);
  assert.doesNotMatch(chip(1).attributes["aria-label"], /composition.used/);
});

test("applies detected inflections and ignores stale responses after edits or swaps", async () => {
  const words = [word("食べる", "v"), word("飲む", "v")];
  const requests = [];
  const ui = await composition(words, { mode: "challenge", grammarCount: 0, drawn: [words[0]], text: "食べました" },
    (body) => new Promise((resolve) => requests.push({ body, resolve })));
  const chip = () => ui.get("word-chips").children[0].children[2].children[0].children[0];
  await ui.flushUsage();
  ui.get("comp-text").value = "飲みました";
  ui.get("comp-text").dispatch("input");
  await ui.flushUsage();
  requests[0].resolve({ matches: [0], grammar_matches: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(chip().classList.contains("used"), false);
  ui.get("word-chips").children[0].children[2].children[0].children[0].dispatch("click");
  await ui.flushUsage();
  requests[2].resolve({ matches: [0], grammar_matches: [] });
  await new Promise((resolve) => setImmediate(resolve));
  requests[1].resolve({ matches: [], grammar_matches: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(chip().children[0].textContent, "飲む");
  assert.equal(chip().classList.contains("used"), true);
  assert.equal(requests[2].body.text, "飲みました");
});

test("shows detection errors and retains immediate exact matches", async () => {
  const words = [word("猫", "n")];
  const ui = await composition(words, { mode: "challenge", grammarCount: 0, drawn: words, text: "猫" },
    async () => { throw new Error("offline"); });
  await ui.flushUsage();
  assert.match(ui.get("usage-status").textContent, /composition.usage_error offline/);
  assert.equal(ui.get("usage-status").hidden, false);
  assert.equal(ui.get("word-chips").children[0].children[1].children[0].children[0].classList.contains("used"), true);
});

test("enables the scroll height limit only above six drawn words", async () => {
  const words = Array.from({ length: 7 }, (_, index) => word(String(index), index % 2 ? "v" : "n"));
  const six = await composition(words, { mode: "challenge", grammarCount: 0, drawn: words.slice(0, 6) });
  const seven = await composition(words, { mode: "challenge", grammarCount: 0, drawn: words });
  assert.equal(six.get("composition-word-scroll").classList.contains("has-overflow"), false);
  assert.equal(seven.get("composition-word-scroll").classList.contains("has-overflow"), true);
});

test("marks grammar usage, swaps by clicking the grammar, and clears removed usage", async () => {
  const grammar = [
    { id: "want", pattern: "〜たい", connection: "verb stem" },
    { id: "only", pattern: "〜だけ", connection: "noun" },
  ];
  const ui = await composition([], {
    mode: "challenge", grammarCount: 1, drawnGrammar: [grammar[0]], text: "食べたい",
  }, async (body) => ({
    matches: [],
    grammar_matches: body.grammar_points[0] === "〜たい" ? [0] : [],
  }), grammar);
  const group = () => ui.get("grammar-chips").children[0];
  const chip = () => group().children[0];
  assert.equal(group().children.length, 1);
  await ui.flushUsage();
  assert.equal(chip().classList.contains("used"), true);
  assert.match(chip().attributes["aria-label"], /composition.used/);
  ui.get("comp-text").value = "";
  ui.get("comp-text").dispatch("input");
  assert.equal(chip().classList.contains("used"), false);
  ui.get("comp-text").value = "食べたい";
  ui.get("comp-text").dispatch("input");
  await ui.flushUsage();
  assert.equal(chip().classList.contains("used"), true);
  chip().dispatch("click");
  assert.equal(chip().children[0].textContent, "〜だけ");
  assert.equal(chip().focused, true);
  await ui.flushUsage();
  assert.equal(chip().classList.contains("used"), false);
});

test("long-press shows details without replacing, while a tap replaces", async () => {
  const words = [word("one", "n"), word("two", "n")];
  const ui = await composition(words, { mode: "challenge", grammarCount: 0, drawn: [words[0]] });
  const chip = () => ui.get("word-chips").children[0].children[1].children[0].children[0];
  chip().dispatch("pointerdown", { pointerType: "touch" });
  await ui.flushUsage();
  chip().dispatch("pointerup", { pointerType: "touch" });
  chip().dispatch("click");
  assert.equal(ui.saved().drawn[0].id, "one");
  assert.equal(ui.tooltip.hidden, false);
  chip().dispatch("pointerdown", { pointerType: "touch" });
  chip().dispatch("pointerup", { pointerType: "touch" });
  chip().dispatch("click");
  assert.equal(ui.saved().drawn[0].id, "two");
});
