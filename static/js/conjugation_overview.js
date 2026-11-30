(function () {
  "use strict";

  const state = { mode: "verb", page: 1, pages: 1, request: 0 };
  const $ = (id) => document.getElementById(id);
  const search = $("overview-search");

  function paintMode() {
    for (const button of $("overview-mode").querySelectorAll("[data-mode]")) {
      const active = button.dataset.mode === state.mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
  }

  function loading() {
    $("overview-status").textContent = SA.t("home.loading");
    $("overview-empty").hidden = true;
    $("overview-scroll").hidden = true;
    $("overview-pagination").hidden = true;
  }

  function renderLegend(data) {
    const legend = $("overview-legend");
    legend.replaceChildren();
    const entries = state.mode === "verb"
      ? [
        ...[1, 2, 3].map((number) => ({
          key: "overview-verb-group-" + number,
          label: SA.t("overview.verb_class", { number, name: SA.t("overview.verb_class_name_" + number) }),
        })),
        ...data.group_titles.map((title, index) => ({
          key: "overview-form-section-" + index,
          label: SA.t("overview.form_group", { number: index + 1, title: SA.t("conjugation.group." + title) }),
        })),
      ]
      : [
        { key: "overview-adjective-i", label: SA.t("overview.adjective_i") },
        { key: "overview-adjective-na", label: SA.t("overview.adjective_na") },
      ];
    for (const entry of entries) {
      const item = document.createElement("span");
      item.className = "overview-legend-item";
      const swatch = document.createElement("span");
      swatch.className = "overview-legend-swatch " + entry.key;
      swatch.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.textContent = entry.label;
      item.append(swatch, label);
      legend.append(item);
    }
  }

  function render(data) {
    renderLegend(data);
    const head = $("overview-head");
    head.replaceChildren();
    for (const name of [SA.t("overview.dictionary_form"), SA.t("home.meaning"), ...data.columns]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = name;
      head.append(th);
    }
    const rows = $("overview-rows");
    rows.replaceChildren();
    for (const item of data.rows) {
      const tr = document.createElement("tr");
      const wordCell = document.createElement("td");
      const word = document.createElement("span");
      word.className = "overview-word";
      if (state.mode === "verb" && item.verb_group) {
        wordCell.classList.add("overview-verb-group-" + item.verb_group);
      }
      const base = item.recognized && item.base ? item.base : item.word;
      word.textContent = base;
      wordCell.append(word);
      if (base !== item.word) {
        const saved = document.createElement("span");
        saved.className = "overview-reading";
        const original = item.reading && item.reading !== item.word
          ? item.word + " (" + item.reading + ")"
          : item.word;
        saved.textContent = SA.t("overview.saved_form", { word: original });
        wordCell.append(saved);
      } else if (item.reading && item.reading !== item.word) {
        const reading = document.createElement("span");
        reading.className = "overview-reading";
        reading.textContent = item.reading;
        wordCell.append(reading);
      }
      if (!item.recognized) {
        const unavailable = document.createElement("span");
        unavailable.className = "overview-unavailable";
        unavailable.textContent = SA.t("overview.unavailable");
        wordCell.append(unavailable);
      }
      tr.append(wordCell);
      const meaning = document.createElement("td");
      meaning.className = "overview-meaning";
      if (state.mode === "verb" && item.verb_group) {
        meaning.classList.add("overview-verb-group-" + item.verb_group);
      }
      meaning.textContent = item.meaning || "—";
      tr.append(meaning);
      for (const [index, name] of data.columns.entries()) {
        const cell = document.createElement("td");
        cell.textContent = item.forms[name] || "—";
        const groupIndex = data.column_groups[index];
        if (state.mode === "verb" && Number.isInteger(groupIndex)) {
          cell.classList.add("overview-group-" + groupIndex);
        } else if (state.mode === "adjective" && item.adjective_type) {
          cell.classList.add("overview-adjective-" + item.adjective_type);
        }
        tr.append(cell);
      }
      rows.append(tr);
    }
    state.page = data.page;
    state.pages = data.pages;
    $("overview-scroll").hidden = data.rows.length === 0;
    $("overview-empty").hidden = data.rows.length !== 0;
    $("overview-status").textContent = SA.t("home.word_count", { count: data.total });
    $("overview-pagination").hidden = data.pages <= 1;
    $("overview-position").textContent = SA.t("review.position", { current: data.page, total: data.pages });
    $("overview-prev").disabled = data.page <= 1;
    $("overview-next").disabled = data.page >= data.pages;
  }

  async function load(token) {
    if (token !== state.request) return;
    const params = new URLSearchParams({ mode: state.mode, query: search.value.trim(), page: String(state.page) });
    try {
      const data = await SA.api("/api/conjugation/overview?" + params.toString());
      if (token !== state.request) return;
      render(data);
    } catch (error) {
      if (token !== state.request) return;
      $("overview-status").textContent = error.message;
      SA.toast(error.message, "error");
    }
  }

  function refresh() {
    const token = ++state.request;
    loading();
    load(token);
  }

  const searchLater = SA.debounce((token) => load(token), 200);
  search.addEventListener("input", () => {
    state.page = 1;
    const token = ++state.request;
    loading();
    searchLater(token);
  });
  $("overview-mode").addEventListener("click", (event) => {
    const button = event.target.closest("[data-mode]");
    if (!button || button.dataset.mode === state.mode) return;
    state.mode = button.dataset.mode;
    state.page = 1;
    paintMode();
    refresh();
  });
  $("overview-prev").addEventListener("click", () => {
    if (state.page > 1) {
      state.page -= 1;
      refresh();
    }
  });
  $("overview-next").addEventListener("click", () => {
    if (state.page < state.pages) {
      state.page += 1;
      refresh();
    }
  });
  SA.ready.then(refresh);
})();
