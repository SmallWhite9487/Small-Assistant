(function () {
  "use strict";

  const SA = window.SA;

  function normalized(value) {
    return (value || "").normalize("NFKC").trim().toLowerCase();
  }

  function remember(index, word) {
    const spelling = normalized(word.word);
    if (!index.has(spelling)) index.set(spelling, new Set());
    index.get(spelling).add(normalized(word.reading));
  }

  function contains(index, word) {
    const readings = index.get(normalized(word.word));
    if (!readings) return false;
    const reading = normalized(word.reading);
    return !reading || readings.has("") || readings.has(reading);
  }

  SA.createRelatedWords = function (container, addButton, onAdded) {
    let existing = new Map();
    let suggested = new Map();
    let items = [];
    let busy = false;

    function render() {
      container.replaceChildren();
      const available = items.filter((item) => !contains(existing, item.word));
      container.hidden = available.length === 0;
      addButton.hidden = available.length === 0;
      if (!available.length) return;
      const heading = document.createElement("h3");
      heading.textContent = SA.t("related.title");
      const help = document.createElement("p");
      help.textContent = SA.t("related.help");
      container.append(heading, help);
      for (const item of available) {
        const label = document.createElement("label");
        label.className = "related-word";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = item.selected;
        checkbox.disabled = busy;
        checkbox.addEventListener("change", () => {
          item.selected = checkbox.checked;
          updateButton();
        });
        const details = document.createElement("span");
        const title = document.createElement("strong");
        title.textContent = item.word.word + " (" + item.word.reading + ")";
        const fields = document.createElement("span");
        fields.textContent = [item.word.meaning, item.word.part_of_speech, item.word.jlpt_level || SA.t("word.jlpt_unknown")].join(" · ");
        const reason = document.createElement("span");
        reason.textContent = SA.t("related.from", { source: item.source, reason: item.word.reason });
        details.append(title, fields, reason);
        label.append(checkbox, details);
        container.append(label);
      }
      updateButton();
    }

    function updateButton() {
      addButton.disabled = busy || !items.some((item) => item.selected && !contains(existing, item.word));
    }

    addButton.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      render();
      let added = 0;
      let skipped = 0;
      try {
        while (true) {
          const batch = items.filter((item) => item.selected && !contains(existing, item.word)).slice(0, 250);
          if (!batch.length) break;
          const data = await SA.api("/api/words/related", {
            method: "POST",
            body: { words: batch.map((item) => item.word) },
          });
          added += data.words.length;
          skipped += data.skipped;
          for (const word of data.words) remember(existing, word);
          items = items.filter((item) => !batch.includes(item));
          onAdded(data.words);
        }
        SA.toast(SA.t("related.added", { count: added, skipped }));
      } catch (error) {
        SA.toast(SA.t("related.failed", { count: added, skipped, message: error.message }), "error");
      } finally {
        busy = false;
        render();
      }
    });

    return {
      async reset() {
        items = [];
        existing = new Map();
        suggested = new Map();
        render();
        const data = await SA.api("/api/words?view=spellings");
        for (const word of data.words) remember(existing, word);
      },
      collect(suggestions) {
        for (const suggestion of suggestions) {
          for (const word of suggestion.words || []) {
            if (!contains(existing, word) && !contains(suggested, word)) {
              remember(suggested, word);
              items.push({ word, source: suggestion.source, selected: false });
            }
          }
        }
        render();
      },
    };
  };
})();
