(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const state = { current: null, answers: [], busy: false, preview: null, revision: 0, playback: "idle" };
  const audio = $("listening-audio");

  function status(text, error = false) {
    $("listening-status").textContent = text;
    $("listening-status").className = "comp-status" + (error ? " error" : "");
  }

  function settings() {
    const fields = ["listening-words", "listening-count"].map($);
    if (fields.some((field) => !field.value || !field.checkValidity())) return null;
    return {
      level: $("listening-level").value, mode: $("listening-mode").value,
      word_count: Number(fields[0].value), grammar_count: 0,
      question_count: Number(fields[1].value), topic: $("listening-topic").value.trim(),
      adjust: true, provider: "online", language: SA.language(),
    };
  }

  function busy(value) {
    state.busy = value;
    for (const id of ["listening-level", "listening-mode", "listening-words",
      "listening-count", "listening-topic", "listening-generate", "listening-submit", "listening-retake", "listening-hint"]) {
      $(id).disabled = value;
    }
    $("listening-create").disabled = value || !state.preview || !state.preview.words.possible;
    for (const input of $("listening-questions").querySelectorAll("input")) {
      input.disabled = value || Boolean(state.current && state.current.finished);
    }
    for (const button of $("listening-history").querySelectorAll("button")) button.disabled = value;
    renderPlayer();
  }

  async function preview(revision) {
    const data = settings();
    if (!data) {
      $("listening-preview").hidden = false;
      $("listening-preview").textContent = SA.t("reading.invalid_settings");
      return;
    }
    try {
      const result = await SA.api("/api/listening/preview", { method: "POST", body: data });
      if (revision !== state.revision) return;
      state.preview = result;
      const available = result.words.possible;
      $("listening-preview").hidden = available;
      $("listening-preview").textContent = available ? "" : SA.t("listening.shortage");
      busy(state.busy);
    } catch (error) {
      if (revision !== state.revision) return;
      $("listening-preview").hidden = false;
      $("listening-preview").textContent = error.message;
    }
  }

  const previewLater = SA.debounce(preview, 200);
  function refreshPreview() {
    state.preview = null;
    $("listening-create").disabled = true;
    $("listening-preview").hidden = true;
    previewLater(++state.revision);
  }

  function make(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function stopAudio() {
    state.playback = "idle";
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    $("listening-progress-fill").style.width = "0%";
    $("listening-progress").setAttribute("aria-valuenow", "0");
  }

  function renderPlayer() {
    const played = state.current && state.current.audio_played;
    let phase = state.playback;
    if (phase === "idle" && played) phase = "ended";
    const label = { idle: "play", loading: "loading_audio", playing: "pause", paused: "resume",
      ended: "played", error: "played" }[phase];
    $("listening-play").textContent = SA.t("listening." + label);
    $("listening-play").disabled = state.busy || phase === "loading" || phase === "ended" || phase === "error";
    $("listening-playback-status").textContent = SA.t("listening.status_" + phase);
  }

  function show(record) {
    if (!state.current || state.current.id !== record.id) {
      stopAudio();
      if ($("listening-hint-dialog").open) $("listening-hint-dialog").close();
    }
    state.current = record;
    state.answers = record.progress.slice();
    $("listening-exercise").hidden = false;
    $("listening-exercise-title").textContent = record.article ? record.article.title : SA.t("reading.untitled");
    $("listening-generate").hidden = record.status === "ready";
    $("listening-player").hidden = record.status !== "ready";
    const wrap = $("listening-questions");
    wrap.replaceChildren();
    if (record.status === "ready") {
      record.questions.forEach((question, index) => {
        const field = make("fieldset", undefined, "listening-question");
        field.append(make("legend", (index + 1) + ". " + question.question));
        question.options.forEach((option, optionIndex) => {
          const label = make("label", undefined, "reading-option");
          const input = document.createElement("input");
          input.type = "radio";
          input.name = "listening-answer-" + index;
          input.checked = state.answers[index] === optionIndex;
          input.disabled = record.finished;
          input.addEventListener("change", () => { state.answers[index] = optionIndex; });
          label.append(input, document.createTextNode(String.fromCharCode(65 + optionIndex) + ". " + option));
          field.append(label);
        });
        if (record.finished) {
          const result = state.answers[index] === question.answer ? SA.t("reading.correct") : SA.t("reading.incorrect");
          field.append(make("p", result + " · " + SA.t("reading.correct_answer", {
            answer: String.fromCharCode(65 + question.answer),
          }) + "\n" + question.explanation + "\n" + SA.t("reading.evidence") + ": " + question.evidence, "reading-explanation"));
        }
        wrap.append(field);
      });
    }
    $("listening-score").hidden = !record.finished;
    $("listening-score").textContent = record.finished ? SA.t("reading.score", record.last_score) : "";
    $("listening-submit").hidden = record.status !== "ready" || record.finished;
    $("listening-retake").hidden = record.status !== "ready" || !record.finished;
    busy(state.busy);
  }

  async function history() {
    const result = await SA.api("/api/listening");
    const container = $("listening-history");
    container.replaceChildren();
    if (!result.items.length) container.append(make("p", SA.t("reading.no_history"), "placeholder-text"));
    for (const item of result.items) {
      const row = make("div", undefined, "reading-history-item");
      const open = make("button", undefined, "reading-history-open");
      open.type = "button";
      const details = [item.level, new Date(item.created_at).toLocaleString()];
      if (item.last_score) details.push(SA.t("reading.score", item.last_score));
      open.append(make("strong", item.title || SA.t("reading.untitled")), make("small", details.join(" · ")));
      open.addEventListener("click", async () => {
        busy(true);
        try {
          const data = await SA.api("/api/listening/" + encodeURIComponent(item.id));
          stopAudio();
          show(data.listening);
          status("");
        } catch (error) { status(error.message, true); } finally { busy(false); }
      });
      const remove = make("button", "×", "icon-btn");
      remove.type = "button";
      remove.setAttribute("aria-label", SA.t("reading.delete_named", { title: item.title || SA.t("reading.untitled") }));
      remove.addEventListener("click", async () => {
        if (!await SA.confirm({ message: SA.t("listening.delete_confirm", { title: item.title || SA.t("reading.untitled") }) })) return;
        busy(true);
        try {
          await SA.api("/api/listening/" + encodeURIComponent(item.id), { method: "DELETE" });
          if (state.current && state.current.id === item.id) {
            stopAudio();
            state.current = null;
            $("listening-exercise").hidden = true;
          }
          status(SA.t("reading.deleted"));
          await history();
          refreshPreview();
        } catch (error) { status(error.message, true); } finally { busy(false); }
      });
      row.append(open, remove);
      container.append(row);
    }
    busy(state.busy);
  }

  async function generate() {
    while (state.current && state.current.status !== "ready") {
      const stage = { draft: "article", article: "questions", audio: "audio" }[state.current.status];
      if (!stage) throw new Error(SA.t("error.unexpected_response"));
      status(SA.t("listening.generating_" + stage));
      const result = await SA.api("/api/listening/" + encodeURIComponent(state.current.id) + "/generate/" + stage, { method: "POST" });
      show(result.listening);
    }
    status(SA.t("reading.ready"));
  }

  $("listening-create").addEventListener("click", async () => {
    const data = settings();
    if (!data || state.busy) return;
    busy(true);
    try {
      const result = await SA.api("/api/listening/draw", { method: "POST", body: data });
      show(result.listening);
      await generate();
    } catch (error) { status(error.message, true); }
    finally {
      try { await history(); } catch (error) { status(error.message, true); }
      busy(false);
    }
  });
  $("listening-generate").addEventListener("click", async () => {
    if (state.busy) return;
    busy(true);
    try { await generate(); } catch (error) { status(error.message, true); }
    finally {
      try { await history(); } catch (error) { status(error.message, true); }
      busy(false);
    }
  });
  $("listening-play").addEventListener("click", () => {
    if (!state.current || state.current.status !== "ready") return;
    if (state.playback === "playing") {
      audio.pause();
      return;
    }
    if (state.playback === "idle") {
      if (state.current.audio_played) return;
      state.current.audio_played = true;
      audio.src = "/api/listening/" + encodeURIComponent(state.current.id) + "/audio";
    } else if (state.playback !== "paused") return;
    const recordId = state.current.id;
    state.playback = "loading";
    renderPlayer();
    audio.play().catch(() => {
      if (!state.current || state.current.id !== recordId || state.playback === "idle") return;
      state.playback = "error";
      $("listening-retake").hidden = false;
      renderPlayer();
      status(SA.t("listening.audio_error"), true);
    });
  });
  audio.addEventListener("error", () => {
    if (state.playback === "idle") return;
    state.playback = "error";
    $("listening-retake").hidden = false;
    renderPlayer();
    status(SA.t("listening.audio_error"), true);
  });
  audio.addEventListener("playing", () => { state.playback = "playing"; renderPlayer(); });
  audio.addEventListener("pause", () => {
    if (state.playback === "playing") { state.playback = "paused"; renderPlayer(); }
  });
  audio.addEventListener("ended", () => { state.playback = "ended"; renderPlayer(); });
  audio.addEventListener("timeupdate", () => {
    const percent = Number.isFinite(audio.duration) && audio.duration > 0
      ? Math.min(100, Math.max(0, audio.currentTime / audio.duration * 100)) : 0;
    $("listening-progress-fill").style.width = percent + "%";
    $("listening-progress").setAttribute("aria-valuenow", String(Math.round(percent)));
  });
  for (const button of document.querySelectorAll(".listening-speed-options button")) {
    button.addEventListener("click", () => {
      audio.playbackRate = Number(button.dataset.speed);
      for (const option of document.querySelectorAll(".listening-speed-options button")) {
        option.setAttribute("aria-pressed", String(option === button));
      }
    });
  }
  $("listening-hint").addEventListener("click", async () => {
    if (!state.current || state.current.status !== "ready" || state.busy) return;
    const recordId = state.current.id;
    $("listening-hint").disabled = true;
    try {
      const result = await SA.api("/api/listening/" + encodeURIComponent(recordId) + "/hint");
      if (!state.current || state.current.id !== recordId) return;
      const lines = $("listening-lines");
      lines.replaceChildren();
      for (const line of result.lines) {
        const message = make("div", undefined, "listening-message" + (line.speaker === "B" ? " is-other" : ""));
        message.append(make("span", line.speaker, "listening-message-name"),
          make("p", line.text, "listening-message-text"));
        lines.append(message);
      }
      $("listening-hint-dialog").showModal();
    } catch (error) { status(error.message, true); }
    finally { $("listening-hint").disabled = state.busy; }
  });
  $("listening-hint-close").addEventListener("click", () => $("listening-hint-dialog").close());
  $("listening-submit").addEventListener("click", async () => {
    if (state.busy || !state.current) return;
    if (state.answers.some((answer) => answer === null)) {
      status(SA.t("reading.answer_all"), true);
      return;
    }
    busy(true);
    try {
      const result = await SA.api("/api/listening/" + encodeURIComponent(state.current.id) + "/submit", {
        method: "POST", body: { answers: state.answers },
      });
      show(result.listening);
      status(SA.t("reading.submitted"));
      await history();
    } catch (error) { status(error.message, true); } finally { busy(false); }
  });
  $("listening-retake").addEventListener("click", async () => {
    if (state.busy || !state.current) return;
    busy(true);
    try {
      const result = await SA.api("/api/listening/" + encodeURIComponent(state.current.id) + "/retake", { method: "POST" });
      stopAudio();
      show(result.listening);
      status("");
    } catch (error) { status(error.message, true); } finally { busy(false); }
  });
  for (const id of ["listening-level", "listening-mode", "listening-words", "listening-count", "listening-topic"]) {
    $(id).addEventListener("input", refreshPreview);
  }
  window.addEventListener("pagehide", stopAudio);
  SA.ready.then(async () => {
    refreshPreview();
    try { await history(); } catch (error) { status(error.message, true); }
  });
})();
