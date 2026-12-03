(function () {
  "use strict";

  const RULES = {
    te: [
      ["u", 1, "う・つ・る → って"],
      ["m", 1, "む・ぶ・ぬ → んで"],
      ["k", 1, "く → いて"],
      ["g", 1, "ぐ → いで"],
      ["s", 1, "す → して"],
      ["iku", 1, "行く（いく） → 行って（いって）"],
      ["ichidan", 2, "る → て"],
      ["suru", 3, "する → して"],
      ["kuru", 3, "来る（くる） → 来て（きて）"],
      ["i", "i", "い → くて"],
      ["ii", "i", "いい → よくて"],
      ["na", "na", "だ → で"],
    ],
    ta: [
      ["u", 1, "う・つ・る → った"],
      ["m", 1, "む・ぶ・ぬ → んだ"],
      ["k", 1, "く → いた"],
      ["g", 1, "ぐ → いだ"],
      ["s", 1, "す → した"],
      ["iku", 1, "行く（いく） → 行った（いった）"],
      ["ichidan", 2, "る → た"],
      ["suru", 3, "する → した"],
      ["kuru", 3, "来る（くる） → 来た（きた）"],
      ["i", "i", "い → かった"],
      ["ii", "i", "いい → よかった"],
      ["na", "na", "だ → だった"],
    ],
    dictionary: [
      ["godan", 1, "…います → …う／…きます → …く／…ぎます → …ぐ／…します → …す／…ちます → …つ／…にます → …ぬ／…びます → …ぶ／…みます → …む／…ります → …る"],
      ["ichidan", 2, "ます → る"],
      ["suru", 3, "します → する"],
      ["kuru", 3, "来ます（きます） → 来る（くる）"],
      ["i", "i", "いです → い"],
      ["na", "na", "です → だ"],
    ],
    nai: [
      ["a", 1, "く→か／ぐ→が／す→さ／つ→た／ぬ→な／ぶ→ば／む→ま／る→ら ＋ ない"],
      ["u", 1, "う → わない"],
      ["aru", 1, "ある → ない"],
      ["ichidan", 2, "る → ない"],
      ["suru", 3, "する → しない"],
      ["kuru", 3, "来る（くる） → 来ない（こない）"],
      ["i", "i", "い → くない"],
      ["ii", "i", "いい → よくない"],
      ["na", "na", "だ → じゃない／ではない"],
    ],
  };
  RULES.past_polite = [
    ["past_1", 1, "ます → ました"], ["past_2", 2, "ます → ました"],
    ["past_3", 3, "ます → ました"], ["past_i", "i", "た形 ＋ です（い → かったです）"],
    ["past_na", "na", "です → でした"],
  ];
  RULES.obligation = RULES.nai.map(([id, group, rule]) => [
    id, group, id === "na" ? "だ → でなければなりません" : rule + "；ない → なければなりません",
  ]);
  RULES.permission = RULES.te.map(([id, group, rule]) => [id, group, rule + " ＋ もいいです"]);
  const PLAIN_RULES = [
    [1, ["ます → 辞書形", "ません → ない形", "ました → た形", "ませんでした → なかった（ない形の い → かった）"]],
    [2, ["ます → る", "ません → ない", "ました → た", "ませんでした → なかった"]],
    [3, ["します→する／来ます→来る", "しません→しない／来ません→来ない", "しました→した／来ました→来た", "しませんでした→しなかった／来ませんでした→来なかった"]],
    ["i", ["です を取る", "くないです → くない", "かったです → かった", "くなかったです → くなかった"]],
    ["na", ["です → だ", "ではありません → じゃない／ではない", "でした → だった", "ではありませんでした → じゃなかった／ではなかった"]],
  ];
  const PLAIN_TARGETS = ["dictionary", "nai", "ta", "past_negative"];
  RULES.plain = PLAIN_RULES.flatMap(([group, rules]) => rules.map((rule, index) => [
    PLAIN_TARGETS[index] + "_" + group, group, rule,
  ]));
  const ANSWER_FORMS = ["dictionary", "polite", "te", "ta", "nai", "past_polite", "past_negative", "obligation", "permission"];
  const mapPair = (pair, transform) => pair.split("|").map(transform).join("|");
  function prepareItem(item) {
    const na = item.group === "na";
    const verb = item.kind === "verb";
    const pastNegative = (value) => value.replace(/ない$/, "なかった");
    const nominal = (ending) => mapPair(item.dictionary, (value) => value.slice(0, -1) + ending);
    return {
      ...item,
      past_polite: verb ? mapPair(item.polite, (value) => value.replace(/ます$/, "ました"))
        : na ? nominal("でした") : mapPair(item.ta, (value) => value + "です"),
      past_negative: mapPair(item.nai, pastNegative),
      obligation: na ? nominal("でなければなりません")
        : mapPair(item.nai, (value) => value.replace(/ない$/, "なければなりません")),
      permission: mapPair(item.te, (value) => value + "もいいです"),
      polite_negative: verb ? mapPair(item.polite, (value) => value.replace(/ます$/, "ません"))
        : na ? nominal("ではありません") : mapPair(item.nai, (value) => value + "です"),
      polite_past_negative: verb ? mapPair(item.polite, (value) => value.replace(/ます$/, "ませんでした"))
        : na ? nominal("ではありませんでした") : mapPair(item.nai, (value) => pastNegative(value) + "です"),
      rules: {
        ...item.rules, past_polite: "past_" + item.group,
        obligation: item.rules.nai, permission: item.rules.te,
      },
      aliases: {
        ...item.aliases,
        past_negative: (item.aliases.nai || []).map(pastNegative),
        obligation: na ? ["じゃなければなりません", "ではなければなりません"]
          .flatMap((ending) => nominal(ending).split("|")) : [],
      },
    };
  }
  const plainSource = (item, target) => item[{
    dictionary: "polite", nai: "polite_negative", ta: "past_polite", past_negative: "polite_past_negative",
  }[target]];
  const spelling = (pair) => pair.split("|")[0];
  const reading = (pair) => pair.split("|").at(-1);
  function normalize(value) {
    return Array.from(value.normalize("NFKC").replace(/\s+/g, ""), (character) => {
      const code = character.codePointAt(0);
      return code >= 0x30a1 && code <= 0x30f6 ? String.fromCodePoint(code - 0x60) : character;
    }).join("");
  }
  function ruleFor(verb, form, target = form) {
    const id = form === "plain" ? target + "_" + verb.group : verb.rules[form];
    return RULES[form].find(([key]) => key === id);
  }

  function acceptedAnswers(item, form) {
    return [...item[form].split("|"), ...(item.aliases[form] || [])];
  }

  function choicesFor(item, form) {
    let candidates;
    if (["obligation", "permission", "past_negative"].includes(form)) {
      const source = form === "permission" ? "te" : "nai";
      candidates = choicesFor(item, source).map((value) => form === "permission" ? value + "もいいです"
        : value.replace(/ない$/, form === "obligation" ? "なければなりません" : "なかった"));
    }
    const base = spelling(item.dictionary);
    let stem = base.slice(0, -1);
    let endings;
    if (candidates) {
      endings = [];
    } else if (form === "past_polite") {
      if (item.group === "i") endings = ["かったです", "いでした", "くでした", "いかったです", "かったでした"];
      else if (item.group === "na") endings = ["でした", "だったです", "くでした", "いでした", "だでした"];
      else {
        stem = spelling(item.polite).slice(0, -2);
        endings = ["ました", "みした", "まった", "ましだ", "ましたです"];
      }
    } else if (form === "dictionary") {
      if (item.group === "i") endings = ["いい", "くい", "かい", "しい"];
      else if (item.group === "na") endings = ["なだ", "いだ", "るだ", "くだ"];
      else {
        stem = spelling(item.polite).slice(0, -2);
        endings = ["る", "う", "く", "す", "つ", "ぐ", "ぬ", "ぶ", "む"];
      }
    } else if (item.group === "i") {
      endings = {
        te: ["くて", "いて", "って", "で", "いくて"],
        ta: ["かった", "いた", "った", "だ", "くた"],
        nai: ["くない", "いない", "らない", "わない", "かない"],
      }[form];
    } else if (item.group === "na") {
      endings = {
        te: ["くて", "って", "いて", "だて"],
        ta: ["かった", "った", "いた", "だた"],
        nai: ["くない", "ない", "だない", "なない", "ではない", "じゃない"],
      }[form];
    } else {
      endings = {
        te: ["んで", "いて", "って", "て"],
        ta: ["んだ", "いた", "った", "た"],
        nai: ["わない", "かない", "がない", "さない", "たない", "なない", "ばない", "まない", "らない", "いない"],
      }[form];
    }
    const valid = new Set(ANSWER_FORMS
      .flatMap((key) => acceptedAnswers(item, key)).map(normalize));
    const wrong = [...new Set(candidates || endings.map((ending) => stem + ending))]
      .filter((value) => !valid.has(normalize(value)));
    return SA.shuffle([spelling(item[form]), ...SA.shuffle(wrong).slice(0, 3)]);
  }

  function initCard(card, items) {
    const form = card.dataset.form;
    const get = (role) => card.querySelector('[data-role="' + role + '"]');
    const action = (name) => card.querySelector('[data-action="' + name + '"]');
    const state = { kind: "all", mode: "choices", deck: [], targets: [], target: form, verb: null, answered: false, total: 0, correct: 0 };
    const pool = () => items.filter((item) => state.kind === "all" || item.kind === state.kind);
    const groupLabel = (group) => SA.t("verb_quiz.group_" + group);
    const score = () => { get("score").textContent = SA.t("counter_quiz.score", state); };
    function renderRules() {
      get("rules").replaceChildren();
      const available = pool();
      const groups = new Map();
      for (const [id, group, rule] of RULES[form]) {
        const kind = typeof group === "number" ? "verb" : "adjective";
        if (state.kind !== "all" && state.kind !== kind) continue;
        const row = document.createElement("tr");
        row.dataset.rule = id;
        row.className = "verb-rule-group-" + group;
        if (groups.has(group)) {
          groups.get(group).rowSpan += 1;
        } else {
          const heading = document.createElement("th");
          heading.scope = "row";
          heading.rowSpan = 1;
          heading.textContent = groupLabel(group);
          groups.set(group, heading);
          row.append(heading);
        }
        const target = form === "plain" ? id.slice(0, id.lastIndexOf("_")) : form;
        const item = available.find((entry) => form === "plain" ? entry.group === group : entry.rules[form] === id);
        const example = item
          ? spelling(form === "plain" ? plainSource(item, target) : form === "dictionary" ? item.polite : item.dictionary)
            + " → " + spelling(item[target])
          : SA.t("verb_quiz.no_example");
        for (const text of [rule, example]) {
          const cell = document.createElement("td");
          cell.textContent = text;
          row.append(cell);
        }
        get("rules").append(row);
      }
      action("start").disabled = available.length === 0;
      get("availability").hidden = available.length > 0;
      get("availability").textContent = available.length ? "" : SA.t("verb_quiz.no_items");
    }

    function next() {
      if (!state.deck.length) {
        state.deck = SA.shuffle(pool());
        if (state.deck.length > 1 && state.deck.at(-1) === state.verb) state.deck.unshift(state.deck.pop());
      }
      state.verb = state.deck.pop();
      state.answered = false;
      const verb = state.verb;
      if (form === "plain") {
        if (!state.targets.length) state.targets = SA.shuffle(PLAIN_TARGETS.slice());
        state.target = state.targets.pop();
      }
      const target = state.target;
      const source = form === "plain" ? plainSource(verb, target) : form === "dictionary" ? verb.polite : verb.dictionary;
      get("question").hidden = false;
      get("question-label").textContent = SA.t("verb_quiz.question", {
        form: SA.t("verb_quiz." + (form === "plain" ? "plain_" + target : "form_" + form)),
      });
      get("prompt").replaceChildren();
      const word = document.createElement("span");
      word.textContent = spelling(source);
      const kana = document.createElement("small");
      kana.textContent = reading(source) === spelling(source) ? "" : reading(source);
      get("prompt").append(word, kana);
      get("group").textContent = groupLabel(verb.group);
      get("options").replaceChildren();
      get("options").hidden = state.mode !== "choices";
      get("input-row").hidden = state.mode !== "typing";
      get("entry").value = "";
      get("entry").disabled = false;
      action("check").disabled = false;
      action("next").hidden = true;
      action("reveal").hidden = false;
      get("feedback").textContent = "";
      get("feedback").className = "quiz-feedback";
      get("explanation").hidden = true;
      for (const row of get("rules").children) row.classList.remove("active-rule");
      for (const value of choicesFor(verb, target)) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "option";
        button.dataset.answer = value;
        button.textContent = value;
        get("options").append(button);
      }
      if (state.mode === "typing") get("entry").focus();
    }

    function submit(value, reveal = false) {
      if (!state.verb || state.answered) return;
      if (!reveal && !normalize(value)) {
        get("feedback").textContent = SA.t("verb_quiz.empty");
        get("entry").focus();
        return;
      }
      const answer = state.verb[state.target];
      const accepted = form === "plain" && state.target === "dictionary" && state.verb.group === "na"
        ? answer.split("|") : acceptedAnswers(state.verb, state.target);
      const correct = !reveal && accepted.some((candidate) => normalize(candidate) === normalize(value));
      state.answered = true;
      state.total += 1;
      if (correct) state.correct += 1;
      score();
      const display = spelling(answer) === reading(answer) ? spelling(answer) : spelling(answer) + "（" + reading(answer) + "）";
      get("feedback").textContent = SA.t("verb_quiz." + (reveal ? "revealed" : correct ? "correct" : "incorrect"), { answer: display });
      get("feedback").className = "quiz-feedback " + (correct ? "ok" : "bad");
      const rule = ruleFor(state.verb, form, state.target);
      get("explanation").textContent = groupLabel(rule[1]) + "："
        + rule[2] + "\n" + SA.t("verb_quiz.note_" + (["iku", "aru", "kuru", "ii", "na"].includes(rule[0]) ? rule[0] : "replace"));
      get("explanation").hidden = false;
      for (const row of get("rules").children) row.classList.toggle("active-rule", row.dataset.rule === rule[0]);
      for (const button of get("options").children) {
        button.disabled = true;
        if (button.dataset.answer === spelling(answer)) button.classList.add("correct");
        else if (button.dataset.answer === value) button.classList.add("wrong");
      }
      get("entry").disabled = true;
      action("check").disabled = true;
      action("reveal").hidden = true;
      action("next").hidden = false;
    }

    card.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button || button.disabled) return;
      if (button.dataset.mode && !state.verb) {
        state.mode = button.dataset.mode;
        for (const mode of card.querySelectorAll("[data-mode]")) {
          mode.classList.toggle("active", mode === button);
          mode.setAttribute("aria-pressed", String(mode === button));
        }
      } else if (button.dataset.kind && !state.verb && state.kind !== button.dataset.kind) {
        state.kind = button.dataset.kind;
        for (const kind of card.querySelectorAll("[data-kind]")) {
          kind.classList.toggle("active", kind === button);
          kind.setAttribute("aria-pressed", String(kind === button));
        }
        state.total = 0;
        state.correct = 0;
        state.deck = [];
        state.targets = [];
        score();
        renderRules();
      } else if (button.dataset.answer) {
        submit(button.dataset.answer);
      } else if (button.dataset.action === "start") {
        state.total = 0;
        state.correct = 0;
        state.deck = [];
        state.targets = [];
        get("start").hidden = true;
        action("stop").hidden = false;
        for (const setting of card.querySelectorAll("[data-mode], [data-kind]")) setting.disabled = true;
        score();
        next();
      } else if (button.dataset.action === "stop") {
        state.verb = null;
        get("question").hidden = true;
        get("start").hidden = false;
        action("stop").hidden = true;
        for (const setting of card.querySelectorAll("[data-mode], [data-kind]")) setting.disabled = false;
      } else if (button.dataset.action === "next") {
        if (state.answered) next();
      } else if (button.dataset.action === "check") {
        submit(get("entry").value);
      } else if (button.dataset.action === "reveal") {
        submit("", true);
      }
    });
    get("entry").addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        submit(get("entry").value);
      }
    });
    score();
    renderRules();
  }

  SA.ready.then(() => {
    const sourceWrap = document.getElementById("verb-quiz-source-wrap");
    const status = document.getElementById("verb-quiz-source");
    const retry = document.getElementById("verb-quiz-retry");
    async function load() {
      sourceWrap.hidden = false;
      retry.hidden = true;
      status.hidden = false;
      status.textContent = SA.t("verb_quiz.loading");
      let data;
      try {
        data = await SA.api("/api/conjugation/quiz");
      } catch (error) {
        status.textContent = SA.t("verb_quiz.load_failed", { message: error.message });
        retry.hidden = false;
        return;
      }
      const items = data.items.map(prepareItem);
      document.querySelectorAll(".verb-quiz").forEach((card) => initCard(card, items));
      status.textContent = "";
      status.hidden = true;
      sourceWrap.hidden = true;
    }
    retry.addEventListener("click", load);
    load();
  });
})();
