(function () {
  "use strict";

  const SETTINGS_KEY = "sa.revision.settings";
  const LEVELS = ["N5", "N4", "N3", "N2", "N1"];
  const DATE_RANGES = ["all", "1", "3", "7", "30"];

  const state = {
    words: [],
    weights: {},
    initial: 1.0,
    show: "word",
    guess: "meaning",
    answer: "choices",
    word: null,
    answered: false,
    tips: 0,
    stats: { answered: 0, correct: 0, streak: 0 },
    undo: null,
    token: 0,
    options: [],
    posFilter: null,
    savedTags: [],
    levelRange: null,
    dateRange: "all",
    questionStartedAt: 0,
    answerDuration: 0,
    answerCorrect: false,
  };

  const $ = (id) => document.getElementById(id);

  function readSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
      if (!saved) return;
      if (saved.show === "word" || saved.show === "reading") state.show = saved.show;
      if (saved.guess === "meaning" || saved.guess === "word") state.guess = saved.guess;
      if (saved.answer === "choices" || saved.answer === "typing") state.answer = saved.answer;
      if (DATE_RANGES.includes(saved.dateRange)) state.dateRange = saved.dateRange;
      if (Array.isArray(saved.posTags)) state.savedTags = saved.posTags.filter((tag) => typeof tag === "string");
      if (Array.isArray(saved.levelRange) && saved.levelRange.length === 2
          && saved.levelRange.every((level) => LEVELS.includes(level))) {
        state.levelRange = saved.levelRange.slice().sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b));
      }
    } catch (error) { /* ignore */ }
  }

  function eligibleWords() {
    let firstDate = "";
    let lastDate = "";
    if (state.dateRange !== "all") {
      const today = new Date();
      const formatDate = (date) => [
        String(date.getFullYear()).padStart(4, "0"),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0"),
      ].join("-");
      lastDate = formatDate(today);
      today.setDate(today.getDate() - (Number(state.dateRange) - 1));
      firstDate = formatDate(today);
    }
    return state.words.filter((word) => {
      if (state.posFilter && !state.posFilter.matches(word)) return false;
      if (state.levelRange) {
        const index = LEVELS.indexOf(String(word.jlpt_level || "").trim().toUpperCase());
        if (index < LEVELS.indexOf(state.levelRange[0]) || index > LEVELS.indexOf(state.levelRange[1])) return false;
      }
      if (state.dateRange === "all") return true;
      const added = word.added_on;
      if (typeof added !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(added)) return false;
      const date = new Date(added + "T00:00:00Z");
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === added
        && added >= firstDate && added <= lastDate;
    });
  }

  function isKanaOnly(text) {
    const value = String(text || "").normalize("NFKC").trim();
    return /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(value)
      && /^[\p{Script=Hiragana}\p{Script=Katakana}\p{M}ー・\s]+$/u.test(value);
  }

  function questionWords() {
    return eligibleWords().filter((word) =>
      state.answer !== "choices" || !isKanaOnly(word.word) || (word.meaning || "").trim());
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({
        show: state.show, guess: state.guess, answer: state.answer,
        levelRange: state.levelRange, posTags: state.posFilter ? state.posFilter.tags : state.savedTags,
        dateRange: state.dateRange,
      }));
    } catch (error) { /* ignore */ }
  }

  /* ---- weights ---------------------------------------------------------- */

  function clamp(value) {
    return Math.min(20, Math.max(0.1, value));
  }

  /* Only words the user has answered have a stored weight; the rest use a
     derived default (110% of the average) that is never written to disk. */
  function refreshDefault() {
    const values = Object.values(state.weights);
    const average = values.length ? values.reduce((a, b) => a + b, 0) / values.length : 1.0;
    state.initial = values.length ? clamp(average * 1.1) : 1.0;
  }

  function weightOf(word) {
    return word.id in state.weights ? state.weights[word.id] : state.initial;
  }

  async function loadWeights() {
    state.weights = {};
    try {
      const data = await SA.api("/api/weights");
      for (const [id, value] of Object.entries(data.weights || {})) {
        const number = Number(value);
        if (Number.isFinite(number) && number > 0) state.weights[id] = number;
      }
    } catch (error) {
      SA.toast(SA.t("revision.load_weights_error", { message: error.message }), "error");
    }
    refreshDefault();
  }

  /* ---- question state --------------------------------------------------- */

  function answerField() {
    if (state.answer === "typing") return "reading";
    if (state.word && isKanaOnly(state.word.word)) return "meaning";
    return state.guess === "word" ? "word" : "meaning";
  }

  function expectedValue(word) {
    const field = answerField();
    if (field === "meaning" && isKanaOnly(word.word)) return word.meaning.trim();
    return word[field] || word.word;
  }

  function normalizeKana(text) {
    const folded = String(text).normalize("NFKC").trim();
    let output = "";
    for (const character of folded) {
      const code = character.codePointAt(0);
      output += code >= 0x30a1 && code <= 0x30f6 ? String.fromCodePoint(code - 0x60) : character;
    }
    return output;
  }

  function pickWord() {
    const eligible = questionWords();
    const pool = eligible.filter((word) => !state.word || word.id !== state.word.id);
    const choices = pool.length ? pool : eligible;
    const total = choices.reduce((sum, word) => sum + Math.max(weightOf(word), 0.0001), 0);
    let roll = Math.random() * total;
    for (const word of choices) {
      roll -= Math.max(weightOf(word), 0.0001);
      if (roll <= 0) return word;
    }
    return choices[choices.length - 1];
  }

  function applySettings() {
    for (const button of $("show-group").querySelectorAll("[data-show]")) {
      button.classList.toggle("active", button.dataset.show === state.show);
      button.disabled = state.answer === "typing" || state.guess === "word";
    }
    for (const button of $("guess-group").querySelectorAll("[data-guess]")) {
      button.classList.toggle("active", button.dataset.guess === state.guess);
      button.disabled = state.answer === "typing";
    }
    for (const button of $("answer-group").querySelectorAll("[data-answer]")) {
      button.classList.toggle("active", button.dataset.answer === state.answer);
    }
  }

  function updateStats() {
    const stats = state.stats;
    const accuracy = stats.answered ? Math.floor((stats.correct * 100) / stats.answered) + "%" : "–";
    $("stat-answered").textContent = SA.t("revision.answered", { count: stats.answered });
    $("stat-accuracy").textContent = SA.t("revision.accuracy", { count: accuracy });
    $("stat-streak").textContent = SA.t("revision.streak", { count: stats.streak });
  }

  function updateWeight() {
    if (!state.word) {
      $("quiz-weight").textContent = "";
      return;
    }
    $("quiz-weight").textContent = SA.t("revision.selection_weight", { weight: weightOf(state.word).toFixed(2) });
  }

  function renderPrompt() {
    const word = state.word;
    if (!word) return;
    let text = word.word;
    if (state.answer !== "typing"
        && (state.guess === "word" ? !isKanaOnly(word.word) : state.show === "reading")) {
      text = word.reading || word.word;
    }
    $("quiz-prompt").textContent = text;
    const link = $("quiz-conjugate");
    link.href = SA.conjugationUrl(word);
  }

  function clearAnswers() {
    $("quiz-options").replaceChildren();
    $("quiz-options").hidden = true;
    $("quiz-input-row").hidden = true;
    state.options = [];
    $("quiz-entry").value = "";
    $("quiz-entry").disabled = false;
    $("quiz-check").disabled = false;
  }

  function renderChoices() {
    const word = state.word;
    const field = answerField();
    const kanaMeaning = isKanaOnly(word.word);
    const correctValue = expectedValue(word);
    const options = [correctValue];
    const seen = new Set(options);
    const partOfSpeech = (word.part_of_speech || "").trim().toLowerCase();
    const others = SA.shuffle(eligibleWords()
      .filter((item) => item.id !== word.id
        && partOfSpeech
        && (item.part_of_speech || "").trim().toLowerCase() === partOfSpeech)
      .map((item) => kanaMeaning ? (item.meaning || "").trim() : (item[field] || item.word))
      .filter((value) => value));
    for (const value of others) {
      if (!seen.has(value)) {
        seen.add(value);
        options.push(value);
      }
      if (options.length === 4) break;
    }
    SA.shuffle(options);

    const wrap = $("quiz-options");
    wrap.hidden = false;
    state.options = [];
    options.forEach((value, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "option";
      button.dataset.value = value;
      const key = document.createElement("span");
      key.className = "key";
      key.textContent = String(index + 1);
      const label = document.createElement("span");
      label.textContent = value;
      button.append(key, label);
      button.addEventListener("click", () => answer(value));
      wrap.append(button);
      state.options.push(button);
    });
  }

  function renderTyping() {
    $("quiz-input-row").hidden = false;
    const entry = $("quiz-entry");
    entry.focus();
    window.setTimeout(() => entry.focus(), 30);
  }

  function renderAnswers() {
    clearAnswers();
    if (state.answer === "typing") {
      renderTyping();
    } else {
      renderChoices();
    }
  }

  function renderQuestion() {
    if (!state.word) return;
    state.questionStartedAt = performance.now();
    state.answerDuration = 0;
    state.answerCorrect = false;
    renderPrompt();
    clearAnswers();
    $("quiz-tip").textContent = "";
    const tipButton = $("tip-btn");
    tipButton.disabled = false;
    tipButton.innerHTML = SA.t("revision.tip") + ' <span class="hint">(T)</span>';
    $("quiz-feedback").textContent = "";
    $("quiz-feedback").className = "quiz-feedback";
    $("quiz-actions").hidden = true;
    $("quiz-override").hidden = true;
    for (const button of $("revision-grade").querySelectorAll("[data-rating]")) button.disabled = false;
    renderAnswers();
    updateStats();
    updateWeight();
  }

  function nextQuestion(keepWord) {
    const available = questionWords();
    if (available.length < 2) return;
    state.token += 1;
    if (!keepWord || !state.word || !available.some((word) => word.id === state.word.id)) state.word = pickWord();
    state.answered = false;
    state.tips = 0;
    state.undo = null;
    renderQuestion();
  }

  /* ---- answering -------------------------------------------------------- */

  function meaningVisible() {
    if (!state.word) return false;
    if (state.answered || state.tips >= 2) return true;
    return state.tips >= 1 && (state.answer === "typing" || answerField() === "word");
  }

  function showTip() {
    if (state.answered || state.tips >= 2 || !state.word) return;
    const word = state.word;
    state.tips += 1;
    const typing = state.answer === "typing";
    const guessingWord = answerField() === "word";
    const hint = typing ? "" : "  (T)";
    if (state.tips === 1) {
      let text;
      if (typing) text = word.meaning;
      else if (guessingWord) text = word.meaning;
      else if (state.show === "reading" && !isKanaOnly(word.word)) text = word.word;
      else text = word.reading || word.word;
      $("quiz-tip").textContent = text;
      const next = typing ? "reading" : guessingWord ? "original" : "meaning";
      $("tip-btn").innerHTML = SA.t("revision.more_tip", { value: SA.t("revision." + next) }) + hint;
    } else {
      let extra;
      if (typing) extra = expectedValue(word);
      else if (guessingWord) extra = word.word;
      else extra = word.meaning;
      $("quiz-tip").textContent = $("quiz-tip").textContent + "  =  " + extra;
      $("tip-btn").innerHTML = SA.t("revision.tip") + hint;
      $("tip-btn").disabled = true;
    }
  }

  function markOptions(chosen, correctValue) {
    for (const button of state.options) {
      if (button.dataset.value === correctValue) button.classList.add("correct");
      else if (button.dataset.value === chosen) button.classList.add("wrong");
      button.disabled = true;
    }
  }

  function answer(chosen) {
    if (state.answered || !state.word) return;
    state.answered = true;
    const word = state.word;
    const field = answerField();
    const expected = expectedValue(word);
    const typing = state.answer === "typing";
    let correct;
    if (typing) {
      const typed = normalizeKana(chosen);
      correct = typed === normalizeKana(expected) || typed === normalizeKana(word.word);
    } else {
      correct = chosen === expected;
    }
    const counted = correct && state.tips < 2;

    $("tip-btn").disabled = true;
    $("quiz-feedback").className = "quiz-feedback";
    if (typing) {
      $("quiz-entry").disabled = true;
      $("quiz-check").disabled = true;
      $("quiz-card").focus();
    } else {
      markOptions(chosen, expected);
    }

    const stats = state.stats;
    state.undo = { streak: stats.streak };
    stats.answered += 1;
    stats.correct += counted ? 1 : 0;
    stats.streak = counted ? stats.streak + 1 : 0;
    state.answerCorrect = correct;
    state.answerDuration = Math.max(0, (performance.now() - state.questionStartedAt) / 1000);
    updateStats();

    const reveal = word.word + "（" + word.reading + "） = " + word.meaning;
    if (counted) {
      $("quiz-feedback").textContent = SA.t("revision.correct") + "  " + reveal;
      $("quiz-feedback").className = "quiz-feedback ok";
    } else {
      let prefix = correct ? SA.t("revision.correct_with_tips") + "  " : SA.t("revision.not_quite") + "  ";
      if (typing && !correct) prefix += SA.t("revision.you_typed", { value: chosen }) + "\n";
      $("quiz-feedback").textContent = prefix + reveal;
      $("quiz-feedback").className = "quiz-feedback bad";
    }
    $("quiz-actions").hidden = false;
    $("quiz-override").hidden = !(typing && !correct && state.tips < 2);
  }

  function submitTyped() {
    const entry = $("quiz-entry");
    if (state.answered || entry.disabled) return;
    const value = entry.value.trim();
    if (value) answer(value);
  }

  function override() {
    if (!state.undo || !state.answered || !state.word) return;
    const stats = state.stats;
    const { streak } = state.undo;
    state.undo = null;
    stats.correct += 1;
    stats.streak = streak + 1;
    state.answerCorrect = true;
    updateStats();
    $("quiz-feedback").textContent = SA.t("revision.marked_correct") + "  " + state.word.word + "（" + state.word.reading + "） = " + state.word.meaning;
    $("quiz-feedback").className = "quiz-feedback ok";
  }

  async function gradeReview(rating) {
    if (!state.answered || !state.word) return;
    const wordId = state.word.id;
    const token = state.token;
    const buttons = $("revision-grade").querySelectorAll("[data-rating]");
    for (const button of buttons) button.disabled = true;
    try {
      const data = await SA.api("/api/study/" + encodeURIComponent(wordId) + "/grade", {
        method: "POST",
        body: {
          rating,
          correct: state.answerCorrect,
          duration: state.answerDuration,
        },
      });
      if (data.progress && typeof data.progress.weight === "number") {
        state.weights[wordId] = data.progress.weight;
        refreshDefault();
      }
      if (state.token === token) nextQuestion();
    } catch (error) {
      SA.toast(SA.t("revision.save_result_error", { message: error.message }), "error");
      if (state.token === token) for (const button of buttons) button.disabled = false;
    }
  }

  async function resetWeights() {
    const ok = await SA.confirm({
      title: SA.t("revision.reset_title"),
      message: SA.t("revision.reset_message"),
      confirmText: SA.t("revision.reset_confirm"),
    });
    if (!ok) return;
    try {
      await SA.api("/api/weights", { method: "DELETE" });
    } catch (error) {
      SA.toast(SA.t("revision.reset_error", { message: error.message }), "error");
      return;
    }
    state.weights = {};
    refreshDefault();
    updateWeight();
    SA.toast(SA.t("revision.reset_done"));
  }

  /* ---- wiring ----------------------------------------------------------- */

  $("show-group").addEventListener("click", (event) => {
    const button = event.target.closest("[data-show]");
    if (!button || button.dataset.show === state.show) return;
    state.show = button.dataset.show;
    saveSettings();
    applySettings();
    renderPrompt();
  });

  function retarget() {
    saveSettings();
    applySettings();
    if (updateAvailability()) nextQuestion(Boolean(state.word));
  }

  function renderLevelFilter() {
    $("revision-level-all").hidden = Boolean(state.levelRange);
    $("revision-level-range").hidden = !state.levelRange;
    if (state.levelRange) {
      $("revision-level-from").value = state.levelRange[0];
      $("revision-level-to").value = state.levelRange[1];
    }
  }

  function filterChanged() {
    state.token += 1;
    saveSettings();
    if (updateAvailability()) nextQuestion();
    else state.word = null;
  }

  $("revision-level-all").addEventListener("click", () => {
    state.levelRange = ["N5", "N1"];
    renderLevelFilter();
    filterChanged();
  });
  $("revision-level-reset").addEventListener("click", () => {
    state.levelRange = null;
    renderLevelFilter();
    filterChanged();
  });
  $("revision-date-range").addEventListener("change", (event) => {
    const value = event.target.value;
    if (!DATE_RANGES.includes(value) || value === state.dateRange) return;
    state.dateRange = value;
    filterChanged();
  });
  for (const id of ["revision-level-from", "revision-level-to"]) {
    const select = $(id);
    select.addEventListener("change", () => {
      const range = [$("revision-level-from").value, $("revision-level-to").value];
      if (!range.every((level) => LEVELS.includes(level))) return;
      state.levelRange = range.sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b));
      renderLevelFilter();
      filterChanged();
    });
    select.addEventListener("wheel", (event) => {
      if (!event.deltaY) return;
      event.preventDefault();
      const index = LEVELS.indexOf(select.value);
      const next = Math.max(0, Math.min(LEVELS.length - 1, index + (event.deltaY > 0 ? 1 : -1)));
      if (index >= 0 && next !== index) {
        select.value = LEVELS[next];
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }, { passive: false });
  }

  $("guess-group").addEventListener("click", (event) => {
    const button = event.target.closest("[data-guess]");
    if (!button || button.dataset.guess === state.guess) return;
    state.guess = button.dataset.guess;
    retarget();
  });

  $("answer-group").addEventListener("click", (event) => {
    const button = event.target.closest("[data-answer]");
    if (!button || button.dataset.answer === state.answer) return;
    state.answer = button.dataset.answer;
    retarget();
  });

  $("tip-btn").addEventListener("click", showTip);
  $("quiz-override").addEventListener("click", override);
  $("revision-grade").addEventListener("click", (event) => {
    const button = event.target.closest("[data-rating]");
    if (button) gradeReview(button.dataset.rating);
  });
  $("quiz-check").addEventListener("click", submitTyped);
  $("quiz-entry").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      submitTyped();
    }
  });
  $("reset-weights").addEventListener("click", resetWeights);

  document.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (document.querySelector("dialog[open]") || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target && event.target.tagName === "SELECT") return;
    const key = event.key;
    const entry = $("quiz-entry");
    const inEntry = event.target === entry;

    if (key === "t" || key === "T") {
      if (!inEntry) {
        event.preventDefault();
        showTip();
      }
      return;
    }

    if (!state.answered && !inEntry && /^[1-4]$/.test(key)) {
      const option = state.options[Number(key) - 1];
      if (option) {
        event.preventDefault();
        option.click();
      }
      return;
    }

    if (state.answered && !$("quiz-actions").hidden && /^[1-4]$/.test(key)) {
      const ratings = ["again", "hard", "good", "easy"];
      const button = $("revision-grade").querySelector('[data-rating="' + ratings[Number(key) - 1] + '"]');
      if (button && !button.disabled) {
        event.preventDefault();
        button.click();
      }
    }
  });

  function updateAvailability() {
    $("revision-level-count").textContent = SA.t("revision.matching_words", { count: eligibleWords().length });
    const matches = eligibleWords().length;
    const enough = questionWords().length >= 2;
    $("quiz-card").hidden = !enough;
    $("quiz-foot").hidden = !enough;
    $("revision-empty").hidden = enough;
    const missingMeanings = !enough && matches >= 2;
    $("revision-empty-title").textContent = missingMeanings
      ? SA.t("revision.need_kana_meanings")
      : matches === 0 && state.words.length >= 2 ? SA.t("review.no_matching") : SA.t("revision.need_two");
    $("revision-empty-help").textContent = SA.t(missingMeanings
      ? "revision.need_kana_meanings_help" : "revision.need_two_help");
    return enough;
  }

  async function init() {
    readSettings();
    applySettings();
    renderLevelFilter();
    $("revision-date-range").value = state.dateRange;
    state.posFilter = SATagFilter($("revision-pos-filter"), () => {
      filterChanged();
    }, state.savedTags);
    try {
      const data = await SA.api("/api/words");
      state.words = data.words;
      state.posFilter.setOptions(state.words);
    } catch (error) {
      SA.toast(error.message, "error");
    }
    const hasEnoughWords = updateAvailability();
    await loadWeights();
    if (!hasEnoughWords) return;
    nextQuestion();
  }

  SA.ready.then(init);
})();
