(function () {
  "use strict";

  /* ========================================================================
     Markdown -> DOM (built with createElement/textContent only, never HTML)
     ===================================================================== */

  const INLINE_SOURCE = [
    "(`+)([^`\\n]+?)\\1",
    "\\\\([\\\\`*~\\[\\]#>+\\-.!_])",
    "\\*\\*\\*(?=\\S)([^\\n]+?)(?<=\\S)\\*\\*\\*",
    "\\*\\*(?=\\S)([^\\n]+?)(?<=\\S)\\*\\*",
    "~~(?=\\S)([^\\n]+?)(?<=\\S)~~",
    "\\[([^\\]\\n]*)\\]\\(([^)\\s\\n]*)\\)",
    "\\*(?=[^\\s*])([^\\n]*?)(?<=[^\\s*])\\*",
    "<ruby>((?:[^<&\\n]|&(?:amp|lt|gt);)+)<rt>((?:[^<&\\n]|&(?:amp|lt|gt);)+)</rt></ruby>",
  ].join("|");

  function safeUrl(url) {
    const trimmed = url.trim();
    return /^(https?:\/\/|mailto:)/i.test(trimmed) ? trimmed : null;
  }

  function el(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function escapeRubyText(value) {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function rubyMarkdown(base, reading) {
    return "<ruby>" + escapeRubyText(base) + "<rt>" + escapeRubyText(reading) + "</rt></ruby>";
  }

  function rubyElement(base, reading) {
    const ruby = el("ruby");
    ruby.contentEditable = "false";
    ruby.append(document.createTextNode(base));
    const rt = el("rt");
    rt.textContent = reading;
    ruby.append(rt);
    return ruby;
  }

  function unescapeRubyText(value) {
    return value.replace(/&(amp|lt|gt);/g, (entity) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">" })[entity]);
  }

  function appendInline(parent, source) {
    let last = 0;
    let match;
    // A fresh regex per call: recursion would otherwise reset a shared lastIndex and loop forever.
    const INLINE = new RegExp(INLINE_SOURCE, "g");
    while ((match = INLINE.exec(source))) {
      if (match.index > last) parent.append(source.slice(last, match.index));
      if (match[1]) {
        const code = el("code");
        code.textContent = match[2];
        parent.append(code);
      } else if (match[3]) {
        parent.append(match[3]);
      } else if (match[4] !== undefined) {
        const strong = el("strong");
        const em = el("em");
        appendInline(em, match[4]);
        strong.append(em);
        parent.append(strong);
      } else if (match[5] !== undefined) {
        const strong = el("strong");
        appendInline(strong, match[5]);
        parent.append(strong);
      } else if (match[6] !== undefined) {
        const del = el("del");
        appendInline(del, match[6]);
        parent.append(del);
      } else if (match[7] !== undefined) {
        const url = safeUrl(match[8]);
        if (url) {
          const anchor = el("a");
          anchor.href = url;
          anchor.target = "_blank";
          anchor.rel = "noopener noreferrer";
          appendInline(anchor, match[7]);
          parent.append(anchor);
        } else {
          parent.append(match[0]);
        }
      } else if (match[9] !== undefined) {
        const em = el("em");
        appendInline(em, match[9]);
        parent.append(em);
      } else if (match[10]) {
        parent.append(rubyElement(unescapeRubyText(match[10]), unescapeRubyText(match[11])));
      }
      last = match.index + match[0].length;
    }
    if (last < source.length) parent.append(source.slice(last));
  }

  const LIST_RE = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;
  const HR_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
  const HEADING_RE = /^(#{1,6})\s+(.*)$/;

  function isBlockStart(line) {
    return /^\s*$/.test(line)
      || /^```/.test(line)
      || HEADING_RE.test(line)
      || /^>\s?/.test(line)
      || LIST_RE.test(line)
      || HR_RE.test(line);
  }

  function parseList(lines, start) {
    const first = LIST_RE.exec(lines[start]);
    const base = first[1].length;
    const ordered = /^\d/.test(first[2]);
    const list = el(ordered ? "ol" : "ul");
    let index = start;
    let lastItem = null;
    while (index < lines.length) {
      const match = LIST_RE.exec(lines[index]);
      if (!match || HR_RE.test(lines[index])) break;
      const indent = match[1].length;
      if (indent < base) break;
      if (indent > base && lastItem) {
        const nested = parseList(lines, index);
        lastItem.append(nested.list);
        index = nested.next;
        continue;
      }
      if (/^\d/.test(match[2]) !== ordered) break;

      const item = el("li");
      const task = /^\[([ xX])\]\s+(.*)$/.exec(match[3]);
      if (task) {
        item.className = "task";
        const box = el("input");
        box.type = "checkbox";
        box.checked = task[1].toLowerCase() === "x";
        box.contentEditable = "false";
        const label = el("span", "task-text");
        appendInline(label, task[2]);
        item.append(box, label);
      } else {
        appendInline(item, match[3]);
      }
      list.append(item);
      lastItem = item;
      index += 1;
    }
    return { list, next: Math.max(index, start + 1) };
  }

  function renderBlocks(lines) {
    const fragment = document.createDocumentFragment();
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (/^\s*$/.test(line)) { index += 1; continue; }

      if (/^```/.test(line)) {
        const codeLines = [];
        const drawing = line === "```sa-drawing";
        index += 1;
        while (index < lines.length && !/^```/.test(lines[index])) {
          codeLines.push(lines[index]);
          index += 1;
        }
        index += 1;
        if (drawing) {
          const figure = SADrawing.figure(codeLines.join("\n"));
          if (figure) {
            fragment.append(figure);
            continue;
          }
        }
        const pre = el("pre");
        pre.textContent = codeLines.join("\n");
        if (!pre.textContent) pre.append(el("br"));
        fragment.append(pre);
        continue;
      }

      if (HR_RE.test(line)) {
        fragment.append(el("hr"));
        index += 1;
        continue;
      }

      const heading = HEADING_RE.exec(line);
      if (heading) {
        const node = el("h" + Math.min(3, heading[1].length));
        appendInline(node, heading[2].trim());
        if (!node.firstChild) node.append(el("br"));
        fragment.append(node);
        index += 1;
        continue;
      }

      if (/^>\s?/.test(line)) {
        const inner = [];
        while (index < lines.length && /^>\s?/.test(lines[index])) {
          inner.push(lines[index].replace(/^>\s?/, ""));
          index += 1;
        }
        const quote = el("blockquote");
        quote.append(renderBlocks(inner));
        fragment.append(quote);
        continue;
      }

      if (LIST_RE.test(line)) {
        const result = parseList(lines, index);
        fragment.append(result.list);
        index = result.next;
        continue;
      }

      const paragraph = el("p");
      let first = true;
      while (index < lines.length && !isBlockStart(lines[index])) {
        if (!first) paragraph.append(el("br"));
        appendInline(paragraph, lines[index].replace(/\s+$/, ""));
        first = false;
        index += 1;
      }
      if (first) { index += 1; continue; }
      fragment.append(paragraph);
    }
    return fragment;
  }

  function renderMarkdown(source) {
    const lines = source.replace(/\r\n?/g, "\n").replace(/\t/g, "  ").split("\n");
    return renderBlocks(lines);
  }

  /* ========================================================================
     DOM -> Markdown (only known tags are emitted, so pasted junk is dropped)
     ===================================================================== */

  const BLOCK_TAGS = new Set(["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "BLOCKQUOTE", "PRE", "HR", "LI", "FIGURE"]);

  function escapeText(value) {
    return value.replace(/([\\`*~[\]])/g, "\\$1");
  }

  function escapeLineStart(line) {
    return line
      .replace(/^(\s*)([#>+-])/, "$1\\$2")
      .replace(/^(\s*\d+)\./, "$1\\.");
  }

  function wrapMarker(marker, inner) {
    const parts = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
    return parts[2] ? parts[1] + marker + parts[2] + marker + parts[3] : inner;
  }

  function inlineNodes(nodes) {
    let out = "";
    for (const node of nodes) {
      if (node.nodeType === 3) {
        out += escapeText(node.nodeValue.replace(/\u200b/g, ""));
        continue;
      }
      if (node.nodeType !== 1) continue;
      const tag = node.tagName;
      if (tag === "BR") { out += "\n"; continue; }
      if (tag === "INPUT" || tag === "UL" || tag === "OL") continue;
      if (tag === "CODE") {
        const raw = node.textContent.replace(/\u200b/g, "");
        out += raw.trim() ? "`" + raw + "`" : raw;
        continue;
      }
      if (tag === "RUBY") {
        const reading = [...node.children].find((child) => child.tagName === "RT");
        const base = [...node.childNodes].filter((child) => child !== reading)
          .map((child) => child.textContent).join("").replace(/\u200b/g, "");
        const kana = reading ? reading.textContent.replace(/\u200b/g, "") : "";
        out += base && kana ? rubyMarkdown(base, kana) : escapeText(base);
        continue;
      }
      const inner = inlineNodes(node.childNodes);
      if (tag === "STRONG" || tag === "B") out += wrapMarker("**", inner);
      else if (tag === "EM" || tag === "I") out += wrapMarker("*", inner);
      else if (tag === "DEL" || tag === "S" || tag === "STRIKE") out += wrapMarker("~~", inner);
      else if (tag === "A") {
        const url = safeUrl(node.getAttribute("href") || "");
        out += url && inner.trim() ? "[" + inner + "](" + url + ")" : inner;
      } else out += inner;
    }
    return out;
  }

  function paragraphMd(nodes) {
    const value = inlineNodes(nodes).replace(/^\n+|\n+$/g, "");
    if (!value.trim()) return "";
    return value.split("\n").map((line) => escapeLineStart(line.replace(/\s+$/, ""))).join("\n");
  }

  function preText(node) {
    let out = "";
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += child.nodeValue.replace(/\u200b/g, "");
      else if (child.nodeType === 1) {
        if (child.tagName === "BR") out += "\n";
        else {
          const inner = preText(child);
          out += BLOCK_TAGS.has(child.tagName) && out && !out.endsWith("\n") ? "\n" + inner : inner;
        }
      }
    }
    return out;
  }

  function listMd(list, depth) {
    const ordered = list.tagName === "OL";
    const lines = [];
    let number = 1;
    for (const item of list.children) {
      if (item.tagName !== "LI") continue;
      const box = item.querySelector(":scope > input[type=checkbox]");
      const isTask = item.classList.contains("task") || Boolean(box);
      const content = [...item.childNodes].filter((n) => !(n.nodeType === 1 && ["UL", "OL", "INPUT"].includes(n.tagName)));
      const value = inlineNodes(content).replace(/\n+/g, " ").trim();
      let marker = ordered ? number + ". " : "- ";
      if (isTask) marker += box && box.checked ? "[x] " : "[ ] ";
      lines.push("  ".repeat(depth) + marker + value);
      number += 1;
      for (const child of item.children) {
        if (child.tagName === "UL" || child.tagName === "OL") lines.push(...listMd(child, depth + 1));
      }
    }
    return lines;
  }

  function blockMd(node) {
    const tag = node.tagName;
    if (tag === "FIGURE" && node.classList.contains("note-drawing")) {
      return "```sa-drawing\n" + node.dataset.drawing + "\n```";
    }
    if (/^H[1-6]$/.test(tag)) {
      const value = inlineNodes(node.childNodes).replace(/\n+/g, " ").trim();
      return value ? "#".repeat(Math.min(3, Number(tag[1]))) + " " + value : "";
    }
    if (tag === "UL" || tag === "OL") return listMd(node, 0).join("\n");
    if (tag === "BLOCKQUOTE") {
      const inner = blocksMd(node).join("\n\n");
      return inner ? inner.split("\n").map((line) => (line ? "> " + line : ">")).join("\n") : "";
    }
    if (tag === "PRE") return "```\n" + preText(node).replace(/\n$/, "") + "\n```";
    if (tag === "HR") return "---";
    if ([...node.children].some((child) => BLOCK_TAGS.has(child.tagName))) return blocksMd(node).join("\n\n");
    return paragraphMd(node.childNodes);
  }

  function blocksMd(container) {
    const out = [];
    let run = [];
    const flush = () => {
      const value = paragraphMd(run);
      run = [];
      if (value) out.push(value);
    };
    for (const child of container.childNodes) {
      if (child.nodeType === 1 && BLOCK_TAGS.has(child.tagName)) {
        flush();
        const value = blockMd(child);
        if (value) out.push(value);
      } else run.push(child);
    }
    flush();
    return out;
  }

  function serializeEditor(editor) {
    return blocksMd(editor).join("\n\n");
  }

  window.SANoteMarkdown = { safeUrl, el, BLOCK_TAGS, renderMarkdown, serializeEditor, rubyMarkdown, rubyElement };
})();
