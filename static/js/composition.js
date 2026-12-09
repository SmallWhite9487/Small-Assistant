(function () {
  "use strict";

  const KEY = "sa.composition.v2";
  const LEGACY_KEY = "sa.composition";
  const CATEGORIES = ["adj", "n", "v", "adv"];
  const LEVELS = ["N5", "N4", "N3", "N2", "N1"];
  const state = {
    mode: "free",
    words: [],
    grammar: [],
    drawn: [],
    drawnGrammar: [],
    wordCounts: new Map(CATEGORIES.map((category) => [category, category === "n" ? "5" : "0"])),
    feedback: null,
    feedbackLanguage: null,
    loaded: false,
    pending: false,
    revision: 0,
    levelRange: null,
  };
  const $ = (id) => document.getElementById(id);
  const tooltip = document.createElement("div");
  tooltip.className = "composition-tooltip";
  tooltip.id = "composition-tooltip";
  tooltip.setAttribute("role", "tooltip");
  tooltip.hidden = true;
  document.body.append(tooltip);
  let tooltipOwner = null;
  let wordHighlights = [];
  let grammarHighlights = [];
  let usageTimer = null;
  let usageRevision = 0;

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
        wordCounts: Object.fromEntries(state.wordCounts),
        grammarCount: $("grammar-count").value,
        text: $("comp-text").value,
        title: $("comp-title").value,
        levelRange: state.levelRange,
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
    const titleField = $("composition-title-field");
    const settingsGrid = $("composition-settings");
    if (titleField) titleField.hidden = state.mode !== "free";
    if (settingsGrid) settingsGrid.classList.toggle("challenge", state.mode === "challenge");
  }

  function renderLevelFilter() {
    $("comp-level-all").hidden = Boolean(state.levelRange);
    $("comp-level-range").hidden = !state.levelRange;
    if (state.levelRange) {
      $("comp-level-from").value = state.levelRange[0];
      $("comp-level-to").value = state.levelRange[1];
    }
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

  function categoryKey(word) {
    const tags = (word.part_of_speech || "").trim().toLowerCase().split(/[\s,;/|]+/);
    if (tags.some((tag) => tag === "adj" || tag === "adjective" || tag === "na-adj" || tag === "i-adj" || tag.startsWith("adj-"))) return "adj";
    if (tags.some((tag) => ["n", "noun", "exp", "expression", "vs"].includes(tag))) return "n";
    if (tags.some((tag) => ["v", "verb", "v1", "vi", "vt"].includes(tag) || tag.startsWith("v5"))) return "v";
    if (tags.some((tag) => tag === "adv" || tag === "adverb")) return "adv";
    return "n";
  }

  function restoreWordCounts(saved) {
    const counts = new Map(CATEGORIES.map((category) => [category, "0"]));
    const oldCounts = saved.wordCounts && typeof saved.wordCounts === "object" && !Array.isArray(saved.wordCounts)
      ? Object.entries(saved.wordCounts)
      : [["any", saved.wordCount ?? saved.count ?? 5]];
    let needsReview = false;
    for (const [key, value] of oldCounts) {
      const category = CATEGORIES.includes(key) ? key : key.startsWith("pos:")
        ? categoryKey({ part_of_speech: key.slice(4) }) : null;
      const target = category || "n";
      const count = Number(value);
      if (!category && value !== "0" && value !== 0) needsReview = true;
      if (value === "" || !Number.isInteger(count) || count < 0) {
        counts.set(target, "");
        needsReview = true;
      } else if (counts.get(target) !== "") {
        counts.set(target, String(Number(counts.get(target)) + count));
      }
    }
    state.wordCounts = counts;
    return needsReview;
  }

  function updateWordTotal() {
    const total = [...state.wordCounts.values()].reduce((sum, value) => {
      const count = Number(value);
      return sum + (Number.isInteger(count) && count >= 0 ? count : 0);
    }, 0);
    $("word-count-total").textContent = SA.t("composition.word_total", { count: total });
  }

  function renderWordCounts() {
    const wrap = $("word-counts");
    wrap.replaceChildren();
    for (const key of CATEGORIES) {
      const label = document.createElement("label");
      label.className = "composition-count";
      const description = document.createElement("span");
      description.className = "composition-count-label";
      const name = document.createElement("strong");
      name.textContent = key;
      const available = document.createElement("small");
      const count = state.words.filter((word) => categoryKey(word) === key).length;
      available.textContent = SA.t("composition.category_available", { count });
      description.append(name, available);
      const input = document.createElement("input");
      input.className = "input";
      input.type = "number";
      input.min = "0";
      input.max = "50";
      input.step = "1";
      input.value = state.wordCounts.get(key);
      input.disabled = !state.loaded;
      input.addEventListener("input", () => {
        state.wordCounts.set(key, input.value);
        updateWordTotal();
        setDrawStatus("");
        saveState();
      });
      label.append(description, input);
      wrap.append(label);
    }
    updateWordTotal();
  }

  function setDrawStatus(message) {
    $("draw-status").textContent = message || "";
    $("draw-status").hidden = !message;
  }

  function createItem(item, index, isGrammar) {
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
    const action = SA.t(isGrammar ? "composition.swap_grammar" : "composition.swap_word", isGrammar ? { grammar: name } : { word: name });
    const highlight = { item, chip, index, action };
    (isGrammar ? grammarHighlights : wordHighlights).push(highlight);
    setUsed(highlight, false);
    let pressTimer = null;
    let longPressed = false;
    chip.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch" || !fields.length) return;
      longPressed = false;
      pressTimer = setTimeout(() => {
        longPressed = true;
        chip.focus();
        showTooltip(chip, fields);
      }, 500);
    });
    chip.addEventListener("pointerup", () => clearTimeout(pressTimer));
    chip.addEventListener("pointercancel", () => {
      clearTimeout(pressTimer);
      longPressed = false;
    });
    chip.addEventListener("contextmenu", (event) => {
      if (longPressed) event.preventDefault();
    });
    chip.addEventListener("click", (event) => {
      if (longPressed) {
        longPressed = false;
        event.preventDefault();
        return;
      }
      swapItem(index, isGrammar);
    });
    group.append(chip);
    return group;
  }

  function renderWords() {
    const wrap = $("word-chips");
    wrap.replaceChildren();
    wordHighlights = [];
    const groups = CATEGORIES.map((category) => state.drawn
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item && typeof item === "object" && categoryKey(item) === category));
    const wordCount = groups.reduce((count, group) => count + group.length, 0);
    $("composition-word-scroll").classList.toggle("has-overflow", wordCount > 6);
    const rows = Math.max(...groups.map((group) => group.length));
    if (!rows) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = CATEGORIES.length;
      cell.className = "placeholder-text";
      cell.textContent = SA.t("composition.draw_prompt");
      row.append(cell);
      wrap.append(row);
      return;
    }
    for (let index = 0; index < rows; index += 1) {
      const row = document.createElement("tr");
      for (const group of groups) {
        const cell = document.createElement("td");
        if (group[index]) cell.append(createItem(group[index].item, group[index].index, false));
        row.append(cell);
      }
      wrap.append(row);
    }
  }

  function setUsed({ chip, action }, used) {
    chip.classList.toggle("used", used);
    chip.setAttribute("aria-label", action + (used ? ", " + SA.t("composition.used") : ""));
  }

  function updateWordUsage() {
    const revision = ++usageRevision;
    clearTimeout(usageTimer);
    $("usage-status").hidden = true;
    const text = $("comp-text").value.normalize("NFKC").toLowerCase();
    for (const highlight of wordHighlights) {
      const { item } = highlight;
      const value = typeof item.word === "string" ? item.word.normalize("NFKC").trim().toLowerCase() : "";
      setUsed(highlight, Boolean(value && text.includes(value)));
    }
    for (const highlight of grammarHighlights) {
      const value = typeof highlight.item.pattern === "string" ? highlight.item.pattern.normalize("NFKC").trim().toLowerCase() : "";
      setUsed(highlight, Boolean(value && text.includes(value)));
    }
    if (!text.trim() || (!wordHighlights.length && !grammarHighlights.length)) return;
    const words = wordHighlights.map(({ item }) => ({
      word: item.word,
      reading: item.reading || "",
      part_of_speech: item.part_of_speech || "",
    }));
    const grammar_points = grammarHighlights.map(({ item }) => item.pattern);
    usageTimer = setTimeout(async () => {
      try {
        const data = await SA.api("/api/composition/used-words", {
          method: "POST", body: { text: $("comp-text").value, words, grammar_points },
        });
        if (revision !== usageRevision) return;
        const valid = (matches, count) => Array.isArray(matches)
          && matches.every((index) => Number.isInteger(index) && index >= 0 && index < count);
        if (!valid(data.matches, words.length) || !valid(data.grammar_matches, grammar_points.length)) {
          throw new Error(SA.t("error.unexpected_response"));
        }
        const matches = new Set(data.matches);
        const grammarMatches = new Set(data.grammar_matches);
        wordHighlights.forEach((highlight, index) => setUsed(highlight, matches.has(index)));
        grammarHighlights.forEach((highlight, index) => setUsed(highlight, grammarMatches.has(index)));
      } catch (error) {
        if (revision !== usageRevision) return;
        $("usage-status").textContent = SA.t("composition.usage_error") + " " + error.message;
        $("usage-status").hidden = false;
      }
    }, 350);
  }

  function renderGrammar() {
    const wrap = $("grammar-chips");
    wrap.replaceChildren();
    grammarHighlights = [];
    const visibleItems = state.drawnGrammar.filter((item) => item && typeof item === "object");
    if (!visibleItems.length) {
      const placeholder = document.createElement("span");
      placeholder.className = "placeholder-text";
      placeholder.textContent = SA.t("composition.draw_prompt");
      wrap.append(placeholder);
      return;
    }
    state.drawnGrammar.forEach((item, index) => {
      if (item && typeof item === "object") wrap.append(createItem(item, index, true));
    });
  }

  function renderChips() {
    hideTooltip();
    renderWords();
    renderGrammar();
    updateWordUsage();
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

  function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
  }

  function correctedMarkup(text) {
    const source = String(text);
    const pattern = /\{([^{}]*)\}\[([^\[\]]*)\]/g;
    let output = "";
    let cursor = 0;
    let match;
    while ((match = pattern.exec(source))) {
      output += escapeHtml(source.slice(cursor, match.index)).replace(/\n/g, "<br>");
      let revised = match[1];
      let original = match[2];
      if (revised.startsWith("<") && revised.endsWith(">")
          && (original === "" || (original.startsWith("<") && original.endsWith(">")))) {
        revised = revised.slice(1, -1);
        if (original) original = original.slice(1, -1);
      }
      output += `<mark class="composition-correction" data-original="${escapeHtml(original)}" tabindex="0">${escapeHtml(revised)}</mark>`;
      cursor = pattern.lastIndex;
    }
    output += escapeHtml(source.slice(cursor)).replace(/\n/g, "<br>");
    return output;
  }

  function bindCorrectionMarks(box) {
    box.querySelectorAll(".composition-correction").forEach((mark) => {
      mark.addEventListener("mouseenter", () => showTooltip(mark, [["composition.original", mark.dataset.original || SA.t("composition.added")]]));
      mark.addEventListener("focus", () => showTooltip(mark, [["composition.original", mark.dataset.original || SA.t("composition.added")]]));
      mark.addEventListener("mouseleave", () => hideTooltip());
      mark.addEventListener("blur", () => hideTooltip());
    });
  }

  function renderOriginalPreview(text, corrections) {
    let preview = $("composition-original-preview");
    if (!preview) {
      preview = document.createElement("div");
      preview.id = "composition-original-preview";
      preview.className = "composition-original-preview";
    }
    preview.replaceChildren();
    const heading = document.createElement("span");
    heading.className = "feedback-label";
    heading.textContent = SA.t("composition.original_text");
    preview.append(heading);
    let rest = text;
    const unique = [];
    for (const item of corrections || []) {
      if (typeof item.original === "string" && item.original && !unique.includes(item.original)) unique.push(item.original);
    }
    let cursor = 0;
    for (const original of unique) {
      const index = rest.indexOf(original, cursor);
      if (index < 0) continue;
      if (index > cursor) preview.append(document.createTextNode(rest.slice(cursor, index)));
      const mark = document.createElement("mark");
      mark.className = "composition-original-mark";
      mark.dataset.original = original;
      mark.textContent = original;
      preview.append(mark);
      cursor = index + original.length;
    }
    if (cursor < rest.length) preview.append(document.createTextNode(rest.slice(cursor)));
    return preview;
  }

  function locateOriginalCorrection(item) {
    const textarea = $("comp-text");
    const preview = $("composition-original-preview");
    if (!item || typeof item.original !== "string") return;
    const start = textarea.value.indexOf(item.original);
    if (start >= 0) {
      textarea.focus();
      textarea.setSelectionRange(start, start + item.original.length);
      const lineHeight = Number.parseFloat(getComputedStyle(textarea).lineHeight) || 28;
      const before = textarea.value.slice(0, start).split("\n").length - 1;
      textarea.scrollTop = Math.max(0, before * lineHeight - textarea.clientHeight / 3);
    }
    if (preview) {
      preview.scrollIntoView({ behavior: "smooth", block: "center" });
      for (const mark of preview.querySelectorAll(".composition-original-mark")) {
        const active = mark.dataset.original === item.original;
        mark.classList.toggle("active", active);
      }
    }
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
    const corrected = document.createElement("div");
    corrected.className = "feedback-block";
    const correctedHeading = document.createElement("span");
    correctedHeading.className = "feedback-label";
    correctedHeading.textContent = SA.t("composition.corrected");
    const correctedBody = document.createElement("div");
    correctedBody.className = "composition-corrected";
    correctedBody.innerHTML = correctedMarkup(feedback.corrected);
    corrected.append(correctedHeading, correctedBody);
    bindCorrectionMarks(correctedBody);
    box.append(corrected);
    box.append(renderOriginalPreview($("comp-text").value, feedback.corrections));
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
        entry.tabIndex = 0;
        entry.setAttribute("role", "button");
        entry.innerHTML = "";
        entry.append(document.createTextNode(item.original + " → " + item.revised));
        const explanation = document.createElement("div");
        explanation.className = "feedback-correction-explanation";
        explanation.textContent = item.explanation;
        entry.append(explanation);
        entry.addEventListener("click", () => locateOriginalCorrection(item));
        entry.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            locateOriginalCorrection(item);
          }
        });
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
    const category = isGrammar ? null : categoryKey(selected[index]);
    const pool = all.filter((item) => !used.has(item.id)
      && (isGrammar || (category && categoryKey(item) === category)));
    if (!pool.length) {
      setDrawStatus(SA.t(isGrammar ? "composition.no_other_grammar" : "composition.no_other_category"));
      return;
    }
    selected[index] = pool[Math.floor(Math.random() * pool.length)];
    renderChips();
    const highlights = isGrammar ? grammarHighlights : wordHighlights;
    const replacement = highlights.find((highlight) => highlight.index === index);
    if (replacement) replacement.chip.focus();
    setDrawStatus("");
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
      setDrawStatus(SA.t("composition.items_unavailable"));
      return;
    }
    const grammarInput = $("grammar-count");
    const wordInputs = $("word-counts").querySelectorAll("input");
    if ([...wordInputs, grammarInput].some((input) => !input.value || !input.checkValidity())) {
      setDrawStatus(SA.t("composition.invalid_counts"));
      return;
    }
    const wordCount = [...state.wordCounts.values()].reduce((sum, value) => sum + Number(value), 0);
    const grammarCount = Number(grammarInput.value);
    if (wordCount > 50) {
      setDrawStatus(SA.t("composition.too_many_words"));
      return;
    }
    if (!wordCount && !grammarCount) {
      setDrawStatus(SA.t("composition.choose_items"));
      return;
    }
    if (state.grammar.length < grammarCount) {
      setDrawStatus(SA.t("composition.need_grammar", { count: grammarCount, available: state.grammar.length }));
      return;
    }
    const drawn = [];
    for (const [key, value] of state.wordCounts) {
      if (!Number(value)) continue;
      const pool = state.words.filter((word) => categoryKey(word) === key);
      const count = Number(value);
      if (pool.length < count) {
        setDrawStatus(SA.t("composition.need_category", { category: key, count, available: pool.length }));
        return;
      }
      drawn.push(...randomItems(pool, count));
    }
    state.drawn = drawn;
    state.drawnGrammar = randomItems(state.grammar, grammarCount);
    renderChips();
    setDrawStatus("");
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
      title: $("comp-title").value.trim(),
      level: state.levelRange ? state.levelRange[1] : "N5",
      level_range: state.levelRange,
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
    let needsReview = false;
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
      needsReview = restoreWordCounts(saved);
      $("grammar-count").value = saved.grammarCount ?? (saved.count === 10 ? 5 : 3);
      if (typeof saved.text === "string") $("comp-text").value = saved.text;
      if (typeof saved.title === "string") $("comp-title").value = saved.title;
      if (Array.isArray(saved.levelRange) && saved.levelRange.length === 2
          && saved.levelRange.every((level) => LEVELS.includes(level))) {
        state.levelRange = saved.levelRange.slice().sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b));
      }
      if (saved.feedbackLanguage === SA.language() && saved.feedback && typeof saved.feedback.corrected === "string" && typeof saved.feedback.evaluation === "string") {
        state.feedback = saved.feedback;
        state.feedbackLanguage = saved.feedbackLanguage;
      }
    }
    paintMode();
    renderLevelFilter();
    updateCount();
    renderChips();
    renderFeedback();
    updateDrawNote();
    renderWordCounts();
    if (needsReview) setDrawStatus(SA.t("composition.migrated_counts"));
    if (saved) saveState();
    for (const control of document.querySelectorAll("#mode-group button, #grammar-count, #draw-words, #comp-text, #comp-title, #comp-level-all, #comp-level-from, #comp-level-to, #comp-level-reset, #submit-composition")) {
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
      renderWordCounts();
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
  $("grammar-count").addEventListener("input", () => {
    setDrawStatus("");
    saveState();
  });
  $("comp-title").addEventListener("input", () => {
    changed();
  });
  $("comp-level-all").addEventListener("click", () => {
    state.levelRange = ["N5", "N1"];
    renderLevelFilter();
    changed();
  });
  $("comp-level-reset").addEventListener("click", () => {
    state.levelRange = null;
    renderLevelFilter();
    changed();
  });
  for (const id of ["comp-level-from", "comp-level-to"]) {
    $(id).addEventListener("change", () => {
      const range = [$("comp-level-from").value, $("comp-level-to").value];
      if (!range.every((level) => LEVELS.includes(level))) return;
      state.levelRange = range.sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b));
      renderLevelFilter();
      changed();
    });
  }
  $("draw-words").addEventListener("click", drawItems);
  $("submit-composition").addEventListener("click", submit);
  $("comp-text").addEventListener("input", () => {
    updateCount();
    updateWordUsage();
    changed();
  });
  SA.ready.then(init);
})();
