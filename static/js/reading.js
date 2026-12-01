(function () {
  "use strict";

  const LEVELS = ["N5", "N4", "N3", "N2", "N1"];
  const COUNTS = { N5: 5, N4: 10, N3: 15, N2: 20, N1: 25 };
  const $ = (id) => document.getElementById(id);
  const state = {
    preview: null, previewRevision: 0, history: [], current: null, answers: [],
    busy: false, optionOrders: [], previousOrders: new Map(),
  };

  function status(message, error) {
    $("reading-status").textContent = message || "";
    $("reading-status").className = "comp-status" + (error ? " error" : "");
  }

  function settings() {
    const inputs = ["reading-word-count", "reading-grammar-count", "reading-question-count"].map($);
    if (inputs.some((input) => !input.value || !input.checkValidity())) return null;
    return {
      level: $("reading-level").value,
      word_count: Number(inputs[0].value), grammar_count: Number(inputs[1].value),
      question_count: Number(inputs[2].value), topic: $("reading-topic").value.trim(),
      adjust: $("reading-adjust").checked, provider: "online", language: SA.language(),
    };
  }

  function setBusy(busy) {
    state.busy = busy;
    for (const id of ["reading-level", "reading-word-count", "reading-grammar-count",
      "reading-question-count", "reading-topic", "reading-adjust"]) $(id).disabled = busy;
    $("reading-draw").disabled = busy || !state.preview || !state.preview.words.possible || !state.preview.grammar.possible;
    for (const id of ["reading-generate", "reading-submit", "reading-retake", "reading-filter"]) $(id).disabled = busy;
    for (const button of $("reading-history").querySelectorAll("button")) button.disabled = busy;
    for (const input of $("reading-questions").querySelectorAll("input")) input.disabled = busy || Boolean(state.current && state.current.finished);
  }

  function renderPreview(data) {
    const wrap = $("reading-preview");
    wrap.replaceChildren();
    for (const [key, label] of [["words", "reading.words"], ["grammar", "reading.grammar"]]) {
      const plan = data[key];
      const row = document.createElement("div");
      row.className = "reading-preview-row" + (Object.values(plan.shortage).some(Boolean) ? " short" : "");
      const heading = document.createElement("strong");
      heading.textContent = SA.t(label) + (plan.adjusted ? " · " + SA.t("reading.adjusted") : "");
      const details = LEVELS.filter((level) => plan.requested[level] || plan.actual[level])
        .map((level) => SA.t("reading.quota", {
          level, requested: plan.requested[level], actual: plan.actual[level], available: plan.available[level],
        }));
      const text = document.createElement("span");
      text.textContent = details.length ? details.join(" · ") : SA.t("reading.none");
      row.append(heading, text);
      wrap.append(row);
    }
    if (!data.words.possible || !data.grammar.possible) {
      const warning = document.createElement("p");
      warning.className = "comp-status error";
      warning.textContent = SA.t("reading.shortage");
      wrap.append(warning);
    }
  }

  async function loadPreview(revision) {
    const data = settings();
    if (!data) {
      $("reading-preview").textContent = SA.t("reading.invalid_settings");
      return;
    }
    try {
      const result = await SA.api("/api/reading/preview", { method: "POST", body: data });
      if (revision !== state.previewRevision) return;
      state.preview = result;
      renderPreview(result);
      setBusy(state.busy);
    } catch (error) {
      if (revision !== state.previewRevision) return;
      $("reading-preview").textContent = error.message;
      status(error.message, true);
    }
  }

  const previewLater = SA.debounce(loadPreview, 200);
  function refreshPreview() {
    const revision = ++state.previewRevision;
    state.preview = null;
    $("reading-draw").disabled = true;
    $("reading-preview").textContent = SA.t("reading.calculating");
    previewLater(revision);
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function renderHistory() {
    const wrap = $("reading-history");
    wrap.replaceChildren();
    const selected = $("reading-filter").value;
    const records = state.history.filter((item) => !selected || item.level === selected);
    if (!records.length) {
      wrap.append(element("p", "placeholder-text", SA.t("reading.no_history")));
      return;
    }
    for (const item of records) {
      const row = element("div", "reading-history-item");
      const open = element("button", "reading-history-open");
      open.type = "button";
      const title = element("strong", "", item.title || SA.t("reading.untitled"));
      const date = new Date(item.created_at).toLocaleString();
      const score = item.last_score ? " · " + SA.t("reading.score", item.last_score) : "";
      open.append(title, element("small", "", item.level + " · " + SA.t("reading.status_" + item.status) + " · " + date + score));
      open.addEventListener("click", () => openRecord(item.id));
      const remove = element("button", "icon-btn");
      remove.type = "button";
      remove.setAttribute("aria-label", SA.t("reading.delete_named", { title: item.title || SA.t("reading.untitled") }));
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("class", "icon");
      icon.setAttribute("aria-hidden", "true");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", "#i-trash");
      icon.append(use);
      remove.append(icon);
      remove.addEventListener("click", () => deleteRecord(item));
      row.append(open, remove);
      wrap.append(row);
    }
    setBusy(state.busy);
  }

  async function loadHistory() {
    try {
      const data = await SA.api("/api/reading");
      state.history = data.items;
      renderHistory();
    } catch (error) {
      status(error.message, true);
    }
  }

  function shuffleOptions(record) {
    const key = "sa.reading.option-order." + record.id;
    let previous = state.previousOrders.get(record.id);
    if (!previous) {
      try {
        previous = JSON.parse(localStorage.getItem(key) || "[]");
        if (!Array.isArray(previous)) previous = [];
      } catch (error) {
        console.warn("Could not read the previous reading option order.", error);
        previous = [];
      }
    }
    const orders = record.questions.map((question, index) => {
      const order = question.options.map((_, optionIndex) => optionIndex);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      if (order.length > 1 && Array.isArray(previous[index])
          && order.join(",") === previous[index].join(",")) order.push(order.shift());
      return order;
    });
    state.previousOrders.set(record.id, orders);
    try {
      localStorage.setItem(key, JSON.stringify(orders));
    } catch (error) {
      console.warn("Could not save the reading option order.", error);
    }
    return orders;
  }

  function renderExercise() {
    const record = state.current;
    $("reading-exercise").hidden = !record;
    if (!record) return;
    $("reading-exercise-level").textContent = record.settings.level + " · " + SA.t("reading.status_" + record.status);
    $("reading-exercise-title").textContent = record.article ? record.article.title : SA.t("reading.untitled");
    $("reading-reference-words").textContent = SA.t("reading.words") + ": "
      + (record.selected.words.map((item) => item.word + " (" + item.jlpt_level + ")").join("、") || SA.t("reading.none"));
    $("reading-reference-grammar").textContent = SA.t("reading.grammar") + ": "
      + (record.selected.grammar.map((item) => item.pattern + " (" + item.jlpt_level + ")").join("、") || SA.t("reading.none"));
    $("reading-article").textContent = record.article ? record.article.text : "";
    const generate = $("reading-generate");
    generate.hidden = record.status === "ready";
    generate.textContent = SA.t(record.status === "draft" ? "reading.generate_article" : "reading.retry_questions");
    const wrap = $("reading-questions");
    wrap.replaceChildren();
    for (const [index, question] of record.questions.entries()) {
      const field = element("fieldset", "reading-question");
      field.append(element("legend", "", (index + 1) + ". " + question.question));
      const order = state.optionOrders[index];
      for (const [displayIndex, optionIndex] of order.entries()) {
        const option = question.options[optionIndex];
        const label = element("label", "reading-option");
        const input = document.createElement("input");
        input.type = "radio";
        input.name = "reading-answer-" + index;
        input.value = String(optionIndex);
        input.checked = state.answers[index] === optionIndex;
        input.disabled = record.finished;
        input.addEventListener("change", () => {
          state.answers[index] = optionIndex;
        });
        label.append(input, document.createTextNode(String.fromCharCode(65 + displayIndex) + ". " + option));
        field.append(label);
      }
      if (record.finished) {
        const answer = SA.t("reading.correct_answer", { answer: String.fromCharCode(65 + order.indexOf(question.answer)) });
        const result = state.answers[index] === question.answer ? SA.t("reading.correct") : SA.t("reading.incorrect");
        field.append(element("p", "reading-explanation",
          result + " · " + answer + "\n" + question.explanation + "\n" + SA.t("reading.evidence") + ": " + question.evidence));
      }
      wrap.append(field);
    }
    $("reading-score").hidden = !record.finished;
    $("reading-score").textContent = record.finished ? SA.t("reading.score", record.last_score) : "";
    $("reading-submit").hidden = record.status !== "ready" || record.finished;
    $("reading-retake").hidden = record.status !== "ready" || !record.finished;
    setBusy(state.busy);
  }

  function showRecord(record, reshuffle = false) {
    if (reshuffle || !state.current || state.current.id !== record.id) {
      state.optionOrders = shuffleOptions(record);
    }
    state.current = record;
    state.answers = record.progress.slice();
    renderExercise();
  }

  async function openRecord(id) {
    if (state.busy) return;
    setBusy(true);
    try {
      const data = await SA.api("/api/reading/" + encodeURIComponent(id));
      const record = data.reading.status === "ready"
        ? (await SA.api("/api/reading/" + encodeURIComponent(id) + "/retake", { method: "POST" })).reading
        : data.reading;
      showRecord(record, true);
      status("");
      $("reading-exercise").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) {
      status(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  async function deleteRecord(item) {
    if (state.busy) return;
    setBusy(true);
    try {
      const confirmed = await SA.confirm({ message: SA.t("reading.delete_confirm", { title: item.title || SA.t("reading.untitled") }) });
      if (!confirmed) return;
      await SA.api("/api/reading/" + encodeURIComponent(item.id), { method: "DELETE" });
      state.previousOrders.delete(item.id);
      try {
        localStorage.removeItem("sa.reading.option-order." + item.id);
      } catch (error) {
        console.warn("Could not remove the reading option order.", error);
      }
      if (state.current && state.current.id === item.id) {
        state.current = null;
        renderExercise();
      }
      status(SA.t("reading.deleted"));
      await loadHistory();
      refreshPreview();
    } catch (error) {
      status(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  async function draw() {
    if (state.busy || !state.preview) return;
    const data = settings();
    if (!data) return;
    setBusy(true);
    try {
      status(SA.t("reading.drawing"));
      const result = await SA.api("/api/reading/draw", { method: "POST", body: data });
      showRecord(result.reading);
      status(SA.t("reading.drawn"));
      await loadHistory();
      refreshPreview();
    } catch (error) {
      status(error.message, true);
      refreshPreview();
    } finally {
      setBusy(false);
    }
  }

  async function generate() {
    if (state.busy || !state.current) return;
    const id = state.current.id;
    setBusy(true);
    try {
      if (state.current.status === "draft") {
        status(SA.t("reading.generating_article"));
        const article = await SA.api("/api/reading/" + encodeURIComponent(id) + "/article", { method: "POST" });
        showRecord(article.reading);
      }
      status(SA.t("reading.generating_questions"));
      const questions = await SA.api("/api/reading/" + encodeURIComponent(id) + "/questions", { method: "POST" });
      showRecord(questions.reading, true);
      status(SA.t("reading.ready"));
    } catch (error) {
      status(error.message, true);
    } finally {
      setBusy(false);
      await loadHistory();
    }
  }

  async function submit() {
    if (state.busy || !state.current) return;
    setBusy(true);
    try {
      if (state.answers.some((answer) => answer === null)) {
        status(SA.t("reading.answer_all"), true);
        return;
      }
      const data = await SA.api("/api/reading/" + encodeURIComponent(state.current.id) + "/submit", {
        method: "POST", body: { answers: state.answers },
      });
      showRecord(data.reading);
      status(SA.t("reading.submitted"));
      await loadHistory();
    } catch (error) {
      status(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  async function retake() {
    if (state.busy || !state.current) return;
    setBusy(true);
    try {
      const data = await SA.api("/api/reading/" + encodeURIComponent(state.current.id) + "/retake", { method: "POST" });
      showRecord(data.reading, true);
      status("");
    } catch (error) {
      status(error.message, true);
    } finally {
      setBusy(false);
    }
  }

  $("reading-level").addEventListener("change", () => {
    $("reading-word-count").value = String(COUNTS[$("reading-level").value]);
    refreshPreview();
  });
  for (const id of ["reading-word-count", "reading-grammar-count", "reading-question-count", "reading-topic"]) {
    $(id).addEventListener("input", refreshPreview);
  }
  $("reading-adjust").addEventListener("change", refreshPreview);
  $("reading-filter").addEventListener("change", renderHistory);
  $("reading-draw").addEventListener("click", draw);
  $("reading-generate").addEventListener("click", generate);
  $("reading-submit").addEventListener("click", submit);
  $("reading-retake").addEventListener("click", retake);
  SA.ready.then(() => { refreshPreview(); loadHistory(); });
})();
