(function () {
  "use strict";

  const WIDTH = 800;
  const HEIGHT = 480;
  const MIN_SIZE = 64;
  const MAX_SIZE = 4096;
  const dialog = document.getElementById("drawing-dialog");
  let resolveDialog = null;

  function parse(source) {
    let data;
    try { data = JSON.parse(source); } catch (error) { return null; }
    if (!data || ![1, 2].includes(data.version) || !Array.isArray(data.strokes) || data.strokes.length > 5000) return null;
    const boardWidth = data.version === 1 ? WIDTH : data.width;
    const boardHeight = data.version === 1 ? HEIGHT : data.height;
    if (![boardWidth, boardHeight].every((value) =>
      Number.isInteger(value) && value >= MIN_SIZE && value <= MAX_SIZE)) return null;
    let points = 0;
    for (const stroke of data.strokes) {
      if (!stroke || !/^#[0-9a-f]{6}$/i.test(stroke.color) ||
          typeof stroke.width !== "number" || stroke.width < 1 || stroke.width > 30 ||
          typeof stroke.erase !== "boolean" || !Array.isArray(stroke.points) || !stroke.points.length) return null;
      points += stroke.points.length;
      if (points > 100000 || !stroke.points.every((point) =>
        Array.isArray(point) && point.length === 2 &&
        point.every((value) => typeof value === "number" && Number.isFinite(value)) &&
        point[0] >= 0 && point[0] <= boardWidth && point[1] >= 0 && point[1] <= boardHeight
      )) return null;
    }
    return { version: 2, width: boardWidth, height: boardHeight, strokes: data.strokes };
  }

  function drawStroke(ctx, stroke) {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.globalCompositeOperation = stroke.erase ? "destination-out" : "source-over";
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.beginPath();
    const [x, y] = stroke.points[0];
    ctx.moveTo(x, y);
    if (stroke.points.length === 1) {
      ctx.arc(x, y, stroke.width / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      for (const point of stroke.points.slice(1)) ctx.lineTo(point[0], point[1]);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
  }

  function paint(target, lines) {
    const ctx = target.getContext("2d");
    ctx.clearRect(0, 0, target.width, target.height);
    for (const stroke of lines) drawStroke(ctx, stroke);
  }

  function createBoard(prefix, onChange = () => {}) {
    const canvas = document.getElementById(prefix + "-canvas");
    const color = document.getElementById(prefix + "-color");
    const width = document.getElementById(prefix + "-width");
    const eraser = document.getElementById(prefix + "-eraser");
    const pen = document.getElementById(prefix + "-pen");
    const viewport = document.getElementById(prefix + "-viewport");
    const canvasWidth = document.getElementById(prefix + "-canvas-width");
    const canvasHeight = document.getElementById(prefix + "-canvas-height");
    const board = prefix === "drawing" ? dialog : document.getElementById("note-drawing-board");
    const undoButton = document.getElementById(prefix + "-undo");
    const redoButton = document.getElementById(prefix + "-redo");
    const clearButton = document.getElementById(prefix + "-clear");
    const trackpadButton = document.getElementById(prefix + "-trackpad");
    let strokes = [];
    let undo = [];
    let redo = [];
    let active = null;
    let erase = false;
    let trackpadEnabled = false;
    let pointerPosition = null;
    const cursor = document.createElement("span");
    cursor.className = "drawing-brush-preview";
    cursor.hidden = true;
    cursor.setAttribute("aria-hidden", "true");
    viewport.append(cursor);

    function updateCursor() {
      const strokeWidth = Number(width.value);
      if (!pointerPosition || !Number.isInteger(strokeWidth) || strokeWidth < 1 || strokeWidth > 30) {
        cursor.hidden = true;
        return;
      }
      const rect = canvas.getBoundingClientRect();
      const { x, y } = pointerPosition;
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) {
        cursor.hidden = true;
        return;
      }
      cursor.style.left = (x - rect.left) + "px";
      cursor.style.top = (y - rect.top) + "px";
      cursor.style.width = (strokeWidth * rect.width / canvas.width) + "px";
      cursor.style.height = (strokeWidth * rect.height / canvas.height) + "px";
      cursor.style.background = erase ? "transparent" : color.value;
      cursor.hidden = false;
    }

    function moveCursor(event) {
      if (event.pointerType !== "mouse") return;
      pointerPosition = { x: event.clientX, y: event.clientY };
      updateCursor();
    }

    function setSize(boardWidth, boardHeight) {
      canvas.width = boardWidth;
      canvas.height = boardHeight;
      canvasWidth.value = String(boardWidth);
      canvasHeight.value = String(boardHeight);
      paint(canvas, strokes);
    }

    function selectEraser(value) {
      erase = value;
      eraser.setAttribute("aria-pressed", String(erase));
      eraser.classList.toggle("active", erase);
      pen.setAttribute("aria-pressed", String(!erase));
      pen.classList.toggle("active", !erase);
      updateCursor();
    }

    function point(event) {
      const rect = canvas.getBoundingClientRect();
      return [
        Math.max(0, Math.min(canvas.width, Math.round((event.clientX - rect.left) * canvas.width / rect.width))),
        Math.max(0, Math.min(canvas.height, Math.round((event.clientY - rect.top) * canvas.height / rect.height))),
      ];
    }

    function beginStroke(event, kind) {
      if (active) return false;
      const strokeWidth = Number(width.value);
      if (!Number.isInteger(strokeWidth) || strokeWidth < 1 || strokeWidth > 30) {
        SA.toast(SA.t("drawing.width_invalid"), "error");
        width.focus();
        return false;
      }
      active = { kind, pointer: event.pointerId, stroke: { color: color.value, width: strokeWidth, erase, points: [point(event)] } };
      redo = [];
      strokes.push(active.stroke);
      drawStroke(canvas.getContext("2d"), active.stroke);
      onChange();
      return true;
    }

    function extendStroke(event) {
      const previous = active.stroke.points[active.stroke.points.length - 1];
      const next = point(event);
      if (previous[0] === next[0] && previous[1] === next[1]) return;
      active.stroke.points.push(next);
      drawStroke(canvas.getContext("2d"), { ...active.stroke, points: [previous, next] });
      onChange();
    }

    function finishStroke() {
      if (!active) return;
      undo.push({ type: "stroke", stroke: active.stroke });
      active = null;
    }

    canvas.addEventListener("pointerdown", (event) => {
      if (active || event.button !== 0) return;
      event.preventDefault();
      moveCursor(event);
      if (!beginStroke(event, "pointer")) return;
      canvas.focus();
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", (event) => {
      moveCursor(event);
      if (!active) return;
      if (active.kind === "key" ? event.pointerType !== "mouse" : active.pointer !== event.pointerId) return;
      extendStroke(event);
    });
    function finish(event) {
      if (active && active.kind === "pointer" && active.pointer === event.pointerId) finishStroke();
    }
    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", finish);
    canvas.addEventListener("lostpointercapture", finish);
    canvas.addEventListener("pointerenter", moveCursor);
    canvas.addEventListener("pointerleave", () => {
      if (active && active.kind === "key") finishStroke();
      pointerPosition = null;
      updateCursor();
    });
    viewport.addEventListener("scroll", () => {
      if (active && active.kind === "key") finishStroke();
      updateCursor();
    });
    width.addEventListener("input", updateCursor);
    color.addEventListener("input", updateCursor);
    pen.addEventListener("click", () => selectEraser(false));
    eraser.addEventListener("click", () => selectEraser(true));
    trackpadButton.addEventListener("click", () => {
      if (active && active.kind === "key") finishStroke();
      trackpadEnabled = !trackpadEnabled;
      trackpadButton.setAttribute("aria-pressed", String(trackpadEnabled));
      trackpadButton.classList.toggle("active", trackpadEnabled);
    });
    undoButton.addEventListener("click", () => {
      if (active) return;
      const action = undo.pop();
      if (!action) return;
      if (action.type === "clear") strokes = action.strokes;
      else if (action.type === "stroke") strokes.pop();
      if (action.type === "size") setSize(action.oldWidth, action.oldHeight);
      else paint(canvas, strokes);
      redo.push(action);
      onChange();
    });
    redoButton.addEventListener("click", () => {
      if (active) return;
      const action = redo.pop();
      if (!action) return;
      if (action.type === "clear") strokes = [];
      else if (action.type === "stroke") strokes.push(action.stroke);
      if (action.type === "size") setSize(action.newWidth, action.newHeight);
      else paint(canvas, strokes);
      undo.push(action);
      onChange();
    });
    clearButton.addEventListener("click", () => {
      if (!strokes.length || active) return;
      undo.push({ type: "clear", strokes });
      redo = [];
      strokes = [];
      paint(canvas, strokes);
      onChange();
    });
    function resize() {
      const newWidth = Number(canvasWidth.value);
      const newHeight = Number(canvasHeight.value);
      if (active || ![newWidth, newHeight].every((value) =>
        Number.isInteger(value) && value >= MIN_SIZE && value <= MAX_SIZE) ||
        strokes.some((stroke) => stroke.points.some(([x, y]) =>
          (newWidth < canvas.width && x + stroke.width / 2 > newWidth) ||
          (newHeight < canvas.height && y + stroke.width / 2 > newHeight)))) {
        canvasWidth.value = String(canvas.width);
        canvasHeight.value = String(canvas.height);
        SA.toast(SA.t("drawing.size_invalid"), "error");
        return;
      }
      if (newWidth === canvas.width && newHeight === canvas.height) return;
      undo.push({ type: "size", oldWidth: canvas.width, oldHeight: canvas.height, newWidth, newHeight });
      redo = [];
      setSize(newWidth, newHeight);
      onChange();
    }
    canvasWidth.addEventListener("change", resize);
    canvasHeight.addEventListener("change", resize);
    function keyboardAvailable(event) {
      if (!viewport.getClientRects().length) return false;
      if (prefix === "drawing" ? !dialog.open : !!document.querySelector("dialog[open]")) return false;
      const target = event.target;
      return board.contains(target) && !target.isContentEditable &&
        !["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
    }
    document.addEventListener("keydown", (event) => {
      if (!keyboardAvailable(event) || event.altKey || event.isComposing) return;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && !event.repeat) {
        if (key !== "z" && (event.shiftKey || (key !== "r" && key !== "y"))) return;
        event.preventDefault();
        if (key === "z" && !event.shiftKey) undoButton.click();
        else redoButton.click();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.repeat || event.shiftKey) return;
      if (event.code === "KeyQ" && trackpadEnabled && pointerPosition && !active) {
        updateCursor();
        if (cursor.hidden) return;
        event.preventDefault();
        beginStroke({ clientX: pointerPosition.x, clientY: pointerPosition.y }, "key");
        return;
      }
      const actions = { "1": () => pen.click(), "2": () => eraser.click() };
      if (actions[event.key]) {
        event.preventDefault();
        actions[event.key]();
      }
    });
    document.addEventListener("keyup", (event) => {
      if (event.code === "KeyQ" && active && active.kind === "key") finishStroke();
    });
    window.addEventListener("blur", () => {
      if (active && active.kind === "key") finishStroke();
    });
    return {
      load(source) {
        const data = source === null ? { width: WIDTH, height: HEIGHT, strokes: [] } : parse(source);
        if (!data) throw new Error(SA.t("drawing.invalid"));
        strokes = data.strokes;
        undo = [];
        redo = [];
        active = null;
        pointerPosition = null;
        selectEraser(false);
        setSize(data.width, data.height);
        viewport.scrollLeft = 0;
        viewport.scrollTop = 0;
      },
      serialize() {
        const source = JSON.stringify({ version: 2, width: canvas.width, height: canvas.height, strokes });
        if (!parse(source)) throw new Error(SA.t("drawing.too_large"));
        return source;
      },
    };
  }

  const legacyBoard = createBoard("drawing");
  document.getElementById("drawing-cancel").addEventListener("click", () => dialog.close());
  document.getElementById("drawing-save").addEventListener("click", () => {
    let source;
    try {
      source = legacyBoard.serialize();
    } catch (error) {
      SA.toast(error.message, "error");
      return;
    }
    dialog.close();
    resolveDialog(source);
    resolveDialog = null;
  });
  dialog.addEventListener("close", () => {
    if (resolveDialog) resolveDialog(null);
    resolveDialog = null;
  });

  function figure(source) {
    const data = parse(source);
    if (!data) return null;
    const container = document.createElement("figure");
    container.className = "note-drawing";
    container.contentEditable = "false";
    container.dataset.drawing = source;
    const preview = document.createElement("canvas");
    preview.width = data.width;
    preview.height = data.height;
    preview.className = "drawing-canvas";
    preview.setAttribute("aria-label", SA.t("drawing.title"));
    paint(preview, data.strokes);
    const controls = document.createElement("figcaption");
    for (const action of ["edit", "remove"]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn sm";
      button.dataset.drawingAction = action;
      button.textContent = SA.t("drawing." + action);
      controls.append(button);
    }
    container.append(preview, controls);
    return container;
  }

  function open(source) {
    legacyBoard.load(source === undefined ? null : source);
    dialog.showModal();
    return new Promise((resolve) => { resolveDialog = resolve; });
  }

  window.SADrawing = { figure, open, createBoard };
})();
