(function () {
  "use strict";

  const state = { items: [], current: null, dirty: false, mode: "rich", kind: "text", revision: 0, saving: false };

  const $ = (id) => document.getElementById(id);
  const text = $("note-text");
  const editor = $("note-editor");
  const title = $("note-title");
  let aiRequest = 0;
  let rubySelection = null;

  const { safeUrl, el, BLOCK_TAGS, renderMarkdown } = SANoteMarkdown;
  const serializeEditor = () => SANoteMarkdown.serializeEditor(editor);

  /* ========================================================================
     Editor state helpers
     ===================================================================== */

  function getMarkdown() {
    return state.mode === "rich" ? serializeEditor() : text.value;
  }

  function ensureTrailingParagraph() {
    const last = editor.lastElementChild;
    if (!last || !["P", "H1", "H2", "H3"].includes(last.tagName)) {
      const p = el("p");
      p.append(el("br"));
      editor.append(p);
    }
  }

  function setEditorContent(markdown) {
    editor.replaceChildren(renderMarkdown(markdown));
    if (!editor.firstChild) {
      const p = el("p");
      p.append(el("br"));
      editor.append(p);
    }
    ensureTrailingParagraph();
  }

  function setStatus(message, dirty) {
    const status = $("note-status");
    status.textContent = message;
    status.classList.toggle("dirty", Boolean(dirty));
  }

  function markDirty() {
    state.dirty = true;
    state.revision += 1;
    setStatus(SA.t("notes.unsaved"), true);
  }

  const drawingBoard = SADrawing.createBoard("note-drawing", markDirty);

  /* ---- selection helpers ------------------------------------------------ */

  function selectionInEditor() {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    return editor.contains(selection.anchorNode) ? selection : null;
  }

  function closestIn(node, selector) {
    let current = node && node.nodeType === 3 ? node.parentElement : node;
    while (current && current !== editor) {
      if (current.matches && current.matches(selector)) return current;
      current = current.parentElement;
    }
    return null;
  }

  function currentBlock(selection) {
    return closestIn(selection.anchorNode, "p, div, h1, h2, h3, li, blockquote, pre");
  }

  function placeCaret(node, offset) {
    const range = document.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function caretToStart(node) {
    placeCaret(node, 0);
  }

  /* ---- rich commands ---------------------------------------------------- */

  function command(name, value) {
    editor.focus();
    document.execCommand(name, false, value);
  }

  function toggleBlock(tag) {
    const selection = selectionInEditor();
    if (!selection) return;
    const block = closestIn(selection.anchorNode, "h1, h2, h3");
    command("formatBlock", block && block.tagName.toLowerCase() === tag ? "<p>" : "<" + tag + ">");
  }

  function toTask(item) {
    if (item.classList.contains("task")) {
      item.classList.remove("task");
      const label = item.querySelector(":scope > .task-text");
      item.querySelector(":scope > input")?.remove();
      if (label) label.replaceWith(...label.childNodes);
      return;
    }
    item.classList.add("task");
    const box = el("input");
    box.type = "checkbox";
    box.contentEditable = "false";
    const label = el("span", "task-text");
    const nested = [...item.children].filter((child) => child.tagName === "UL" || child.tagName === "OL");
    while (item.firstChild && !nested.includes(item.firstChild)) label.append(item.firstChild);
    clearBlock(label);
    item.prepend(box, label);
  }

  const TEXT_BLOCKS = new Set(["P", "DIV", "H1", "H2", "H3"]);

  function selectedTopBlocks(selection) {
    const range = selection.getRangeAt(0);
    return [...editor.children].filter((child) => range.intersectsNode(child));
  }

  // Run a DOM restructuring while keeping the caret in the same text node.
  function keepCaret(selection, fallback, work) {
    const node = selection.anchorNode;
    const offset = selection.anchorOffset;
    const result = work();
    if (node && node.nodeType === 3 && editor.contains(node)) placeCaret(node, offset);
    else if (fallback) {
      const target = typeof fallback === "function" ? fallback(result) : fallback;
      if (target) caretToStart(target);
    }
    markDirty();
    return result;
  }

  function listFromBlocks(tag, blocks) {
    const list = el(tag.toLowerCase());
    blocks.forEach((block) => {
      const item = el("li");
      if (block.tagName === "UL" || block.tagName === "OL") return;
      while (block.firstChild) item.append(block.firstChild);
      if (!item.firstChild) item.append(el("br"));
      list.append(item);
    });
    blocks[0].before(list);
    blocks.forEach((block) => block.remove());
    return list;
  }

  function listToParagraphs(list) {
    const pieces = [];
    for (const item of list.children) {
      const p = el("p");
      for (const child of [...item.childNodes]) {
        if (child.nodeType === 1 && (child.tagName === "UL" || child.tagName === "OL")) continue;
        if (child.nodeType === 1 && child.tagName === "INPUT") continue;
        if (child.nodeType === 1 && child.classList.contains("task-text")) p.append(...child.childNodes);
        else p.append(child);
      }
      if (!p.firstChild) p.append(el("br"));
      pieces.push(p);
    }
    list.replaceWith(...pieces);
    return pieces[0];
  }

  function toggleList(tag) {
    const selection = selectionInEditor();
    if (!selection) { editor.focus(); return null; }
    const blocks = selectedTopBlocks(selection);
    if (blocks.length === 0) return null;
    const first = blocks[0];

    if (first.tagName === "UL" || first.tagName === "OL") {
      return keepCaret(selection, (r) => r, () => {
        if (first.tagName === tag) return listToParagraphs(first);
        const swapped = el(tag.toLowerCase());
        swapped.append(...first.childNodes);
        first.replaceWith(swapped);
        return swapped.firstElementChild;
      });
    }
    const convertible = blocks.filter((block) => TEXT_BLOCKS.has(block.tagName));
    if (convertible.length === 0) return null;
    return keepCaret(selection, (list) => list.firstElementChild, () => listFromBlocks(tag, convertible)).firstElementChild;
  }

  function toggleTask() {
    const selection = selectionInEditor();
    if (!selection) { editor.focus(); return; }
    let item = closestIn(selection.anchorNode, "li");
    if (!item) item = toggleList("UL");
    if (!item) return;
    toTask(item);
    caretToStart(item.querySelector(":scope > .task-text") || item);
    markDirty();
  }

  function toggleQuote() {
    const selection = selectionInEditor();
    if (!selection) { editor.focus(); return; }
    const blocks = selectedTopBlocks(selection);
    if (blocks.length === 0) return;
    const first = blocks[0];
    if (first.tagName === "BLOCKQUOTE") {
      keepCaret(selection, first.firstElementChild, () => {
        const children = [...first.childNodes];
        const loose = children.every((child) => child.nodeType === 3 || !BLOCK_TAGS.has(child.tagName));
        if (loose) {
          const p = el("p");
          p.append(...first.childNodes);
          if (!p.firstChild) p.append(el("br"));
          first.replaceWith(p);
        } else first.replaceWith(...first.childNodes);
      });
      return;
    }
    const wrappable = blocks.filter((block) => TEXT_BLOCKS.has(block.tagName) || block.tagName === "UL" || block.tagName === "OL");
    if (wrappable.length === 0) return;
    keepCaret(selection, wrappable[0], () => {
      const quote = el("blockquote");
      wrappable[0].before(quote);
      wrappable.forEach((block) => quote.append(block));
    });
  }

  function toggleCode() {
    const selection = selectionInEditor();
    if (!selection) { editor.focus(); return; }
    const existing = closestIn(selection.anchorNode, "code");
    if (existing) {
      existing.replaceWith(...existing.childNodes);
      markDirty();
      return;
    }
    if (selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const code = el("code");
    code.textContent = range.toString();
    range.deleteContents();
    range.insertNode(code);
    const tail = document.createTextNode("\u200b");
    code.after(tail);
    placeCaret(tail, 1);
    markDirty();
  }

  function insertLinkRich() {
    const selection = selectionInEditor();
    if (!selection || selection.isCollapsed) {
      SA.toast(SA.t("notes.select_text"), "error");
      editor.focus();
      return;
    }
    const existing = closestIn(selection.anchorNode, "a");
    const range = selection.getRangeAt(0).cloneRange();
    const answer = window.prompt(SA.t("notes.link_address"), existing ? existing.getAttribute("href") : "https://");
    if (answer === null) return;
    editor.focus();
    selection.removeAllRanges();
    selection.addRange(range);
    if (!answer.trim()) {
      command("unlink");
      return;
    }
    const url = safeUrl(answer);
    if (!url) {
      SA.toast(SA.t("notes.invalid_link"), "error");
      return;
    }
    command("createLink", url);
  }

  function insertRuleRich() {
    command("insertHorizontalRule");
    ensureTrailingParagraph();
    markDirty();
  }

  const RICH_TOOLS = {
    bold: () => command("bold"),
    italic: () => command("italic"),
    strike: () => command("strikeThrough"),
    code: toggleCode,
    h1: () => toggleBlock("h1"),
    h2: () => toggleBlock("h2"),
    h3: () => toggleBlock("h3"),
    bullet: () => toggleList("UL"),
    ordered: () => toggleList("OL"),
    task: toggleTask,
    quote: toggleQuote,
    link: insertLinkRich,
    rule: insertRuleRich,
  };

  /* ---- Markdown source-mode commands (textarea) ------------------------- */

  function sourceInput() {
    text.focus();
    markDirty();
  }

  function wrapSelection(marker) {
    const start = text.selectionStart;
    const end = text.selectionEnd;
    const value = text.value;
    const before = value.slice(Math.max(0, start - marker.length), start);
    const after = value.slice(end, end + marker.length);
    if (end > start && before === marker && after === marker) {
      text.value = value.slice(0, start - marker.length) + value.slice(start, end) + value.slice(end + marker.length);
      text.setSelectionRange(start - marker.length, end - marker.length);
    } else {
      text.value = value.slice(0, start) + marker + value.slice(start, end) + marker + value.slice(end);
      text.setSelectionRange(start + marker.length, end + marker.length);
    }
    sourceInput();
  }

  function toggleLinePrefix(prefix) {
    const value = text.value;
    const selectionStart = text.selectionStart;
    const selectionEnd = text.selectionEnd;
    const blockStart = value.lastIndexOf("\n", selectionStart - 1) + 1;
    let blockEnd = value.indexOf("\n", selectionEnd);
    if (blockEnd === -1) blockEnd = value.length;
    if (selectionEnd > selectionStart && value[selectionEnd - 1] === "\n") blockEnd -= 1;
    const lines = value.slice(blockStart, blockEnd).split("\n");
    const allHave = lines.every((line) => line.startsWith(prefix));
    const isHeading = /^#{1,3} /.test(prefix);
    const replacement = lines.map((line) => {
      if (allHave) return line.slice(prefix.length);
      if (line.startsWith(prefix)) return line;
      return prefix + (isHeading ? line.replace(/^#{1,3} /, "") : line);
    }).join("\n");
    text.value = value.slice(0, blockStart) + replacement + value.slice(blockEnd);
    text.setSelectionRange(blockStart, blockStart + replacement.length);
    sourceInput();
  }

  function insertLinkSource() {
    const start = text.selectionStart;
    const end = text.selectionEnd;
    const value = text.value;
    const label = value.slice(start, end) || "text";
    text.value = value.slice(0, start) + "[" + label + "](https://)" + value.slice(end);
    const urlStart = start + label.length + 3;
    text.setSelectionRange(urlStart, urlStart + "https://".length);
    sourceInput();
  }

  function insertRuleSource() {
    const start = text.selectionStart;
    const value = text.value;
    const insert = (start > 0 && value[start - 1] !== "\n" ? "\n" : "") + "---\n";
    text.value = value.slice(0, start) + insert + value.slice(start);
    text.setSelectionRange(start + insert.length, start + insert.length);
    sourceInput();
  }

  function openRubyDialog() {
    let selected;
    let range = null;
    let start = 0;
    let end = 0;
    if (state.mode === "rich") {
      const selection = selectionInEditor();
      if (selection && !selection.isCollapsed) {
        range = selection.getRangeAt(0).cloneRange();
        if (range.startContainer !== range.endContainer || range.startContainer.nodeType !== 3 ||
            closestIn(range.startContainer, "ruby, code, pre")) range = null;
      }
      selected = range ? range.toString() : "";
    } else {
      start = text.selectionStart;
      end = text.selectionEnd;
      selected = text.value.slice(start, end);
      const before = text.value.slice(0, start);
      const lineStart = before.lastIndexOf("\n") + 1;
      const nextLine = text.value.indexOf("\n", end);
      const line = text.value.slice(lineStart, nextLine === -1 ? text.value.length : nextLine);
      const fenced = before.slice(0, lineStart).split("\n").filter((part) => /^```/.test(part)).length % 2 !== 0;
      const insideRuby = before.lastIndexOf("<ruby>") > before.lastIndexOf("</ruby>");
      if (/[\\`*~[\]<>\r\n]/.test(selected) || line.includes("`") || fenced || insideRuby) selected = "";
    }
    if (!selected || !selected.trim() || /[\r\n]/.test(selected)) {
      SA.toast(SA.t("notes.ruby_select"), "error");
      return;
    }
    rubySelection = { mode: state.mode, current: state.current, revision: state.revision, selected, range, start, end };
    $("note-ruby-base").textContent = selected;
    $("note-ruby-reading").value = "";
    $("note-ruby-dialog").showModal();
    $("note-ruby-reading").focus();
  }

  function insertRuby(event) {
    event.preventDefault();
    const reading = $("note-ruby-reading").value.trim();
    if (!reading) {
      SA.toast(SA.t("notes.ruby_required"), "error");
      return;
    }
    const saved = rubySelection;
    if (!saved || state.mode !== saved.mode || state.current !== saved.current || state.revision !== saved.revision) {
      SA.toast(SA.t("notes.ruby_changed"), "error");
      $("note-ruby-dialog").close();
      return;
    }
    if (saved.mode === "rich") {
      const ruby = SANoteMarkdown.rubyElement(saved.selected, reading);
      saved.range.deleteContents();
      saved.range.insertNode(ruby);
      const parent = ruby.parentNode;
      const offset = [...parent.childNodes].indexOf(ruby) + 1;
      $("note-ruby-dialog").close();
      editor.focus();
      placeCaret(parent, offset);
      markDirty();
    } else {
      const replacement = SANoteMarkdown.rubyMarkdown(saved.selected, reading);
      text.value = text.value.slice(0, saved.start) + replacement + text.value.slice(saved.end);
      $("note-ruby-dialog").close();
      text.focus();
      text.setSelectionRange(saved.start + replacement.length, saved.start + replacement.length);
      markDirty();
    }
  }

  const SOURCE_TOOLS = {
    bold: () => wrapSelection("**"),
    italic: () => wrapSelection("*"),
    strike: () => wrapSelection("~~"),
    code: () => wrapSelection("`"),
    h1: () => toggleLinePrefix("# "),
    h2: () => toggleLinePrefix("## "),
    h3: () => toggleLinePrefix("### "),
    bullet: () => toggleLinePrefix("- "),
    ordered: () => toggleLinePrefix("1. "),
    task: () => toggleLinePrefix("- [ ] "),
    quote: () => toggleLinePrefix("> "),
    link: insertLinkSource,
    rule: insertRuleSource,
  };

  /* ---- Markdown shortcuts while typing --------------------------------- */

  function textBeforeCaret(block, selection) {
    const range = document.createRange();
    range.selectNodeContents(block);
    range.setEnd(selection.anchorNode, selection.anchorOffset);
    return range;
  }

  // An element with no visible content needs a <br> or the caret cannot sit in it.
  function clearBlock(block) {
    if (!block.textContent.replace(/\u200b/g, "") && !block.querySelector("br")) {
      block.replaceChildren(el("br"));
    }
  }

  function blockShortcut() {
    const selection = selectionInEditor();
    if (!selection || !selection.isCollapsed) return false;
    const block = currentBlock(selection);
    if (!block || block.tagName === "PRE") return false;
    const range = textBeforeCaret(block, selection);
    const marker = range.toString().replace(/\u200b/g, "");
    const inList = block.tagName === "LI";

    let action = null;
    if (!inList && /^#{1,3}$/.test(marker)) action = () => command("formatBlock", "<h" + marker.length + ">");
    else if (!inList && /^[-*+]$/.test(marker)) action = () => toggleList("UL");
    else if (!inList && /^\d+\.$/.test(marker)) action = () => toggleList("OL");
    else if (!inList && marker === ">") action = toggleQuote;
    else if (inList && /^\[[ xX]?\]$/.test(marker) && !block.classList.contains("task")) {
      const checked = /x/i.test(marker);
      action = () => {
        toTask(block);
        const box = block.querySelector(":scope > input");
        if (box) box.checked = checked;
        caretToStart(block.querySelector(":scope > .task-text") || block);
        markDirty();
      };
    }
    if (!action) return false;

    range.deleteContents();
    clearBlock(block);
    caretToStart(block);
    action();
    return true;
  }

  function ruleShortcut() {
    const selection = selectionInEditor();
    if (!selection || !selection.isCollapsed) return false;
    const block = currentBlock(selection);
    if (!block || block.tagName !== "P" || !/^(---|___)$/.test(block.textContent.trim())) return false;
    const next = el("p");
    next.append(el("br"));
    block.replaceWith(el("hr"), next);
    caretToStart(next);
    markDirty();
    return true;
  }

  function codeFenceShortcut() {
    const selection = selectionInEditor();
    if (!selection || !selection.isCollapsed) return false;
    const block = currentBlock(selection);
    if (!block || block.tagName !== "P" || block.textContent.trim() !== "```") return false;
    const pre = el("pre");
    pre.append(el("br"));
    block.replaceWith(pre);
    ensureTrailingParagraph();
    caretToStart(pre);
    markDirty();
    return true;
  }

  const INLINE_TYPED = /(?<![*\\])(\*\*\*|\*\*|~~|`|\*)([^\s*~`](?:[^*~`]*[^\s*~`])?)\1$/;

  function inlineShortcut() {
    const selection = selectionInEditor();
    if (!selection || !selection.isCollapsed || selection.anchorNode.nodeType !== 3) return;
    const node = selection.anchorNode;
    if (closestIn(node, "code, pre")) return;
    const before = node.nodeValue.slice(0, selection.anchorOffset);
    const match = INLINE_TYPED.exec(before);
    if (!match) return;

    const marker = match[1];
    const body = match[2].replace(/\u200b/g, "");
    const middle = node.splitText(selection.anchorOffset - match[0].length);
    const tail = middle.splitText(match[0].length);
    middle.remove();

    let element;
    if (marker === "`") {
      element = el("code");
      element.textContent = body;
    } else if (marker === "~~") {
      element = el("del");
      element.textContent = body;
    } else if (marker === "*") {
      element = el("em");
      element.textContent = body;
    } else {
      element = el("strong");
      if (marker === "***") {
        const inner = el("em");
        inner.textContent = body;
        element.append(inner);
      } else element.textContent = body;
    }
    tail.before(element);
    if (!tail.nodeValue) tail.nodeValue = "\u200b";
    placeCaret(tail, tail.nodeValue === "\u200b" ? 1 : 0);
    markDirty();
  }

  function newTaskItem(current) {
    const label = current.querySelector(":scope > .task-text");
    const next = el("li", "task");
    const box = el("input");
    box.type = "checkbox";
    box.contentEditable = "false";
    const nextLabel = el("span", "task-text");
    const selection = selectionInEditor();
    if (selection && label && label.contains(selection.anchorNode)) {
      const range = document.createRange();
      range.setStart(selection.anchorNode, selection.anchorOffset);
      range.setEnd(label, label.childNodes.length);
      nextLabel.append(range.extractContents());
    }
    clearBlock(nextLabel);
    if (label) clearBlock(label);
    next.append(box, nextLabel);
    current.after(next);
    caretToStart(nextLabel);
  }

  function handleEnter(event) {
    const selection = selectionInEditor();
    if (!selection) return;
    if (!event.shiftKey && !event.isComposing && (codeFenceShortcut() || ruleShortcut())) {
      event.preventDefault();
      return;
    }
    const item = closestIn(selection.anchorNode, "li.task");
    if (!item || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    const label = item.querySelector(":scope > .task-text");
    const empty = !label || label.textContent.replace(/\u200b/g, "").trim() === "";
    if (empty) {
      const list = item.parentElement;
      const p = el("p");
      p.append(el("br"));
      if (list.children.length === 1) list.replaceWith(p);
      else {
        item.remove();
        list.after(p);
      }
      caretToStart(p);
    } else {
      newTaskItem(item);
    }
    markDirty();
  }

  /* ---- toolbar state ---------------------------------------------------- */

  function refreshToolbar() {
    const buttons = $("note-toolbar").querySelectorAll("[data-tool]");
    const selection = state.mode === "rich" ? selectionInEditor() : null;
    const active = new Set();
    if (selection) {
      const query = (name) => { try { return document.queryCommandState(name); } catch (error) { return false; } };
      if (query("bold")) active.add("bold");
      if (query("italic")) active.add("italic");
      if (query("strikeThrough")) active.add("strike");
      const node = selection.anchorNode;
      if (closestIn(node, "code")) active.add("code");
      for (const level of [1, 2, 3]) if (closestIn(node, "h" + level)) active.add("h" + level);
      if (closestIn(node, "ul:not(:has(li.task)) li")) active.add("bullet");
      if (closestIn(node, "ol li")) active.add("ordered");
      if (closestIn(node, "li.task")) active.add("task");
      if (closestIn(node, "blockquote")) active.add("quote");
      if (closestIn(node, "a")) active.add("link");
    }
    for (const button of buttons) button.classList.toggle("active", active.has(button.dataset.tool));
  }

  /* ---- list / modes ------------------------------------------------------ */

  function renderList() {
    const list = $("note-list");
    list.replaceChildren();
    $("note-count").textContent = state.items.length;
    if (state.items.length === 0) {
      const empty = document.createElement("p");
      empty.className = "placeholder-text";
      empty.style.padding = "10px 12px";
      empty.textContent = SA.t("notes.none");
      list.append(empty);
      return;
    }
    for (const item of state.items) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "note-item" + (item.name === state.current ? " active" : "");
      const name = document.createElement("strong");
      name.textContent = item.title;
      const date = document.createElement("span");
      date.textContent = SA.t("notes.created_on", { date: item.date || "—" }) + " · " + SA.t(item.kind === "drawing" ? "notes.drawing_type" : "notes.text_type");
      button.append(name, date);
      button.addEventListener("click", () => openNote(item.name));
      list.append(button);
    }
  }

  async function loadList() {
    const data = await SA.api("/api/notes");
    state.items = data.notes;
    renderList();
  }

  async function confirmDiscard() {
    if (!state.dirty) return true;
    return SA.confirm({
      title: SA.t("notes.discard_title"),
      message: SA.t("notes.discard_message"),
      confirmText: SA.t("notes.discard")
    });
  }

  function applyNote(note, kind = "text") {
    const noteKind = note ? note.kind : kind;
    const content = note ? note.content : "";
    if (noteKind === "drawing") drawingBoard.load(note ? content : null);
    state.current = note ? note.name : null;
    state.kind = noteKind;
    state.dirty = false;
    state.revision += 1;
    title.value = note ? note.title : "";
    $("note-toolbar").hidden = noteKind === "drawing";
    $("note-text-body").hidden = noteKind === "drawing";
    $("note-drawing-board").hidden = noteKind !== "drawing";
    $("note-ai-open").hidden = noteKind === "drawing";
    if (noteKind === "text") {
      text.value = content;
      setEditorContent(content);
      if (serializeEditor() !== content && state.mode === "rich") {
        showMode("source");
        SA.toast(SA.t("notes.source_for_compatibility"));
      }
    }
    setStatus(note ? SA.t("notes.saved_status") : "", false);
    renderList();
  }

  async function openNote(name) {
    if (state.saving) { SA.toast(SA.t("common.saving")); return; }
    if (name === state.current && !state.dirty) return;
    if (!(await confirmDiscard())) return;
    try {
      const data = await SA.api("/api/notes/" + encodeURIComponent(name));
      applyNote(data.note);
    } catch (error) {
      SA.toast(error.message, "error");
    }
  }

  async function newNote() {
    if (state.saving) { SA.toast(SA.t("common.saving")); return; }
    if (!(await confirmDiscard())) return;
    $("note-type-dialog").showModal();
  }

  function chooseType(kind) {
    $("note-type-dialog").close();
    applyNote(null, kind);
    title.focus();
  }

  function showMode(mode) {
    state.mode = mode;
    for (const button of $("note-mode").querySelectorAll("[data-mode]")) {
      button.classList.toggle("active", button.dataset.mode === mode);
    }
    text.hidden = mode !== "source";
    editor.hidden = mode !== "rich";
    if (mode === "source") text.focus();
    else editor.focus();
    refreshToolbar();
  }

  async function setMode(mode) {
    if (mode === state.mode) return;
    if (mode === "source") {
      text.value = serializeEditor();
    } else {
      setEditorContent(text.value);
      if (serializeEditor() !== text.value) {
        const ok = await SA.confirm({
          title: SA.t("notes.rich_loss_title"),
          message: SA.t("notes.rich_loss_message"),
          confirmText: SA.t("notes.rich_loss_confirm"),
        });
        if (!ok) return;
        markDirty();
      }
    }
    showMode(mode);
  }

  /* ---- save / delete ---------------------------------------------------- */

  async function save() {
    if (state.saving || $("note-type-dialog").open) return;
    const noteTitle = title.value.trim();
    if (!noteTitle) {
      SA.toast(SA.t("notes.enter_title"), "error");
      title.focus();
      return;
    }
    const button = $("note-save");
    const revision = state.revision;
    state.saving = true;
    SA.setBusy(button, true, SA.t("common.saving"));
    try {
      const data = await SA.api("/api/notes", {
        method: "POST",
        body: { title: noteTitle, content: state.kind === "drawing" ? drawingBoard.serialize() : getMarkdown(),
                old_name: state.current, kind: state.kind },
      });
      state.current = data.note.name;
      state.dirty = revision !== state.revision;
      setStatus(SA.t(state.dirty ? "notes.unsaved" : "notes.saved_status"), state.dirty);
      await loadList();
      SA.toast(SA.t("notes.saved_toast", { title: data.note.title }));
    } catch (error) {
      SA.toast(error.message, "error");
    } finally {
      state.saving = false;
      SA.setBusy(button, false);
    }
  }

  async function removeNote() {
    if (state.saving) { SA.toast(SA.t("common.saving")); return; }
    if (!state.current) {
      SA.toast(SA.t("notes.choose_first"), "error");
      return;
    }
    const ok = await SA.confirm({
      title: SA.t("notes.delete_title"),
      message: SA.t("notes.delete_message"),
      confirmText: SA.t("notes.delete_confirm"),
    });
    if (!ok) return;
    try {
      await SA.api("/api/notes/" + encodeURIComponent(state.current), { method: "DELETE" });
      state.current = null;
      state.dirty = false;
      applyNote(null);
      await loadList();
      SA.toast(SA.t("notes.deleted"));
    } catch (error) {
      SA.toast(error.message, "error");
    }
  }

  /* ---- AI writing ------------------------------------------------------- */

  function resetAiResult() {
    aiRequest += 1;
    if ($("note-ai-generate").disabled) SA.setBusy($("note-ai-generate"), false);
  }

  function openAiWriter() {
    if (state.kind !== "text" || state.saving) return;
    resetAiResult();
    $("note-ai-instruction").value = "";
    $("note-ai-dialog").showModal();
    $("note-ai-instruction").focus();
  }

  async function generateNote() {
    const instruction = $("note-ai-instruction").value.trim();
    if (!instruction) {
      SA.toast(SA.t("note_ai.required"), "error");
      $("note-ai-instruction").focus();
      return;
    }
    resetAiResult();
    const request = aiRequest;
    const snapshot = {
      revision: state.revision,
      current: state.current,
    };
    SA.setBusy($("note-ai-generate"), true, SA.t("note_ai.generating"));
    try {
      const data = await SA.api("/api/ai/note", {
        method: "POST",
        body: {
          title: title.value, filename: state.current || "", content: getMarkdown(),
          instruction, provider: "online",
        },
      });
      if (request !== aiRequest || !$("note-ai-dialog").open) return;
      if (state.revision !== snapshot.revision || state.current !== snapshot.current || state.kind !== "text") {
        throw new Error(SA.t("note_ai.changed"));
      }
      if (typeof data.text !== "string" || !data.text.trim() || !["append", "rewrite"].includes(data.mode)) {
        throw new Error(SA.t("note_ai.empty"));
      }
      applyAiResult(data.text, data.mode);
    } catch (error) {
      if (request === aiRequest && $("note-ai-dialog").open) SA.toast(error.message, "error");
    } finally {
      if (request === aiRequest) SA.setBusy($("note-ai-generate"), false);
    }
  }

  function applyAiResult(addition, mode) {
    const original = getMarkdown();
    const separator = !original || original.endsWith("\n\n") ? "" : original.endsWith("\n") ? "\n" : "\n\n";
    const result = mode === "rewrite" ? addition : original + separator + addition;
    text.value = result;
    if (state.mode === "rich") {
      setEditorContent(result);
      if (serializeEditor() !== result) {
        showMode("source");
        SA.toast(SA.t("notes.source_for_compatibility"));
      }
    }
    markDirty();
    $("note-ai-dialog").close();
  }

  /* ---- wiring ----------------------------------------------------------- */

  document.execCommand("defaultParagraphSeparator", false, "p");
  document.execCommand("styleWithCSS", false, false);

  text.addEventListener("input", markDirty);
  title.addEventListener("input", markDirty);
  $("new-note").addEventListener("click", newNote);
  $("note-type-cancel").addEventListener("click", () => $("note-type-dialog").close());
  $("note-type-text").addEventListener("click", () => chooseType("text"));
  $("note-type-drawing").addEventListener("click", () => chooseType("drawing"));
  $("note-save").addEventListener("click", save);
  $("note-delete").addEventListener("click", removeNote);
  $("note-ai-open").addEventListener("click", openAiWriter);
  $("note-ai-cancel").addEventListener("click", () => $("note-ai-dialog").close());
  $("note-ai-dialog").addEventListener("close", resetAiResult);
  $("note-ai-instruction").addEventListener("input", resetAiResult);
  $("note-ai-generate").addEventListener("click", generateNote);
  $("note-ruby-open").addEventListener("click", openRubyDialog);
  $("note-ruby-cancel").addEventListener("click", () => $("note-ruby-dialog").close());
  $("note-ruby-dialog").addEventListener("close", () => {
    if (!$("note-ruby-dialog").open) rubySelection = null;
  });
  $("note-ruby-form").addEventListener("submit", insertRuby);
  editor.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-drawing-action]");
    if (!button) return;
    const figure = button.closest(".note-drawing");
    if (!figure) return;
    if (button.dataset.drawingAction === "remove") {
      figure.remove();
      markDirty();
      return;
    }
    const source = await SADrawing.open(figure.dataset.drawing);
    if (source !== null) {
      figure.replaceWith(SADrawing.figure(source));
      markDirty();
    }
  });

  editor.addEventListener("input", (event) => {
    if (!editor.firstChild) setEditorContent("");
    markDirty();
    if (event.inputType === "insertText" && event.data && "*~`".includes(event.data)) inlineShortcut();
  });

  editor.addEventListener("change", (event) => {
    if (event.target.matches("input[type=checkbox]")) markDirty();
  });

  editor.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === " " && !event.metaKey && !event.ctrlKey && !event.altKey && blockShortcut()) {
      event.preventDefault();
      return;
    }
    if (event.key === "Enter") handleEnter(event);
    if (event.key === "Tab") {
      const selection = selectionInEditor();
      if (selection && closestIn(selection.anchorNode, "li")) {
        event.preventDefault();
        command(event.shiftKey ? "outdent" : "indent");
      }
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      insertLinkRich();
    }
  });

  editor.addEventListener("paste", (event) => {
    event.preventDefault();
    const pasted = (event.clipboardData || window.clipboardData).getData("text/plain").replace(/\r\n?/g, "\n");
    if (!pasted) return;
    if (!pasted.includes("\n") && !/[*`~#>[-]/.test(pasted)) {
      command("insertText", pasted);
      return;
    }
    const holder = el("div");
    holder.append(renderMarkdown(pasted));
    command("insertHTML", holder.innerHTML);
  });

  editor.addEventListener("drop", (event) => event.preventDefault());

  editor.addEventListener("click", (event) => {
    const anchor = event.target.closest("a");
    if (anchor && (event.metaKey || event.ctrlKey)) window.open(anchor.href, "_blank", "noopener,noreferrer");
  });

  editor.addEventListener("beforeinput", (event) => {
    if (event.inputType === "insertParagraph" || event.inputType === "insertLineBreak") ensureTrailingParagraph();
  });

  document.addEventListener("selectionchange", refreshToolbar);

  $("note-toolbar").addEventListener("mousedown", (event) => {
    if (event.target.closest("[data-tool], #note-ruby-open") && state.mode === "rich") event.preventDefault();
  });

  $("note-toolbar").addEventListener("click", (event) => {
    const button = event.target.closest("[data-tool]");
    if (!button) return;
    const tools = state.mode === "rich" ? RICH_TOOLS : SOURCE_TOOLS;
    const tool = tools[button.dataset.tool];
    if (!tool) return;
    tool();
    if (state.mode === "rich") {
      if (!editor.firstChild) setEditorContent("");
      markDirty();
      refreshToolbar();
    }
  });

  $("note-mode").addEventListener("click", (event) => {
    const button = event.target.closest("[data-mode]");
    if (button) setMode(button.dataset.mode);
  });

  document.addEventListener("keydown", (event) => {
    if ($("note-ai-dialog").open || $("note-ruby-dialog").open) return;
    if (!(event.metaKey || event.ctrlKey)) return;
    if (event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    save();
  });

  window.addEventListener("beforeunload", (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = "";
  });

  async function init() {
    try {
      await loadList();
      if (state.items.length > 0) await openNote(state.items[0].name);
      else applyNote(null);
    } catch (error) {
      SA.toast(error.message, "error");
    }
  }

  SA.ready.then(init);
})();
