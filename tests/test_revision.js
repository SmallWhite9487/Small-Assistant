const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = (name) => readFileSync(path.join(__dirname, "..", "static", "js", name), "utf8");

class Element {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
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
  dispatchEvent(event) {
    event.target = this;
    if (this.listeners[event.type]) this.listeners[event.type](event);
  }
  replaceChildren(...children) { this.children = children; }
  append(...children) { this.children.push(...children); }
  querySelectorAll() { return this.buttons || []; }
  querySelector() { return null; }
  setAttribute() {}
  focus() {}
  closest() { return this; }
  contains() { return false; }
}

async function quiz(words, storage = new Map(), apiExtra, DateClass = Date, language = "en") {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  for (const [id, key, values] of [
    ["show-group", "show", ["word", "reading"]],
    ["guess-group", "guess", ["meaning", "word"]],
    ["answer-group", "answer", ["choices", "typing"]],
    ["revision-grade", "rating", ["again", "hard", "good", "easy"]],
  ]) {
    get(id).buttons = values.map((value) => {
      const button = new Element("button");
      button.dataset[key] = value;
      return button;
    });
  }
  const random = Object.create(Math);
  random.random = () => 0;
  const context = {
    document: {
      getElementById: get,
      createElement: (tag) => new Element(tag),
      addEventListener() {},
      querySelector: () => null,
    },
    window: { setTimeout: (callback) => callback() },
    localStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
    },
    Event: class { constructor(type) { this.type = type; } },
    performance: { now: () => 0 },
    Math: random,
    Date: DateClass,
    SA: {
      ready: Promise.resolve(),
      language: () => language,
      api: async (url, options) => {
        if (url === "/api/words") return { words };
        if (url === "/api/weights") return { weights: {} };
        if (apiExtra) return apiExtra(url, options);
        throw new Error("Unexpected request " + url);
      },
      shuffle: (values) => values,
      t: (key, values) => key + (values ? " " + JSON.stringify(values) : ""),
      conjugationUrl: () => "#",
      toast: (message) => { throw new Error(message); },
    },
  };
  context.window.SA = context.SA;
  const shuffle = context.SA.shuffle;
  vm.runInNewContext(source("study_helpers.js"), context);
  context.SA.shuffle = shuffle;
  vm.runInNewContext(source("tag_filter.js"), context);
  context.SATagFilter = context.window.SATagFilter;
  vm.runInNewContext(source("revision.js"), context);
  await new Promise((resolve) => setImmediate(resolve));
  const click = (id) => get(id).dispatchEvent({ type: "click" });
  const change = (id, value) => {
    get(id).value = value;
    get(id).dispatchEvent({ type: "change" });
  };
  return { get, click, change, storage };
}

const words = [
  { id: "1", word: "猫", reading: "ねこ", meaning: "cat", part_of_speech: "n", jlpt_level: "N5" },
  { id: "2", word: "犬", reading: "いぬ", meaning: "dog", part_of_speech: "n", jlpt_level: "N4" },
  { id: "3", word: "鳥", reading: "とり", meaning: "bird", part_of_speech: "n", jlpt_level: "N3" },
  { id: "4", word: "書く", reading: "かく", meaning: "write", part_of_speech: "v", jlpt_level: "N3" },
  { id: "5", word: "海", reading: "うみ", meaning: "sea", part_of_speech: "n", jlpt_level: "" },
];

