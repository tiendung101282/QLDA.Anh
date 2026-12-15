export class SketchPad {
  constructor(canvasEl, options = {}) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d', { willReadFrequently: true });
    this.viewportEl = options.viewportEl || canvasEl.parentElement;
    this.sheetEl = options.sheetEl || canvasEl;

    this.width = 1200;
    this.height = 840;
    this.canvas.width = this.width;
    this.canvas.height = this.height;

    this.tool = 'pen'; // pen | line | curve | rect | circle | arrow | text | eraser | pan
    this.color = '#111827';
    this.lineWidth = 4;
    this.gridEnabled = true;

    // Zoom & pan state
    this.zoom = 1;
    this.minZoom = 1;
    this.maxZoom = 5;
    this.panX = 0;
    this.panY = 0;
    this.baseOffsetX = 0;
    this.baseOffsetY = 0;
    this.sheetW = 0;
    this.sheetH = 0;

    this.history = [];
    this.historyIndex = -1;
    this.maxHistory = 25;

    this.activePointers = new Map();
    this.isDrawing = false;
    this.isPanning = false;
    this.isPinching = false;
    this.startX = 0;
    this.startY = 0;
    this.lastX = 0;
    this.lastY = 0;
    this.panLastClientX = 0;
    this.panLastClientY = 0;
    this.pinchStartDist = 0;
    this.pinchStartZoom = 1;
    this.pinchStartPanX = 0;
    this.pinchStartPanY = 0;
    this.pinchStartMidX = 0;
    this.pinchStartMidY = 0;
    this.snapshotBeforeStroke = null;
    this.snapshotBeforePinch = null;
    this.curveState = null;

    this.onChange = options.onChange || (() => {});
    this.onZoomChange = options.onZoomChange || (() => {});
    this.onHint = options.onHint || (() => {});
    this.onTextRequest = options.onTextRequest || null;

    this._bindEvents();
    this.pushHistory();
    this.fitSheetToViewport();
  }

  setTool(toolName) {
    if (this.tool !== toolName) {
      this._cancelPendingCurve();
    }
    this.tool = toolName;
  }

  _cancelPendingCurve() {
    if (this.curveState && this.curveState.baseSnapshot) {
      this.ctx.putImageData(this.curveState.baseSnapshot, 0, 0);
    }
    this.curveState = null;
    this.isDrawing = false;
    this.snapshotBeforeStroke = null;
    this.snapshotBeforePinch = null;
    this.onHint('');
  }

  _getCoords(e) {
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = this.width / rect.width;
    const scaleY = this.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY
    };
  }

  fitSheetToViewport() {
    if (!this.viewportEl || !this.sheetEl) return;
    const vw = this.viewportEl.clientWidth;
    const vh = this.viewportEl.clientHeight;
    if (vw <= 0 || vh <= 0) return;

    const sheetW = Math.min(vw, vh * (this.width / this.height));
    const sheetH = sheetW * (this.height / this.width);
    this.sheetW = sheetW;
    this.sheetH = sheetH;
    this.sheetEl.style.width = `${sheetW}px`;
    this.sheetEl.style.height = `${sheetH}px`;

    this.baseOffsetX = (vw - sheetW) / 2;
    this.baseOffsetY = (vh - sheetH) / 2;
    this._applyTransform();
  }

  _clampPan() {
    if (!this.viewportEl || this.sheetW <= 0) return;
    if (this.zoom <= 1.001) {
      this.panX = 0;
      this.panY = 0;
      return;
    }
    const vw = this.viewportEl.clientWidth;
    const vh = this.viewportEl.clientHeight;
    const scaledW = this.sheetW * this.zoom;
    const scaledH = this.sheetH * this.zoom;
    const margin = 48;

    const minX = vw - this.baseOffsetX - scaledW - margin;
    const maxX = -this.baseOffsetX + margin;
    const minY = vh - this.baseOffsetY - scaledH - margin;
    const maxY = -this.baseOffsetY + margin;

    this.panX = Math.max(Math.min(this.panX, maxX), minX);
    this.panY = Math.max(Math.min(this.panY, maxY), minY);
  }

  _applyTransform() {
    this._clampPan();
    const tx = this.baseOffsetX + this.panX;
    const ty = this.baseOffsetY + this.panY;
    this.sheetEl.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${this.zoom})`;
    this.onZoomChange(this.zoom);
  }

  setZoom(newZoom, focusClientX = null, focusClientY = null) {
    const clamped = Math.max(this.minZoom, Math.min(this.maxZoom, newZoom));
    if (clamped <= 1.02) {
      this.zoom = 1;
      this.panX = 0;
      this.panY = 0;
      this._applyTransform();
      return;
    }

    const rect = this.viewportEl.getBoundingClientRect();
    const fx = (focusClientX !== null ? focusClientX : rect.left + rect.width / 2) - rect.left;
    const fy = (focusClientY !== null ? focusClientY : rect.top + rect.height / 2) - rect.top;

    const localX = (fx - (this.baseOffsetX + this.panX)) / this.zoom;
    const localY = (fy - (this.baseOffsetY + this.panY)) / this.zoom;

    this.zoom = clamped;
    this.panX = fx - this.baseOffsetX - localX * this.zoom;
    this.panY = fy - this.baseOffsetY - localY * this.zoom;
    this._applyTransform();
  }

  resetZoom() {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this._applyTransform();
  }

  _bindEvents() {
    const target = this.viewportEl;
    target.addEventListener('pointerdown', (e) => this._onDown(e));
    window.addEventListener('pointermove', (e) => this._onMove(e));
    window.addEventListener('pointerup', (e) => this._onUp(e));
    window.addEventListener('pointercancel', (e) => this._onUp(e));
    target.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey || e.metaKey || this.zoom > 1 || Math.abs(e.deltaY) > 0) {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.15 : 0.87;
          this.setZoom(this.zoom * factor, e.clientX, e.clientY);
        }
      },
      { passive: false }
    );
    window.addEventListener('resize', () => this.fitSheetToViewport());
  }

  _setupStroke(ctx) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (this.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineWidth = Math.max(18, this.lineWidth * 4);
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.lineWidth = this.lineWidth;
      ctx.strokeStyle = this.color;
      ctx.fillStyle = this.color;
    }
  }

  _getTwoPointers() {
    const arr = Array.from(this.activePointers.values());
    const p1 = arr[0];
    const p2 = arr[1];
    const dist = Math.hypot(p2.clientX - p1.clientX, p2.clientY - p1.clientY);
    const midX = (p1.clientX + p2.clientX) / 2;
    const midY = (p1.clientY + p2.clientY) / 2;
    return { dist, midX, midY };
  }

  async _onDown(e) {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    try {
      this.viewportEl.setPointerCapture(e.pointerId);
    } catch {}

    this.activePointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

    // Second finger starts pinch-zoom + 2-finger pan
    if (this.activePointers.size >= 2) {
      if (this.curveState) {
        this._cancelPendingCurve();
      } else if (this.isDrawing && this.snapshotBeforePinch) {
        this.ctx.putImageData(this.snapshotBeforePinch, 0, 0);
        this.ctx.globalCompositeOperation = 'source-over';
      }
      this.isDrawing = false;
      this.isPanning = false;
      this.snapshotBeforeStroke = null;
      this.snapshotBeforePinch = null;

      this.isPinching = true;
      const { dist, midX, midY } = this._getTwoPointers();
      this.pinchStartDist = Math.max(10, dist);
      this.pinchStartZoom = this.zoom;
      this.pinchStartPanX = this.panX;
      this.pinchStartPanY = this.panY;
      this.pinchStartMidX = midX;
      this.pinchStartMidY = midY;
      return;
    }

    if (this.tool === 'pan') {
      this.isPanning = true;
      this.panLastClientX = e.clientX;
      this.panLastClientY = e.clientY;
      return;
    }

    const { x, y } = this._getCoords(e);

    if (this.tool === 'text') {
      this.activePointers.delete(e.pointerId);
      let label = '';
      if (this.onTextRequest) {
        label = await this.onTextRequest();
      } else {
        label = window.prompt('Nhập ghi chú trên sơ đồ (VD: 5m x 20m, Đường 6m):') || '';
      }
      if (label && label.trim()) {
        this._drawTextLabel(label.trim(), x, y);
        this.pushHistory();
        this.onChange();
      }
      return;
    }

    // Step 2 of 2-step Bezier curve: bend midpoint to finger
    if (this.tool === 'curve' && this.curveState) {
      this.isDrawing = true;
      this.lastX = x;
      this.lastY = y;
      this.snapshotBeforeStroke = this.curveState.baseSnapshot;
      this.ctx.putImageData(this.curveState.baseSnapshot, 0, 0);
      this._drawCurvePreview(this.ctx, this.curveState, x, y, true);
      return;
    }

    // Save clean snapshot in case 2nd finger arrives milliseconds later to pinch-zoom
    this.snapshotBeforePinch = this.ctx.getImageData(0, 0, this.width, this.height);
    this.isDrawing = true;
    this.startX = x;
    this.startY = y;
    this.lastX = x;
    this.lastY = y;

    if (
      this.tool === 'line' ||
      this.tool === 'rect' ||
      this.tool === 'circle' ||
      this.tool === 'arrow' ||
      this.tool === 'curve'
    ) {
      this.snapshotBeforeStroke = this.snapshotBeforePinch;
    } else {
      this._setupStroke(this.ctx);
      this.ctx.beginPath();
      this.ctx.arc(x, y, this.ctx.lineWidth / 2, 0, Math.PI * 2);
      if (this.tool === 'eraser') {
        this.ctx.fillStyle = 'rgba(0,0,0,1)';
      }
      this.ctx.fill();
      this.ctx.beginPath();
      this.ctx.moveTo(x, y);
    }
  }

  _onMove(e) {
    if (!this.activePointers.has(e.pointerId)) return;
    this.activePointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });

    if (this.isPinching && this.activePointers.size >= 2) {
      e.preventDefault();
      const { dist, midX, midY } = this._getTwoPointers();
      const newZoom = Math.max(
        this.minZoom,
        Math.min(this.maxZoom, this.pinchStartZoom * (dist / this.pinchStartDist))
      );

      const rect = this.viewportEl.getBoundingClientRect();
      const startFx = this.pinchStartMidX - rect.left;
      const startFy = this.pinchStartMidY - rect.top;
      const curFx = midX - rect.left;
      const curFy = midY - rect.top;

      const localX = (startFx - (this.baseOffsetX + this.pinchStartPanX)) / this.pinchStartZoom;
      const localY = (startFy - (this.baseOffsetY + this.pinchStartPanY)) / this.pinchStartZoom;

      this.zoom = newZoom;
      if (this.zoom <= 1.02) {
        this.zoom = 1;
        this.panX = 0;
        this.panY = 0;
      } else {
        this.panX = curFx - this.baseOffsetX - localX * this.zoom;
        this.panY = curFy - this.baseOffsetY - localY * this.zoom;
      }
      this._applyTransform();
      return;
    }

    if (this.isPanning) {
      e.preventDefault();
      this.panX += e.clientX - this.panLastClientX;
      this.panY += e.clientY - this.panLastClientY;
      this.panLastClientX = e.clientX;
      this.panLastClientY = e.clientY;
      this._applyTransform();
      return;
    }

    if (!this.isDrawing) return;
    e.preventDefault();
    const { x, y } = this._getCoords(e);

    if (this.tool === 'pen' || this.tool === 'eraser') {
      this._setupStroke(this.ctx);
      const midX = (this.lastX + x) / 2;
      const midY = (this.lastY + y) / 2;
      this.ctx.beginPath();
      this.ctx.moveTo(this.lastX, this.lastY);
      this.ctx.quadraticCurveTo(this.lastX, this.lastY, midX, midY);
      this.ctx.lineTo(x, y);
      this.ctx.stroke();
      this.lastX = x;
      this.lastY = y;
    } else if (this.tool === 'curve' && this.curveState) {
      this.lastX = x;
      this.lastY = y;
      this.ctx.putImageData(this.curveState.baseSnapshot, 0, 0);
      this._drawCurvePreview(this.ctx, this.curveState, x, y, true);
    } else if (this.snapshotBeforeStroke) {
      this.lastX = x;
      this.lastY = y;
      this.ctx.putImageData(this.snapshotBeforeStroke, 0, 0);
      this._drawShape(this.ctx, this.tool, this.startX, this.startY, x, y, true);
    }
  }

  _onUp(e) {
    if (!this.activePointers.has(e.pointerId)) return;
    this.activePointers.delete(e.pointerId);

    if (this.isPinching) {
      if (this.activePointers.size < 2) {
        this.isPinching = false;
      }
      return;
    }

    if (this.isPanning) {
      if (this.activePointers.size === 0) {
        this.isPanning = false;
      }
      return;
    }

    if (!this.isDrawing) return;
    this.isDrawing = false;

    if (this.tool === 'curve' && !this.curveState) {
      const dist = Math.hypot(this.lastX - this.startX, this.lastY - this.startY);
      if (dist < 8) {
        if (this.snapshotBeforeStroke) this.ctx.putImageData(this.snapshotBeforeStroke, 0, 0);
        this.snapshotBeforeStroke = null;
        this.snapshotBeforePinch = null;
        return;
      }
      this.curveState = {
        x1: this.startX,
        y1: this.startY,
        x2: this.lastX,
        y2: this.lastY,
        baseSnapshot: this.snapshotBeforeStroke
      };
      const midX = (this.startX + this.lastX) / 2;
      const midY = (this.startY + this.lastY) / 2;
      this.ctx.putImageData(this.curveState.baseSnapshot, 0, 0);
      this._drawCurvePreview(this.ctx, this.curveState, midX, midY, true);
      this.snapshotBeforeStroke = null;
      this.snapshotBeforePinch = null;
      this.onHint('Chạm hoặc kéo điểm giữa để uốn cong đường');
      return;
    }

    if (this.tool === 'curve' && this.curveState) {
      this.ctx.putImageData(this.curveState.baseSnapshot, 0, 0);
      this._drawCurvePreview(this.ctx, this.curveState, this.lastX, this.lastY, false);
      this.curveState = null;
      this.onHint('');
    } else if (this.tool === 'circle' && this.snapshotBeforeStroke) {
      // Re-draw clean circle without preview radius guide
      this.ctx.putImageData(this.snapshotBeforeStroke, 0, 0);
      this._drawShape(this.ctx, 'circle', this.startX, this.startY, this.lastX, this.lastY, false);
    }

    this.ctx.globalCompositeOperation = 'source-over';
    this.snapshotBeforeStroke = null;
    this.snapshotBeforePinch = null;
    this.pushHistory();
    this.onChange();
  }

  _drawCurvePreview(ctx, curve, passX, passY, showHandles) {
    const { x1, y1, x2, y2 } = curve;
    // Control point so quadratic Bezier at t=0.5 passes directly through (passX, passY)
    const cx = 2 * passX - (x1 + x2) / 2;
    const cy = 2 * passY - (y1 + y2) / 2;

    ctx.save();
    this._setupStroke(ctx);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(cx, cy, x2, y2);
    ctx.stroke();

    if (showHandles) {
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.55)';
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.setLineDash([]);

      for (const [px, py, fill] of [
        [x1, y1, '#2563eb'],
        [x2, y2, '#2563eb'],
        [passX, passY, '#dc2626']
      ]) {
        ctx.beginPath();
        ctx.arc(px, py, 8, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  _drawShape(ctx, type, x1, y1, x2, y2, isPreview = false) {
    ctx.save();
    this._setupStroke(ctx);
    ctx.beginPath();
    if (type === 'line') {
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } else if (type === 'curve') {
      ctx.setLineDash([10, 6]);
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } else if (type === 'rect') {
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
    } else if (type === 'circle') {
      const r = Math.hypot(x2 - x1, y2 - y1);
      ctx.arc(x1, y1, r, 0, Math.PI * 2);
      ctx.stroke();
      if (isPreview) {
        ctx.setLineDash([8, 6]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(37, 99, 235, 0.6)';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(x1, y1, 6, 0, Math.PI * 2);
        ctx.fillStyle = '#2563eb';
        ctx.fill();
      }
    } else if (type === 'arrow') {
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(16, this.lineWidth * 3.5);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(
        x2 - headLen * Math.cos(angle - Math.PI / 6),
        y2 - headLen * Math.sin(angle - Math.PI / 6)
      );
      ctx.moveTo(x2, y2);
      ctx.lineTo(
        x2 - headLen * Math.cos(angle + Math.PI / 6),
        y2 - headLen * Math.sin(angle + Math.PI / 6)
      );
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawTextLabel(text, x, y) {
    this.ctx.save();
    this.ctx.globalCompositeOperation = 'source-over';
    const fontSize = Math.max(24, this.lineWidth * 4 + 14);
    this.ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    const metrics = this.ctx.measureText(text);
    const padX = 10;
    const padY = 6;
    const boxW = metrics.width + padX * 2;
    const boxH = fontSize + padY * 2;

    this.ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    this.ctx.fillRect(x - padX, y - fontSize / 2 - padY, boxW, boxH);
    this.ctx.strokeStyle = this.color;
    this.ctx.lineWidth = 1.5;
    this.ctx.strokeRect(x - padX, y - fontSize / 2 - padY, boxW, boxH);

    this.ctx.fillStyle = this.color;
    this.ctx.textBaseline = 'middle';
    this.ctx.fillText(text, x, y);
    this.ctx.restore();
  }

  pushHistory() {
    const snap = this.ctx.getImageData(0, 0, this.width, this.height);
    if (this.historyIndex < this.history.length - 1) {
      this.history = this.history.slice(0, this.historyIndex + 1);
    }
    this.history.push(snap);
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
    this.historyIndex = this.history.length - 1;
  }

  canUndo() {
    return this.historyIndex > 0;
  }

  canRedo() {
    return this.historyIndex < this.history.length - 1;
  }

  undo() {
    if (this.curveState) {
      this._cancelPendingCurve();
      return true;
    }
    if (!this.canUndo()) return false;
    this.historyIndex -= 1;
    this.ctx.putImageData(this.history[this.historyIndex], 0, 0);
    this.onChange();
    return true;
  }

  redo() {
    this._cancelPendingCurve();
    if (!this.canRedo()) return false;
    this.historyIndex += 1;
    this.ctx.putImageData(this.history[this.historyIndex], 0, 0);
    this.onChange();
    return true;
  }

  clear(notify = true) {
    this.curveState = null;
    this.onHint('');
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.pushHistory();
    if (notify) this.onChange();
  }

  isBlank() {
    const data = this.ctx.getImageData(0, 0, this.width, this.height).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] !== 0) return false;
    }
    return true;
  }

  exportInkDataUrl() {
    if (this.isBlank()) return null;
    return this.canvas.toDataURL('image/png');
  }

  exportFlatDataUrl(mime = 'image/png', quality = 0.92) {
    if (this.isBlank()) return null;
    const out = document.createElement('canvas');
    out.width = this.width;
    out.height = this.height;
    const octx = out.getContext('2d');
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, this.width, this.height);

    if (this.gridEnabled) {
      const step = 40;
      octx.strokeStyle = '#e2e8f0';
      octx.lineWidth = 1;
      octx.beginPath();
      for (let x = step; x < this.width; x += step) {
        octx.moveTo(x, 0);
        octx.lineTo(x, this.height);
      }
      for (let y = step; y < this.height; y += step) {
        octx.moveTo(0, y);
        octx.lineTo(this.width, y);
      }
      octx.stroke();

      octx.strokeStyle = '#cbd5e1';
      octx.beginPath();
      for (let x = step * 5; x < this.width; x += step * 5) {
        octx.moveTo(x, 0);
        octx.lineTo(x, this.height);
      }
      for (let y = step * 5; y < this.height; y += step * 5) {
        octx.moveTo(0, y);
        octx.lineTo(this.width, y);
      }
      octx.stroke();
    }

    octx.drawImage(this.canvas, 0, 0);
    return out.toDataURL(mime, quality);
  }

  async loadFromDataUrl(dataUrl) {
    this._cancelPendingCurve();
    this.ctx.clearRect(0, 0, this.width, this.height);
    if (dataUrl) {
      await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          this.ctx.drawImage(img, 0, 0, this.width, this.height);
          resolve();
        };
        img.onerror = () => resolve();
        img.src = dataUrl;
      });
    }
    this.history = [];
    this.historyIndex = -1;
    this.pushHistory();
    this.resetZoom();
  }
}
