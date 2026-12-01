const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "..", "static", "js", "revision.js"), "utf8");

class Element {
  constructor() {
    this.dataset = {};
    this.children = [];
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.textContent = "";
    this.classList = { toggle() {}, add() {} };
  }
  addEventListener(type, handler) { this.listeners[type] = handler; }
  replaceChildren(...children) { this.children = children; }
  append(...children) { this.children.push(...children); }
  querySelectorAll() { return this.buttons || []; }
  focus() {}
  click() { if (this.listeners.click) this.listeners.click({ target: this }); }
  closest() { return this; }
}

function item(id, word, reading, meaning) {
  return { id, word, reading, meaning, part_of_speech: "n" };
}

async function quiz(words, settings) {
  const elements = new Map();
  function get(id) {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  }
  for (const [id, key, values] of [
    ["show-group", "show", ["word", "reading"]],
    ["guess-group", "guess", ["meaning", "word"]],
    ["answer-group", "answer", ["choices", "typing"]],
    ["revision-grade", "rating", ["again", "hard", "good", "easy"]],
  ]) {
    get(id).buttons = values.map((value) => {
      const button = new Element();
      button.dataset[key] = value;
      return button;
    });
  }
  const random = Object.create(Math);
  random.random = () => 0;
  const context = {
    document: {
      getElementById: get,
      createElement: () => new Element(),
      addEventListener() {},
      querySelector: () => null,
    },
    window: { setTimeout: (callback) => callback() },
    localStorage: { getItem: () => JSON.stringify(settings), setItem() {} },
    performance: { now: () => 0 },
    Math: random,
    SATagFilter: () => ({ matches: () => true, setOptions() {} }),
    SA: {
      ready: Promise.resolve(),
      api: async (url) => url === "/api/words" ? { words } : { weights: {} },
      shuffle: (values) => values,
      t: (key) => key,
      conjugationUrl: () => "#",
      toast: (message) => { throw new Error(message); },
    },
  };
  vm.runInNewContext(source, context);
  await new Promise((resolve) => setImmediate(resolve));
  return get;
}

test("kana-only choice questions use meanings and do not reveal the answer in the first hint", async () => {
  for (const text of ["たべもの", "コーヒー", "ｺｰﾋｰ", "スーパー・マーケット", "ひらがなカタカナ", "ゔ"]) {
    const get = await quiz([
      item("1", text, text, "correct meaning"),
      item("2", "犬", "いぬ", "dog"),
      item("3", "猫", "ねこ", ""),
      item("4", "魚", "さかな", "fish"),
    ], { show: "reading", guess: "word", answer: "choices" });
    const options = get("quiz-options").children.map((button) => button.dataset.value);
    assert.deepEqual(options, ["correct meaning", "dog", "fish"]);
    assert.equal(get("quiz-prompt").textContent, text);
    get("tip-btn").click();
    assert.notEqual(get("quiz-tip").textContent, "correct meaning");
    get("quiz-options").children[0].click();
    assert.match(get("quiz-feedback").textContent, /revision\.correct/);
  }
});

test("mixed kanji words retain word choices, and typing mode retains reading answers", async () => {
  const words = [item("1", "食べる", "たべる", "eat"), item("2", "走る", "はしる", "run")];
  const get = await quiz(words, { show: "word", guess: "word", answer: "choices" });
  assert.equal(get("quiz-prompt").textContent, "たべる");
  assert.deepEqual(get("quiz-options").children.map((button) => button.dataset.value), ["食べる", "走る"]);
  const mixed = await quiz([item("1", "コーヒー2", "こーひー", "coffee"), words[1]], { guess: "word", answer: "choices" });
  assert.deepEqual(mixed("quiz-options").children.map((button) => button.dataset.value), ["コーヒー2", "走る"]);
  const typing = await quiz([item("1", "カナ", "かな", "kana"), words[1]], { answer: "typing" });
  assert.equal(typing("quiz-input-row").hidden, false);
  typing("quiz-entry").value = "かな";
  typing("quiz-check").click();
  assert.match(typing("quiz-feedback").textContent, /revision\.correct/);
});

test("kana entries without meanings are skipped and typing remains available", async () => {
  const words = [item("1", "かな", "かな", ""), item("2", "カナ", "かな", "kana")];
  const get = await quiz(words, { guess: "word", answer: "choices" });
  assert.equal(get("quiz-card").hidden, true);
  assert.equal(get("revision-empty-title").textContent, "revision.need_kana_meanings");
  get("answer-group").listeners.click({ target: get("answer-group").buttons[1] });
  assert.equal(get("quiz-card").hidden, false);
  assert.equal(get("quiz-input-row").hidden, false);
  const available = await quiz([...words, item("3", "猫", "ねこ", "cat")], { guess: "word", answer: "choices" });
  assert.notEqual(available("quiz-prompt").textContent, "かな");
});