test("range, wheel, reversed endpoints, unknown levels and saved filters", async () => {
  const ui = await quiz(words);
  assert.match(ui.get("revision-level-count").textContent, /"count":5/);
  ui.click("revision-level-all");
  assert.equal(ui.get("revision-level-all").hidden, true);
  assert.match(ui.get("revision-level-count").textContent, /"count":4/);
  let prevented = false;
  ui.get("revision-level-from").dispatchEvent({ type: "wheel", deltaY: 1, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(ui.get("revision-level-from").value, "N4");
  ui.change("revision-level-to", "N5");
  assert.equal(ui.get("revision-level-from").value, "N5");
  assert.equal(ui.get("revision-level-to").value, "N4");
  assert.match(ui.get("revision-level-count").textContent, /"count":2/);
  assert.equal(ui.get("quiz-card").hidden, false);
  ui.change("revision-level-from", "N4");
  assert.match(ui.get("revision-level-count").textContent, /"count":1/);
  assert.equal(ui.get("revision-empty").hidden, false);

  const reload = await quiz(words, ui.storage);
  assert.equal(reload.get("revision-level-from").value, "N4");
  assert.equal(reload.get("revision-level-to").value, "N4");
  reload.click("revision-level-reset");
  assert.match(reload.get("revision-level-count").textContent, /"count":5/);
});

test("part-of-speech and level filters intersect and both survive reload", async () => {
  const ui = await quiz(words);
  ui.click("revision-level-all");
  ui.change("revision-level-from", "N3");
  ui.change("revision-level-to", "N3");
  const filter = ui.get("revision-pos-filter");
  filter.children[2].dispatchEvent({ type: "click" });
  filter.children[3].children.find((option) => option.textContent === "#.v").dispatchEvent({ type: "click" });
  assert.match(ui.get("revision-level-count").textContent, /"count":1/);
  assert.equal(ui.get("revision-empty").hidden, false);
  const reload = await quiz(words, ui.storage);
  assert.match(reload.get("revision-level-count").textContent, /"count":1/);
  assert.equal(reload.get("revision-pos-filter").children[1].children[0].textContent, "#.v ×");
  reload.click("revision-level-reset");
  assert.match(reload.get("revision-level-count").textContent, /"count":1/);
});

test("a pending grade cannot replace the question after a filter change", async () => {
  let resolveGrade;
  const ui = await quiz(words, new Map(), () => new Promise((resolve) => { resolveGrade = resolve; }));
  ui.get("quiz-options").children[0].dispatchEvent({ type: "click" });
  const grade = ui.get("revision-grade").buttons[0];
  ui.get("revision-grade").listeners.click({ target: grade });
  ui.click("revision-level-all");
  ui.change("revision-level-from", "N3");
  ui.change("revision-level-to", "N3");
  const prompt = ui.get("quiz-prompt").textContent;
  resolveGrade({ progress: { weight: 1.5 } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.get("quiz-prompt").textContent, prompt);
});

test("date filters use inclusive local calendar days, reject invalid dates, and persist", async () => {
  class FixedDate extends Date {
    constructor(...args) {
      if (args.length) super(...args);
      else super(2024, 2, 1, 12);
    }
  }
  const dates = ["2024-03-01", "2024-02-29", "2024-02-28", "2024-02-24", "2024-02-01",
    "2024-01-31", "2024-03-02", "2024-02-30", ""];
  const dated = dates.map((added_on, index) => ({
    id: String(index), word: "word" + index, reading: "reading" + index, meaning: "meaning" + index,
    part_of_speech: index === 2 ? "v" : "n", jlpt_level: index < 2 ? "N5" : "N4", added_on,
  }));
  const ui = await quiz(dated, new Map(), undefined, FixedDate);
  assert.equal(ui.get("revision-date-range").value, "all");
  assert.match(ui.get("revision-level-count").textContent, /"count":9/);
  for (const [range, count] of [["1", 1], ["3", 3], ["7", 4], ["30", 5]]) {
    ui.change("revision-date-range", range);
    assert.match(ui.get("revision-level-count").textContent, new RegExp('"count":' + count));
  }
  ui.change("revision-date-range", "3");
  assert.ok(ui.get("quiz-options").children.every((button) => ["meaning0", "meaning1", "meaning2"].includes(button.dataset.value)));
  ui.click("revision-level-all");
  ui.change("revision-level-to", "N5");
  assert.match(ui.get("revision-level-count").textContent, /"count":2/);
  const filter = ui.get("revision-pos-filter");
  filter.children[2].dispatchEvent({ type: "click" });
  filter.children[3].children.find((option) => option.textContent === "#.n").dispatchEvent({ type: "click" });
  const reload = await quiz(dated, ui.storage, undefined, FixedDate);
  assert.equal(reload.get("revision-date-range").value, "3");
  assert.match(reload.get("revision-level-count").textContent, /"count":2/);
  reload.change("revision-date-range", "all");
  reload.click("revision-level-reset");
  assert.match(reload.get("revision-level-count").textContent, /"count":8/);
});

test("date filters cross the year boundary", async () => {
  class NewYearDate extends Date {
    constructor(...args) {
      if (args.length) super(...args);
      else super(2025, 0, 1, 12);
    }
  }
  const dated = ["2025-01-01", "2024-12-30", "2024-12-29"].map((added_on, index) => ({
    id: String(index), word: "word" + index, reading: "reading" + index,
    meaning: "meaning" + index, part_of_speech: "n", jlpt_level: "N5", added_on,
  }));
  const ui = await quiz(dated, new Map(), undefined, NewYearDate);
  ui.change("revision-date-range", "3");
  assert.match(ui.get("revision-level-count").textContent, /"count":2/);
});

const localizedWords = words.slice(0, 3).map((word, index) => ({
  ...word,
  meanings: { "zh-tw": ["貓", "狗", "鳥"][index], "zh-cn": ["猫", "狗", "鸟"][index],
    "en-us": ["cat", "dog", "bird"][index], ko: ["고양이", "개", "새"][index],
    jp: ["ネコ科の動物", "イヌ科の動物", "羽のある動物"][index] },
}));

test("choices, both hints and feedback use the selected language", async () => {
  for (const [language, key] of [["en", "en-us"], ["zh-TW", "zh-tw"], ["zh-CN", "zh-cn"], ["ko", "ko"], ["ja", "jp"]]) {
    const ui = await quiz(localizedWords, new Map(), undefined, Date, language);
    const expected = localizedWords[0].meanings[key];
    assert.deepEqual(ui.get("quiz-options").children.map((button) => button.dataset.value),
      localizedWords.map((word) => word.meanings[key]));
    ui.click("tip-btn");
    ui.click("tip-btn");
    assert.ok(ui.get("quiz-tip").textContent.endsWith(expected));
    ui.get("quiz-options").children[0].dispatchEvent({ type: "click" });
    assert.ok(ui.get("quiz-feedback").textContent.endsWith(expected));

    const storage = new Map([["sa.revision.settings", JSON.stringify({ answer: "typing" })]]);
    const typed = await quiz(localizedWords, storage, undefined, Date, language);
    typed.click("tip-btn");
    assert.equal(typed.get("quiz-tip").textContent, expected);
    typed.get("quiz-entry").value = "wrong";
    typed.click("quiz-check");
    typed.click("quiz-override");
    assert.ok(typed.get("quiz-feedback").textContent.endsWith(expected));

    const guessing = await quiz(localizedWords,
      new Map([["sa.revision.settings", JSON.stringify({ guess: "word" })]]), undefined, Date, language);
    guessing.click("tip-btn");
    assert.equal(guessing.get("quiz-tip").textContent, expected);
  }
});

test("kana-only questions use localized meanings and untranslated distractors are excluded", async () => {
  const kana = localizedWords.map((word) => ({ ...word, word: word.reading }));
  const untranslated = { ...words[4], meaning: "", meanings: {} };
  const ui = await quiz([...kana, untranslated],
    new Map([["sa.revision.settings", JSON.stringify({ guess: "word" })]]), undefined, Date, "zh-CN");
  assert.deepEqual(ui.get("quiz-options").children.map((button) => button.dataset.value), ["猫", "狗", "鸟"]);
  const empty = await quiz([untranslated, { ...untranslated, id: "missing" }], new Map(), undefined, Date, "ko");
  assert.equal(empty.get("quiz-card").hidden, true);
  assert.equal(empty.get("revision-empty-title").textContent, "revision.need_kana_meanings");
});
