(function () {
  "use strict";

  const KEY = "sa.composition.v2";
  const LEGACY_KEY = "sa.composition";
  const state = {
    mode: "free",
    words: [],
    grammar: [],
    drawn: [],
    drawnGrammar: [],
    feedback: null,
    feedbackLanguage: null,
    loaded: false,
    pending: false,
    revision: 0,
  };
  const $ = (id) => document.getElementById(id);
  const tooltip = document.createElement("div");
  tooltip.className = "composition-tooltip";
  tooltip.id = "composition-tooltip";
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;
  document.body.append(tooltip);
  let tooltipOwner = null;

  function positionTooltip() {
    if (!tooltipOwner || tooltip.hidden) return;
    const anchor = tooltipOwner.getBoundingClientRect();
    const box = tooltip.getBoundingClientRect();
    const left = Math.max(8, Math.min(anchor.left, window.innerWidth - box.width - 8));
    const below = anchor.bottom + 8;
    const top = below + box.height <= window.innerHeight - 8
      ? below
      : Math.max(8, anchor.top - box.height - 8);
    tooltip.style.left = left + "px";
    tooltip.style.top = top + "px";
  }

  function hideTooltip() {
    tooltip.hidden = true;
    tooltipOwner = null;
  }

  function showTooltip(owner, fields) {
    tooltip.replaceChildren();
    for (const [label, value] of fields) {
      const row = document.createElement("div");
      const heading = document.createElement("strong");
      heading.textContent = SA.t(label) + ": ";
      row.append(heading, document.createTextNode(value));
      tooltip.append(row);
    }
    tooltipOwner = owner;
    tooltip.hidden = false;
    positionTooltip();
  }

  tooltip.addEventListener("pointerleave", (event) => {
    if (event.relatedTarget !== tooltipOwner && document.activeElement !== tooltipOwner) hideTooltip();
  });
  window.addEventListener("scroll", positionTooltip, true);
  window.addEventListener("resize", positionTooltip);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideTooltip();
  });

  function setStatus(message, kind) {
    $("comp-status").textContent = message || "";
    $("comp-status").className = "comp-status" + (kind ? " " + kind : "");
  }

  function storageError() {
    $("storage-status").textContent = SA.t("composition.storage_error");
    $("storage-status").hidden = false;
  }

  function saveState() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        mode: state.mode,
        drawn: state.drawn,
        drawnGrammar: state.drawnGrammar,
        wordCount: $("word-count").value,
        grammarCount: $("grammar-count").value,
        text: $("comp-text").value,
        feedback: state.feedback,
        feedbackLanguage: state.feedbackLanguage,
      }));
      $("storage-status").hidden = true;
      $("storage-status").classList.remove("error");
    } catch (error) {
      $("storage-status").classList.add("error");
      storageError();
    }
  }

  function changed() {
    state.revision += 1;
    state.feedback = null;
    state.feedbackLanguage = null;
    renderFeedback();
    setStatus("");
    saveState();
  }

  function paintMode() {
    $("challenge-settings").hidden = state.mode !== "challenge";
    for (const button of $("mode-group").querySelectorAll("[data-mode]")) {
      const active = button.dataset.mode === state.mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
  }

  function updateCount() {
    $("char-count").textContent = SA.t("composition.character_count", { count: $("comp-text").value.length });
  }

  function updateDrawNote() {
    $("draw-note").textContent = state.loaded
      ? SA.t("composition.available_counts", { words: state.words.length, grammar: state.grammar.length })
      : SA.t("composition.loading_items");
  }

  function renderGroup(id, items, isGrammar) {
    hideTooltip();
    const wrap = $(id);
    wrap.replaceChildren();
    const visibleItems = items.filter((item) => item && typeof item === "object");
    if (!visibleItems.length) {
      const placeholder = document.createElement("span");
      placeholder.className = "placeholder-text";
      placeholder.textContent = SA.t("composition.draw_prompt");
      wrap.append(placeholder);
      return;
    }
    visibleItems.forEach((item) => {
      const index = items.indexOf(item);
      const name = isGrammar ? item.pattern : item.word;
      const detail = isGrammar ? "" : item.reading;
      const group = document.createElement("span");
      group.className = "composition-item";
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip composition-chip";
      const fields = (isGrammar
        ? [["grammar.connection", item.connection]]
        : [["home.meaning", item.meaning], ["word.part_of_speech", item.part_of_speech]])
        .filter(([, value]) => typeof value === "string" && value.trim())
        .map(([label, value]) => [label, value.trim()]);
      if (fields.length) {
        chip.setAttribute("aria-describedby", tooltip.id);
        chip.addEventListener("pointerenter", () => showTooltip(chip, fields));
        chip.addEventListener("focus", () => showTooltip(chip, fields));
        chip.addEventListener("pointerleave", (event) => {
          if (!tooltip.contains(event.relatedTarget) && document.activeElement !== chip) hideTooltip();
        });
        chip.addEventListener("blur", () => {
          if (!chip.matches(":hover") && !tooltip.matches(":hover")) hideTooltip();
        });
      }
      const label = document.createElement("span");
      label.textContent = name;
      chip.append(label);
      if (detail && detail !== name) {
        const reading = document.createElement("span");
        reading.className = "chip-reading";
        reading.textContent = detail;
        chip.append(reading);
      }
      const swap = document.createElement("button");
      swap.type = "button";
      swap.className = "icon-btn composition-swap";
      swap.setAttribute("aria-label", SA.t(isGrammar ? "composition.swap_grammar" : "composition.swap_word", isGrammar ? { grammar: name } : { word: name }));
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("class", "icon");
      icon.setAttribute("aria-hidden", "true");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", "#i-swap");
      icon.append(use);
      swap.append(icon);
      swap.addEventListener("click", () => swapItem(index, isGrammar));
      group.append(chip, swap);
      wrap.append(group);
    });
  }

  function renderChips() {
    renderGroup("word-chips", state.drawn, false);
    renderGroup("grammar-chips", state.drawnGrammar, true);
  }

  function feedbackBlock(label, value) {
    const block = document.createElement("div");
    block.className = "feedback-block";
    const heading = document.createElement("span");
    heading.className = "feedback-label";
    heading.textContent = label;
    const body = document.createElement("div");
    body.textContent = value;
    block.append(heading, body);
    return block;
  }

  function renderFeedback() {
    const box = $("feedback");
    box.replaceChildren();
    if (!state.feedback) {
      const placeholder = document.createElement("span");
      placeholder.className = "placeholder-text";
      placeholder.textContent = SA.t("composition.feedback_placeholder");
      box.append(placeholder);
      return;
    }
    const feedback = state.feedback;
    box.append(feedbackBlock(SA.t("composition.corrected"), feedback.corrected));
    box.append(feedbackBlock(SA.t("composition.evaluation"), feedback.evaluation));
    if (Array.isArray(feedback.corrections)) {
      const block = document.createElement("div");
      block.className = "feedback-block";
      const heading = document.createElement("span");
      heading.className = "feedback-label";
      heading.textContent = SA.t("composition.corrections");
      block.append(heading);
      if (!feedback.corrections.length) {
        block.append(document.createTextNode(SA.t("composition.no_corrections")));
      }
      for (const item of feedback.corrections) {
        const entry = document.createElement("div");
        entry.className = "feedback-correction";
        entry.textContent = item.original + " → " + item.revised + "\n" + item.explanation;
        block.append(entry);
      }
      box.append(block);
      for (const [key, label] of [["unused_words", "composition.unused_words"], ["unused_grammar", "composition.unused_grammar"]]) {
        box.append(feedbackBlock(SA.t(label), feedback[key].length ? feedback[key].join("、") : SA.t("composition.none")));
      }
    }
  }

  function swapItem(index, isGrammar) {
    if (!state.loaded) return;
    const selected = isGrammar ? state.drawnGrammar : state.drawn;
    const all = isGrammar ? state.grammar : state.words;
    const used = new Set(selected.map((item) => item.id));
    const pool = all.filter((item) => !used.has(item.id));
    if (!pool.length) {
      setStatus(SA.t(isGrammar ? "composition.no_other_grammar" : "composition.no_other_words"), "error");
      return;
    }
    selected[index] = pool[Math.floor(Math.random() * pool.length)];
    renderChips();
    changed();
  }

  function randomItems(items, count) {
    const pool = items.slice();
    for (let index = pool.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      [pool[index], pool[swap]] = [pool[swap], pool[index]];
    }
    return pool.slice(0, count);
  }

  function drawItems() {
    if (!state.loaded) {
      setStatus(SA.t("composition.items_unavailable"), "error");
      return;
    }
    const wordInput = $("word-count");
    const grammarInput = $("grammar-count");
    if (!wordInput.checkValidity() || !grammarInput.checkValidity() || !wordInput.value || !grammarInput.value) {
      setStatus(SA.t("composition.invalid_counts"), "error");
      return;
    }
    const wordCount = Number(wordInput.value);
    const grammarCount = Number(grammarInput.value);
    if (!wordCount && !grammarCount) {
      setStatus(SA.t("composition.choose_items"), "error");
      return;
    }
    if (state.words.length < wordCount) {
      setStatus(SA.t("composition.need_words", { count: wordCount, available: state.words.length }), "error");
      return;
    }
    if (state.grammar.length < grammarCount) {
      setStatus(SA.t("composition.need_grammar", { count: grammarCount, available: state.grammar.length }), "error");
      return;
    }
    state.drawn = randomItems(state.words, wordCount);
    state.drawnGrammar = randomItems(state.grammar, grammarCount);
    renderChips();
    changed();
  }

  async function submit() {
    if (state.pending) return;
    if (state.mode === "challenge" && (!state.loaded || (!state.drawn.length && !state.drawnGrammar.length))) {
      setStatus(SA.t(state.loaded ? "composition.draw_first" : "composition.items_unavailable"), "error");
      return;
    }
    const text = $("comp-text").value.trim();
    if (!text) {
      setStatus(SA.t("composition.write_first"), "error");
      return;
    }
    const revision = state.revision;
    const feedbackLanguage = SA.language();
    const body = {
      words: state.mode === "challenge" ? state.drawn.map((item) => item.word) : [],
      grammar_points: state.mode === "challenge" ? state.drawnGrammar.map((item) => ({
        pattern: item.pattern, connection: item.connection, meaning: item.meaning,
      })) : [],
      text,
      provider: "online",
      language: feedbackLanguage,
    };
    state.pending = true;
    const button = $("submit-composition");
    SA.setBusy(button, true, SA.t("composition.marking"));
    setStatus(SA.t("composition.marking"));
    try {
      const data = await SA.api("/api/ai/composition", { method: "POST", body });
      if (revision !== state.revision || feedbackLanguage !== SA.language()) {
        setStatus(SA.t("composition.stale_feedback"), "error");
        return;
      }
      state.feedback = data;
      state.feedbackLanguage = feedbackLanguage;
      renderFeedback();
      setStatus(SA.t("composition.marking_ready"), "ok");
      saveState();
    } catch (error) {
      setStatus(error.message, "error");
    } finally {
      state.pending = false;
      SA.setBusy(button, false);
    }
  }

  function resolveItems(saved, all) {
    const byId = new Map(all.map((item) => [item.id, item]));
    return saved.map((item) => typeof item === "string" ? byId.get(item) : item).filter(Boolean);
  }

  async function init() {
    let saved = null;
    try {
      const stored = localStorage.getItem(KEY);
      saved = JSON.parse(stored || sessionStorage.getItem(LEGACY_KEY) || "null");
    } catch (error) {
      storageError();
    }
    if (saved && typeof saved === "object") {
      state.mode = saved.mode === "challenge" || (!saved.mode && Array.isArray(saved.drawn) && saved.drawn.length) ? "challenge" : "free";
      state.drawn = Array.isArray(saved.drawn) ? saved.drawn : [];
      state.drawnGrammar = Array.isArray(saved.drawnGrammar) ? saved.drawnGrammar : [];
      $("word-count").value = saved.wordCount ?? saved.count ?? 5;
      $("grammar-count").value = saved.grammarCount ?? (saved.count === 10 ? 5 : 3);
      if (typeof saved.text === "string") $("comp-text").value = saved.text;
      if (saved.feedbackLanguage === SA.language() && saved.feedback && typeof saved.feedback.corrected === "string" && typeof saved.feedback.evaluation === "string") {
        state.feedback = saved.feedback;
        state.feedbackLanguage = saved.feedbackLanguage;
      }
    }
    paintMode();
    updateCount();
    renderChips();
    renderFeedback();
    updateDrawNote();
    if (saved) saveState();
    for (const control of document.querySelectorAll("#mode-group button, #word-count, #grammar-count, #draw-words, #comp-text, #submit-composition")) {
      control.disabled = false;
    }
    try {
      const [wordData, grammarData] = await Promise.all([SA.api("/api/words"), SA.api("/api/grammar")]);
      state.words = wordData.words;
      state.grammar = grammarData.items;
      state.drawn = resolveItems(state.drawn, state.words);
      state.drawnGrammar = resolveItems(state.drawnGrammar, state.grammar);
      state.loaded = true;
      renderChips();
      updateDrawNote();
    } catch (error) {
      $("draw-note").textContent = SA.t("composition.items_unavailable");
      SA.toast(error.message, "error");
    }
  }

  $("mode-group").addEventListener("click", (event) => {
    const button = event.target.closest("[data-mode]");
    if (!button || button.dataset.mode === state.mode) return;
    state.mode = button.dataset.mode;
    paintMode();
    changed();
  });
  for (const id of ["word-count", "grammar-count"]) {
    $(id).addEventListener("input", saveState);
  }
  $("draw-words").addEventListener("click", drawItems);
  $("submit-composition").addEventListener("click", submit);
  $("comp-text").addEventListener("input", () => {
    updateCount();
    changed();
  });
  SA.ready.then(init);
})();
