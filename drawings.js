/* drawings.js — Full TradingView-like interactive canvas drawing & bot trade-zone overlay */
(function () {
  'use strict';

  const PALETTE = ['#2962ff', '#089981', '#f23645', '#f0b90b', '#9b72ff', '#26c6da', '#d1d4dc'];
  const FIB_LEVELS = [
    { r: 0, c: '#868993' },
    { r: 0.236, c: '#f23645' },
    { r: 0.382, c: '#f0b90b' },
    { r: 0.5, c: '#089981' },
    { r: 0.618, c: '#26c6da' },
    { r: 0.786, c: '#2962ff' },
    { r: 1, c: '#868993' },
  ];

  function uid() {
    return 'd_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function distToRay(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
    t = Math.max(0, t);
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function fmtDur(sec) {
    const abs = Math.abs(Math.round(sec));
    const d = Math.floor(abs / 86400);
    const h = Math.floor((abs % 86400) / 3600);
    const m = Math.floor((abs % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  class DrawingManager {
    constructor(canvas, chartCtrl, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.chart = chartCtrl;
      this.onSave = opts.onSave || (() => {});
      this.onSelect = opts.onSelect || (() => {});
      this.onToolChange = opts.onToolChange || (() => {});
      this.onRequestText = opts.onRequestText || ((cb) => {
        const txt = window.prompt('Text poznámky:');
        cb(txt);
      });
      this.onTradeZoneClick = opts.onTradeZoneClick || (() => {});
      this.onBlankChartClick = opts.onBlankChartClick || (() => {});

      this.symbol = 'BTCUSDT';
      this.drawings = [];
      this.undoStack = [];
      this.tool = 'cursor';
      this.magnet = false;
      this.stayInDraw = false;
      this.allLocked = false;
      this.hidden = false;

      this.selectedId = null;
      this.draft = null;
      this.measureBox = null;
      this.dragState = null; // { mode: 'point'|'move'|'measure'|'brush', id, pointIdx, startX, startY, origPoints }
      this.hoverPt = null;

      this.tradeZones = []; // Bot trades for current symbol
      this.selectedTradeId = null;
      this.showTradeZones = true;
      this.tradeDisplayMode = 'all'; // 'all' | 'single' | 'off'
      this.hoveredTradeId = null;
      this._renderedTradeHits = [];
      this._pendingTradeClick = null;

      this._raf = 0;
      this._bindEvents();
      this.resize();
      window.__apexDraw = this; // debug / verification hook
    }

    resize() {
      const dpr = window.devicePixelRatio || 1;
      const w = this.canvas.parentElement.clientWidth || 800;
      const h = this.canvas.parentElement.clientHeight || 500;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.canvas.style.width = w + 'px';
      this.canvas.style.height = h + 'px';
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.requestRender();
    }

    requestRender() {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => {
        this._raf = 0;
        this.render();
      });
    }

    setSymbolData(symbol, drawings) {
      this.symbol = symbol;
      this.drawings = Array.isArray(drawings) ? drawings.map((d) => ({ ...d })) : [];
      this.undoStack = [];
      this.selectedId = null;
      this.draft = null;
      this.measureBox = null;
      this.onSelect(null);
      this.requestRender();
    }

    setTradeZones(trades, selectedTradeId, visible, displayMode) {
      this.tradeZones = trades || [];
      this.selectedTradeId = selectedTradeId || null;
      if (displayMode) {
        this.tradeDisplayMode = displayMode === 'single' ? 'single' : (displayMode === 'off' ? 'off' : 'all');
      }
      if (visible !== undefined) {
        this.showTradeZones = visible && this.tradeDisplayMode !== 'off';
      } else {
        this.showTradeZones = this.tradeDisplayMode !== 'off';
      }
      this.requestRender();
    }

    setTradeDisplayMode(mode) {
      this.tradeDisplayMode = mode === 'single' ? 'single' : (mode === 'off' ? 'off' : 'all');
      this.showTradeZones = this.tradeDisplayMode !== 'off';
      this.requestRender();
    }

    setTool(tool) {
      this.tool = tool;
      this.draft = null;
      this.measureBox = null;
      this.dragState = null;
      const interactive = tool !== 'cursor';
      this.canvas.classList.toggle('interactive', interactive);
      this.chart.setInteractionEnabled(!interactive);
      this.onToolChange(tool);
      this.requestRender();
    }

    setMagnet(v) { this.magnet = !!v; }
    setStayInDraw(v) { this.stayInDraw = !!v; }
    setAllLocked(v) { this.allLocked = !!v; this.requestRender(); }
    setHidden(v) { this.hidden = !!v; this.requestRender(); }

    getSelected() {
      return this.drawings.find((d) => d.id === this.selectedId) || null;
    }

    updateSelectedStyle(patch) {
      const d = this.getSelected();
      if (!d) return;
      this._pushUndo();
      Object.assign(d, patch);
      this._persist();
      this.onSelect(d);
      this.requestRender();
    }

    deleteSelected() {
      if (!this.selectedId) return;
      this._pushUndo();
      this.drawings = this.drawings.filter((d) => d.id !== this.selectedId);
      this.selectedId = null;
      this.onSelect(null);
      this._persist();
      this.requestRender();
    }

    clearAll() {
      if (!this.drawings.length) return;
      this._pushUndo();
      this.drawings = [];
      this.selectedId = null;
      this.onSelect(null);
      this._persist();
      this.requestRender();
    }

    undo() {
      if (!this.undoStack.length) return;
      this.drawings = this.undoStack.pop();
      if (this.selectedId && !this.drawings.some((d) => d.id === this.selectedId)) {
        this.selectedId = null;
        this.onSelect(null);
      }
      this._persist();
      this.requestRender();
    }

    _pushUndo() {
      this.undoStack.push(JSON.parse(JSON.stringify(this.drawings)));
      if (this.undoStack.length > 40) this.undoStack.shift();
    }

    _persist() {
      this.onSave(this.symbol, this.drawings);
    }

    _canvasXY(ev) {
      const r = this.canvas.getBoundingClientRect();
      return { x: ev.clientX - r.left, y: ev.clientY - r.top };
    }

    _xyToData(x, y) {
      if (this.magnet) {
        return this.chart.snapPointWithMagnet(x, y);
      }
      const time = this.chart.xToTime(x);
      const price = this.chart.yToPrice(y);
      if (time == null || price == null) return null;
      return { time, price };
    }

    _dataToXY(pt) {
      const x = this.chart.timeToX(pt.time);
      const y = this.chart.priceToY(pt.price);
      if (x == null || y == null) return null;
      return { x, y };
    }

    _bindEvents() {
      const parent = this.canvas.parentElement;

      // Capture interactions on parent when in cursor mode (select / drag existing drawings or Shift+drag measure)
      parent.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        if (ev.target && ev.target.closest && ev.target.closest('.trade-popover, .draw-float-bar, .chart-scale-bar')) return;
        const { x, y } = this._canvasXY(ev);
        const { plotW, plotH } = this.chart.getPlotSize();
        if (x > plotW || y > plotH) return;

        // Shift + Drag = instant TradingView measure tool
        if (this.tool === 'cursor' && ev.shiftKey) {
          const pt = this._xyToData(x, y);
          if (!pt) return;
          ev.stopPropagation();
          ev.preventDefault();
          this.measureBox = { p1: pt, p2: pt };
          this.dragState = { mode: 'measure' };
          this.chart.setInteractionEnabled(false);
          this.canvas.classList.add('interactive');
          this.requestRender();
          return;
        }

        if (this.tool === 'cursor' && !this.hidden) {
          // 1) Check handle of currently selected drawing
          const sel = this.getSelected();
          if (sel && !sel.locked && !this.allLocked) {
            const hIdx = this._hitHandle(sel, x, y);
            if (hIdx >= 0) {
              ev.stopPropagation();
              ev.preventDefault();
              this._pushUndo();
              this.dragState = {
                mode: 'point',
                id: sel.id,
                pointIdx: hIdx,
                origPoints: JSON.parse(JSON.stringify(sel.points)),
              };
              this.chart.setInteractionEnabled(false);
              this.canvas.classList.add('dragging');
              return;
            }
          }

          // 2) Check body hit on any drawing
          const hit = this._hitTestAny(x, y);
          if (hit) {
            this.selectedId = hit.id;
            this.onSelect(hit);
            this.requestRender();
            if (!hit.locked && !this.allLocked) {
              ev.stopPropagation();
              ev.preventDefault();
              this._pushUndo();
              this.dragState = {
                mode: 'move',
                id: hit.id,
                startX: x,
                startY: y,
                origPoints: JSON.parse(JSON.stringify(hit.points)),
                moved: false,
              };
              this.chart.setInteractionEnabled(false);
              this.canvas.classList.add('dragging');
            }
            return;
          }

          // Record potential click on a bot trade (resolved on pointerup if pointer didn't pan/drag)
          this._pendingTradeClick = { x, y, t: Date.now() };

          // Clear drawing selection if clicking blank chart
          if (this.selectedId) {
            this.selectedId = null;
            this.onSelect(null);
            this.requestRender();
          }
          if (this.measureBox) {
            this.measureBox = null;
            this.requestRender();
          }
        }
      }, true);

      // Drawing mode pointerdown on canvas
      this.canvas.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        const { x, y } = this._canvasXY(ev);
        const { plotW, plotH } = this.chart.getPlotSize();
        if (x > plotW || y > plotH) return;

        if (this.tool === 'eraser') {
          const hit = this._hitTestAny(x, y);
          if (hit) {
            this._pushUndo();
            this.drawings = this.drawings.filter((d) => d.id !== hit.id);
            if (this.selectedId === hit.id) {
              this.selectedId = null;
              this.onSelect(null);
            }
            this._persist();
            this.requestRender();
          }
          return;
        }

        const pt = this._xyToData(x, y);
        if (!pt) return;

        if (this.tool === 'measure') {
          if (!this.measureBox || this.measureBox.locked) {
            this.measureBox = { p1: pt, p2: pt, locked: false };
            this.dragState = { mode: 'measure' };
          } else {
            this.measureBox.p2 = pt;
            this.measureBox.locked = true;
            this.dragState = null;
            if (!this.stayInDraw) this.setTool('cursor');
          }
          this.requestRender();
          return;
        }

        if (this.tool === 'hline' || this.tool === 'vline') {
          this._pushUndo();
          const item = {
            id: uid(),
            type: this.tool,
            points: [pt],
            color: this.tool === 'hline' ? '#2962ff' : '#868993',
            width: 1.5,
            style: this.tool === 'vline' ? 'dashed' : 'solid',
            locked: false,
          };
          this.drawings.push(item);
          this.selectedId = item.id;
          this.onSelect(item);
          this._persist();
          if (!this.stayInDraw) this.setTool('cursor');
          this.requestRender();
          return;
        }

        if (this.tool === 'text') {
          this.onRequestText((txt) => {
            if (!txt || !txt.trim()) {
              if (!this.stayInDraw) this.setTool('cursor');
              return;
            }
            this._pushUndo();
            const item = {
              id: uid(),
              type: 'text',
              points: [pt],
              text: txt.trim(),
              color: '#d1d4dc',
              width: 1,
              style: 'solid',
              locked: false,
            };
            this.drawings.push(item);
            this.selectedId = item.id;
            this.onSelect(item);
            this._persist();
            if (!this.stayInDraw) this.setTool('cursor');
            this.requestRender();
          });
          return;
        }

        if (this.tool === 'longpos' || this.tool === 'shortpos') {
          this._pushUndo();
          const dir = this.tool === 'longpos' ? 1 : -1;
          const stepT = (this.chart.avgStepSec || 3600) * 14;
          const pEntry = pt.price;
          const pTarget = pEntry * (1 + dir * 0.04);
          const pStop = pEntry * (1 - dir * 0.02);
          // points: [0]=entry-left, [1]=right-edge (time=end, price=entry), [2]=target (time=end, price=tp), [3]=stop (time=end, price=sl)
          const item = {
            id: uid(),
            type: this.tool,
            points: [
              { time: pt.time, price: pEntry },
              { time: pt.time + stepT, price: pEntry },
              { time: pt.time + stepT, price: pTarget },
              { time: pt.time + stepT, price: pStop },
            ],
            color: dir > 0 ? '#089981' : '#f23645',
            width: 1.5,
            style: 'solid',
            locked: false,
          };
          this.drawings.push(item);
          this.selectedId = item.id;
          this.onSelect(item);
          this._persist();
          if (!this.stayInDraw) this.setTool('cursor');
          this.requestRender();
          return;
        }

        if (this.tool === 'brush') {
          this.draft = {
            id: uid(),
            type: 'brush',
            points: [pt],
            color: '#2962ff',
            width: 2,
            style: 'solid',
            locked: false,
          };
          this.dragState = { mode: 'brush' };
          this.requestRender();
          return;
        }

        // 2-point tools (trendline, ray, fib, rect) and 3-point tool (channel)
        if (!this.draft) {
          this.draft = {
            id: uid(),
            type: this.tool,
            points: [pt, { ...pt }],
            color: this.tool === 'rect' ? '#2962ff' : '#2962ff',
            width: 1.5,
            style: 'solid',
            locked: false,
          };
          this.requestRender();
        } else if (this.draft.type === 'channel' && this.draft.points.length === 2) {
          this.draft.points[1] = pt;
          this.draft.points.push({ ...pt });
          this.requestRender();
        } else {
          const lastIdx = this.draft.points.length - 1;
          this.draft.points[lastIdx] = pt;
          this._pushUndo();
          this.drawings.push(this.draft);
          this.selectedId = this.draft.id;
          const finished = this.draft;
          this.draft = null;
          this.onSelect(finished);
          this._persist();
          if (!this.stayInDraw) this.setTool('cursor');
          this.requestRender();
        }
      });

      window.addEventListener('pointermove', (ev) => {
        const { x, y } = this._canvasXY(ev);
        this.hoverPt = { x, y };

        if (this.dragState) {
          if (this.dragState.mode === 'measure' && this.measureBox) {
            const pt = this._xyToData(x, y);
            if (pt) {
              this.measureBox.p2 = pt;
              this.requestRender();
            }
            return;
          }
          if (this.dragState.mode === 'brush' && this.draft) {
            const pt = this._xyToData(x, y);
            if (pt) {
              this.draft.points.push(pt);
              this.requestRender();
            }
            return;
          }
          if (this.dragState.mode === 'point') {
            const d = this.drawings.find((it) => it.id === this.dragState.id);
            const pt = this._xyToData(x, y);
            if (d && pt) {
              if (d.type === 'longpos' || d.type === 'shortpos') {
                const idx = this.dragState.pointIdx;
                if (idx === 0) {
                  const dp = pt.price - d.points[0].price;
                  d.points[0] = pt;
                  d.points[1].price = pt.price;
                  d.points[2].price += dp;
                  d.points[3].price += dp;
                } else if (idx === 1) {
                  d.points[1].time = pt.time;
                  d.points[2].time = pt.time;
                  d.points[3].time = pt.time;
                } else if (idx === 2) {
                  d.points[2].price = pt.price;
                } else if (idx === 3) {
                  d.points[3].price = pt.price;
                }
              } else {
                d.points[this.dragState.pointIdx] = pt;
              }
              this.requestRender();
            }
            return;
          }
          if (this.dragState.mode === 'move') {
            const d = this.drawings.find((it) => it.id === this.dragState.id);
            if (d) {
              const dx = x - this.dragState.startX;
              const dy = y - this.dragState.startY;
              if (Math.hypot(dx, dy) > 2) this.dragState.moved = true;
              d.points = this.dragState.origPoints.map((op) => {
                const origXY = this._dataToXY(op);
                if (!origXY) return op;
                const nt = this.chart.xToTime(origXY.x + dx);
                const np = this.chart.yToPrice(origXY.y + dy);
                return { time: nt != null ? nt : op.time, price: np != null ? np : op.price };
              });
              this.requestRender();
            }
            return;
          }
        }

        if (this.draft) {
          const pt = this._xyToData(x, y);
          if (pt) {
            this.draft.points[this.draft.points.length - 1] = pt;
            this.requestRender();
          }
        } else if (this.tool === 'cursor' && !this.dragState) {
          const { plotW, plotH } = this.chart.getPlotSize();
          const inPlot = x >= 0 && y >= 0 && x <= plotW && y <= plotH;
          const overOverlay = ev.target && ev.target.closest && ev.target.closest('.trade-popover, .draw-float-bar, .chart-scale-bar');
          const hit = (inPlot && !overOverlay && this.showTradeZones) ? this._hitTradeZone(x, y) : null;
          const nextHoverId = hit ? hit.id : null;
          if (nextHoverId !== this.hoveredTradeId) {
            this.hoveredTradeId = nextHoverId;
            parent.style.cursor = nextHoverId ? 'pointer' : '';
            this.requestRender();
          }
        }
      });

      window.addEventListener('pointerup', (ev) => {
        if (this._pendingTradeClick) {
          const p = this._pendingTradeClick;
          this._pendingTradeClick = null;
          if (this.tool === 'cursor' && !this.dragState) {
            const { x, y } = this._canvasXY(ev);
            if (Math.hypot(x - p.x, y - p.y) <= 6) {
              const hit = this.showTradeZones ? this._hitTradeZone(x, y) : null;
              if (hit) {
                this.onTradeZoneClick(hit, { x, y });
              } else {
                this.onBlankChartClick();
              }
            }
          }
        }
        if (!this.dragState) return;
        const mode = this.dragState.mode;

        if (mode === 'brush' && this.draft) {
          if (this.draft.points.length >= 2) {
            this._pushUndo();
            this.drawings.push(this.draft);
            this.selectedId = this.draft.id;
            this.onSelect(this.draft);
            this._persist();
          }
          this.draft = null;
          if (!this.stayInDraw) this.setTool('cursor');
        } else if (mode === 'measure') {
          if (this.measureBox) this.measureBox.locked = true;
          if (this.tool === 'cursor') {
            this.chart.setInteractionEnabled(true);
            this.canvas.classList.remove('interactive');
          }
        } else if (mode === 'point' || mode === 'move') {
          if (mode === 'move' && !this.dragState.moved) {
            // Did not actually move — pop undo entry
            this.undoStack.pop();
          } else {
            this._persist();
          }
          this.chart.setInteractionEnabled(this.tool === 'cursor');
          this.canvas.classList.remove('dragging');
        }

        this.dragState = null;
        this.requestRender();
      });
    }

    _hitTradeZone(x, y) {
      if (!this._renderedTradeHits.length) return null;
      // 1) Exact hit on PnL pill / ENTRY dot / EXIT dot (checked top-most first)
      for (let i = this._renderedTradeHits.length - 1; i >= 0; i--) {
        const h = this._renderedTradeHits[i];
        if (h.badge && x >= h.badge.x && x <= h.badge.x + h.badge.w && y >= h.badge.y && y <= h.badge.y + h.badge.h) {
          return h.tr;
        }
        if (h.entryTag && x >= h.entryTag.x && x <= h.entryTag.x + h.entryTag.w && y >= h.entryTag.y && y <= h.entryTag.y + h.entryTag.h) {
          return h.tr;
        }
        if (h.exitTag && x >= h.exitTag.x && x <= h.exitTag.x + h.exitTag.w && y >= h.exitTag.y && y <= h.exitTag.y + h.exitTag.h) {
          return h.tr;
        }
        if (Math.hypot(x - h.x1, y - h.y1) <= 13) return h.tr;
        if (Math.hypot(x - h.x2, y - h.y2) <= 13) return h.tr;
      }
      // 2) Hit on the Entry->Exit connector line or entry horizontal line
      for (let i = this._renderedTradeHits.length - 1; i >= 0; i--) {
        const h = this._renderedTradeHits[i];
        if (distToSegment(x, y, h.x1, h.y1, h.x2, h.y2) <= 9) return h.tr;
        if (distToSegment(x, y, h.x1, h.y1, h.x2, h.y1) <= 7) return h.tr;
      }
      // 3) Hit inside the Entry-Exit shaded box (smallest box wins when overlapping)
      let best = null;
      let bestArea = Infinity;
      for (let i = this._renderedTradeHits.length - 1; i >= 0; i--) {
        const h = this._renderedTradeHits[i];
        const b = h.box;
        if (b && x >= b.x - 3 && x <= b.x + b.w + 3 && y >= b.y - 3 && y <= b.y + b.h + 3) {
          const area = Math.max(1, b.w * b.h);
          if (area < bestArea) {
            bestArea = area;
            best = h.tr;
          }
        }
      }
      return best;
    }

    _hitHandle(d, x, y) {
      const pts = d.points || [];
      for (let i = 0; i < pts.length; i++) {
        const xy = this._dataToXY(pts[i]);
        if (!xy) continue;
        if (Math.hypot(x - xy.x, y - xy.y) <= 8) return i;
      }
      return -1;
    }

    _hitTestAny(x, y) {
      const { plotW, plotH } = this.chart.getPlotSize();
      for (let i = this.drawings.length - 1; i >= 0; i--) {
        const d = this.drawings[i];
        if (this._hitDrawing(d, x, y, plotW, plotH)) return d;
      }
      return null;
    }

    _hitDrawing(d, x, y, plotW, plotH) {
      const pts = (d.points || []).map((p) => this._dataToXY(p));
      if (pts.some((p) => !p)) return false;
      const tol = 7;

      if (d.type === 'hline') {
        return Math.abs(y - pts[0].y) <= tol && x >= 0 && x <= plotW;
      }
      if (d.type === 'vline') {
        return Math.abs(x - pts[0].x) <= tol && y >= 0 && y <= plotH;
      }
      if (d.type === 'trendline') {
        return distToSegment(x, y, pts[0].x, pts[0].y, pts[1].x, pts[1].y) <= tol;
      }
      if (d.type === 'ray') {
        return distToRay(x, y, pts[0].x, pts[0].y, pts[1].x, pts[1].y) <= tol;
      }
      if (d.type === 'rect' || d.type === 'fib') {
        const x0 = Math.min(pts[0].x, pts[1].x);
        const x1 = Math.max(pts[0].x, pts[1].x);
        const y0 = Math.min(pts[0].y, pts[1].y);
        const y1 = Math.max(pts[0].y, pts[1].y);
        return x >= x0 - tol && x <= x1 + tol && y >= y0 - tol && y <= y1 + tol;
      }
      if (d.type === 'channel' && pts.length >= 3) {
        const d1 = distToSegment(x, y, pts[0].x, pts[0].y, pts[1].x, pts[1].y);
        const dx = pts[2].x - pts[1].x;
        const dy = pts[2].y - pts[1].y;
        const d2 = distToSegment(x, y, pts[0].x + dx, pts[0].y + dy, pts[1].x + dx, pts[1].y + dy);
        return Math.min(d1, d2) <= tol;
      }
      if ((d.type === 'longpos' || d.type === 'shortpos') && pts.length >= 4) {
        const x0 = Math.min(pts[0].x, pts[1].x);
        const x1 = Math.max(pts[0].x, pts[1].x);
        const yMin = Math.min(pts[0].y, pts[2].y, pts[3].y);
        const yMax = Math.max(pts[0].y, pts[2].y, pts[3].y);
        return x >= x0 - 4 && x <= x1 + 4 && y >= yMin - 4 && y <= yMax + 4;
      }
      if (d.type === 'brush') {
        for (let i = 1; i < pts.length; i++) {
          if (distToSegment(x, y, pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y) <= tol) return true;
        }
        return false;
      }
      if (d.type === 'text') {
        return x >= pts[0].x - 4 && x <= pts[0].x + 140 && y >= pts[0].y - 20 && y <= pts[0].y + 8;
      }
      return false;
    }

    _setDash(ctx, style) {
      if (style === 'dashed') ctx.setLineDash([6, 4]);
      else if (style === 'dotted') ctx.setLineDash([2, 3]);
      else ctx.setLineDash([]);
    }

    render() {
      const ctx = this.ctx;
      const { width, height, plotW, plotH } = this.chart.getPlotSize();
      ctx.clearRect(0, 0, width, height);

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, plotW, plotH);
      ctx.clip();

      // 1) Bot trade zones (background shading for active/selected trades)
      if (this.showTradeZones && this.tradeZones.length) {
        this._renderTradeZones(ctx, plotW, plotH);
      }

      // 2) Saved drawings
      if (!this.hidden) {
        for (const d of this.drawings) {
          this._renderDrawing(ctx, d, d.id === this.selectedId, plotW, plotH);
        }
        if (this.draft) {
          this._renderDrawing(ctx, this.draft, true, plotW, plotH);
        }
      }

      // 3) Measure box
      if (this.measureBox) {
        this._renderMeasure(ctx, this.measureBox, plotW, plotH);
      }

      ctx.restore();
    }

    _drawPill(ctx, x, y, text, borderCol, textCol, bgCol = 'rgba(24, 28, 39, 0.94)') {
      ctx.font = '600 10.5px "JetBrains Mono", Consolas, monospace';
      const padX = 6;
      const h = 18;
      const w = Math.ceil(ctx.measureText(text).width) + padX * 2;
      ctx.fillStyle = bgCol;
      ctx.strokeStyle = borderCol;
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, w, h, 3);
      else ctx.rect(x, y, w, h);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = textCol;
      ctx.fillText(text, x + padX, y + 12.5);
      return { x, y, w, h };
    }

    _renderTradeZones(ctx, plotW, plotH) {
      this._renderedTradeHits = [];
      const lastTime = this.chart.timeIndex.length
        ? this.chart.timeIndex[this.chart.timeIndex.length - 1]
        : Math.floor(Date.now() / 1000);
      const stepSec = this.chart.avgStepSec || 3600;
      const nowSec = Math.floor(Date.now() / 1000);

      if (this.tradeDisplayMode === 'off' || !this.showTradeZones) return;

      // In 'single' mode, show ONLY the selected trade (when cleared/deselected, show none so user can truly unselect)
      let list = this.tradeZones;
      let activeSingleId = null;
      if (this.tradeDisplayMode === 'single') {
        if (this.selectedTradeId && this.tradeZones.some((tr) => tr.id === this.selectedTradeId)) {
          activeSingleId = this.selectedTradeId;
          list = this.tradeZones.filter((tr) => tr.id === activeSingleId);
        } else {
          return;
        }
      } else {
        list = this.tradeZones.slice().sort((a, b) => {
          const pa = (a.id === this.selectedTradeId ? 2 : (a.id === this.hoveredTradeId ? 1 : 0));
          const pb = (b.id === this.selectedTradeId ? 2 : (b.id === this.hoveredTradeId ? 1 : 0));
          return pa - pb;
        });
      }

      // Count how many are visible in viewport to keep labels clean when zoomed far out
      let visibleCount = 0;
      const pre = [];
      const toX = (t) => (this.chart.timeToXSnap ? this.chart.timeToXSnap(t) : this.chart.timeToX(t));
      for (const tr of list) {
        // REAL first fill (time + price) and REAL last closing fill - never the VWAP of hundreds of rebalance fills
        const fl = Array.isArray(tr.fills) && tr.fills.length ? tr.fills : null;
        const entryT = tr.entry_t || (fl ? fl[0].t : tr.open_t);
        const entryPx = Number.isFinite(tr.entry_px) ? tr.entry_px
          : (Number.isFinite(tr.entry_price) ? tr.entry_price : (fl ? fl[0].price : tr.avg_entry));
        const closed = tr.status === 'CLOSED';
        const exitT = closed ? (tr.exit_t || (fl ? fl[fl.length - 1].t : tr.close_t)) : null;
        const realExit = Number.isFinite(tr.exit_px) ? tr.exit_px
          : (Number.isFinite(tr.exit_price) ? tr.exit_price : (closed && fl ? fl[fl.length - 1].price : tr.avg_exit));
        const liveEnd = Number.isFinite(tr.mark_t) ? Math.min(tr.mark_t, nowSec) : Math.min(nowSec, lastTime + stepSec * 0.5);
        const endT = closed ? exitT : Math.max(entryT, liveEnd);
        const x1 = toX(entryT);
        const x2 = toX(endT);
        if (x1 == null || x2 == null) continue;
        if (Math.max(x1, x2) < -30 || Math.min(x1, x2) > plotW + 30) continue;
        if (!Number.isFinite(entryPx)) continue;
        const y1 = this.chart.priceToY(entryPx);
        const exitPx = (closed && Number.isFinite(realExit))
          ? realExit
          : (tr.last_price ?? tr.mark_price ?? entryPx);
        const y2 = Number.isFinite(exitPx) ? this.chart.priceToY(exitPx) : y1;
        if (y1 == null || y2 == null) continue;
        visibleCount++;
        pre.push({ tr, x1, x2, y1, y2, exitPx, entryPx });
      }

      const showAllLabels = visibleCount <= 10;

      for (const item of pre) {
        const { tr, x1, x2, y1, y2, exitPx, entryPx } = item;
        const isSel = tr.id === this.selectedTradeId || tr.id === activeSingleId;
        const isHov = tr.id === this.hoveredTradeId;
        const isFocus = isSel || isHov;
        const isLong = tr.side === 'LONG';
        const pnl = Number.isFinite(tr.pnl_usd) ? tr.pnl_usd : 0;
        const pct = Number.isFinite(tr.pnl_pct) ? tr.pnl_pct : 0;
        const isWin = pnl >= 0;

        const dirCol = isLong ? '#089981' : '#f23645';
        const pnlCol = isWin ? '#089981' : '#f23645';

        const bx = Math.min(x1, x2);
        const bw = Math.max(4, Math.abs(x2 - x1));
        const by = Math.min(y1, y2);
        const bh = Math.max(6, Math.abs(y2 - y1));

        // 1) Compact price-to-price shaded box (Entry price -> Exit price only, no full-chart wash)
        ctx.save();
        ctx.fillStyle = isWin
          ? (isFocus ? 'rgba(8, 153, 129, 0.18)' : 'rgba(8, 153, 129, 0.09)')
          : (isFocus ? 'rgba(242, 54, 69, 0.18)' : 'rgba(242, 54, 69, 0.09)');
        ctx.fillRect(bx, by, bw, bh);

        if (isFocus) {
          ctx.strokeStyle = isWin ? 'rgba(8, 153, 129, 0.45)' : 'rgba(242, 54, 69, 0.45)';
          ctx.lineWidth = 1;
          ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
        }

        // 2) Dashed horizontal ENTRY price line across trade span
        ctx.strokeStyle = dirCol;
        ctx.globalAlpha = isFocus ? 0.85 : 0.45;
        ctx.lineWidth = isFocus ? 1.25 : 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y1);
        ctx.stroke();

        // 3) Entry -> Exit diagonal connector line (solid for closed, dashed for open)
        ctx.globalAlpha = isFocus ? 0.98 : 0.72;
        ctx.strokeStyle = pnlCol;
        ctx.lineWidth = isFocus ? 2.25 : 1.5;
        ctx.setLineDash(tr.status === 'OPEN' ? [5, 3] : []);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;

        // 3b) Average (VWAP) entry / exit of multi-fill trades: thin dotted lines labelled Ø (info only)
        if (isFocus && (tr.n_fills || (tr.fills ? tr.fills.length : 0)) > 2) {
          const fmtA = window.ApexChart && window.ApexChart.fmtPrice ? window.ApexChart.fmtPrice : (v) => String(v);
          const avgLines = [];
          if (Number.isFinite(tr.avg_entry)) avgLines.push(['\u00d8 vstup', tr.avg_entry, dirCol]);
          if (tr.status === 'CLOSED' && Number.isFinite(tr.avg_exit)) avgLines.push(['\u00d8 v\u00fdstup', tr.avg_exit, pnlCol]);
          for (const [lbl, px, col] of avgLines) {
            const ay = this.chart.priceToY(px);
            if (ay == null || ay < 0 || ay > plotH) continue;
            ctx.save();
            ctx.strokeStyle = col;
            ctx.globalAlpha = 0.55;
            ctx.lineWidth = 1;
            ctx.setLineDash([2, 3]);
            ctx.beginPath();
            ctx.moveTo(Math.min(x1, x2), ay);
            ctx.lineTo(Math.max(x1, x2), ay);
            ctx.stroke();
            ctx.setLineDash([]);
            ctx.globalAlpha = 0.9;
            ctx.font = '500 10px "JetBrains Mono", Consolas, monospace';
            ctx.fillStyle = col;
            ctx.fillText(`${lbl} ${fmtA(px)}`, Math.max(x1, x2) + 6, ay + 3.5);
            ctx.restore();
          }
        }

        // 4) Intermediate fills (ADD / REDUCE) on selected trade (first + last fill are the ENTRY / EXIT markers)
        if (isSel && Array.isArray(tr.fills) && tr.fills.length > 2) {
          const lastIdx = tr.status === 'CLOSED' ? tr.fills.length - 1 : tr.fills.length;
          for (let fi = 1; fi < lastIdx; fi++) {
            const f = tr.fills[fi];
            const fx = toX(f.t);
            const fy = Number.isFinite(f.price) ? this.chart.priceToY(f.price) : null;
            if (fx == null || fy == null || fx < -10 || fx > plotW + 10) continue;
            const isBuy = f.side === 'BUY';
            ctx.fillStyle = isBuy ? '#26c6a0' : '#ff6b78';
            ctx.strokeStyle = '#131722';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.arc(fx, fy, 3.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }

        // 5) Exact ENTRY marker (directional triangle arrow at exact entry price & time)
        const r = isFocus ? 7 : 5.5;
        ctx.fillStyle = dirCol;
        ctx.strokeStyle = '#131722';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        if (isLong) {
          // Upward triangle pointing directly to (x1, y1)
          ctx.moveTo(x1, y1 - r);
          ctx.lineTo(x1 + r * 0.95, y1 + r * 0.85);
          ctx.lineTo(x1 - r * 0.95, y1 + r * 0.85);
        } else {
          // Downward triangle pointing directly to (x1, y1)
          ctx.moveTo(x1, y1 + r);
          ctx.lineTo(x1 + r * 0.95, y1 - r * 0.85);
          ctx.lineTo(x1 - r * 0.95, y1 - r * 0.85);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        // White pinpoint at exact entry coordinate
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(x1, y1, isFocus ? 2 : 1.5, 0, Math.PI * 2);
        ctx.fill();

        // 6) Exact EXIT / LIVE marker at (x2, y2)
        if (tr.status === 'CLOSED') {
          const er = isFocus ? 6 : 4.5;
          ctx.fillStyle = pnlCol;
          ctx.strokeStyle = '#131722';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(x2, y2 - er);
          ctx.lineTo(x2 + er, y2);
          ctx.lineTo(x2, y2 + er);
          ctx.lineTo(x2 - er, y2);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(x2, y2, isFocus ? 1.8 : 1.3, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Open live trade: outer ring + solid dot
          ctx.strokeStyle = pnlCol;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(x2, y2, isFocus ? 7.5 : 6, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = pnlCol;
          ctx.beginPath();
          ctx.arc(x2, y2, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }

        // 7) Clear Entry / Exit / PnL pill tags
        let entryTag = null;
        let exitTag = null;
        let badge = null;
        const sign = pnl >= 0 ? '+' : '';
        const fmtPx = window.ApexChart && window.ApexChart.fmtPrice ? window.ApexChart.fmtPrice : (v) => String(v);

        if (isFocus) {
          const eTxt = `${isLong ? '▲ LONG VSTUP' : '▼ SHORT VSTUP'} ${fmtPx(entryPx)}`;
          const eW = Math.ceil(ctx.measureText(eTxt).width) + 16;
          const ex = Math.max(8, Math.min(plotW - eW - 8, x1 - eW * 0.5));
          const ey = isLong
            ? Math.min(plotH - 24, y1 + 12)
            : Math.max(44, y1 - 29);
          entryTag = this._drawPill(ctx, ex, ey, eTxt, dirCol, isLong ? '#26c6a0' : '#ff6b78');

          const xTxt = `${tr.status === 'CLOSED' ? '✕ VÝSTUP' : '● OTEVŘENO'} ${fmtPx(exitPx)} · ${sign}$${pnl.toFixed(2)} (${sign}${pct.toFixed(1)}%)`;
          ctx.font = '600 10.5px "JetBrains Mono", Consolas, monospace';
          const xW = Math.ceil(ctx.measureText(xTxt).width) + 14;
          const xx = Math.max(8, Math.min(plotW - xW - 8, x2 - xW * 0.5));
          let xy = y2 <= y1 ? Math.max(44, y2 - 28) : Math.min(plotH - 24, y2 + 12);
          // Avoid overlapping entryTag
          if (Math.abs(xy - ey) < 22 && Math.abs(xx - ex) < Math.max(eW, xW)) {
            xy = Math.max(44, Math.min(plotH - 24, ey + (ey > plotH / 2 ? -24 : 24)));
          }
          exitTag = this._drawPill(ctx, xx, xy, xTxt, pnlCol, isWin ? '#26c6a0' : '#ff6b78');
          badge = exitTag;
        } else if (showAllLabels || bw >= 42) {
          // Compact clickable PnL badge centered above/below the trade
          const bTxt = `${isLong ? 'L' : 'S'} ${sign}$${pnl.toFixed(1)}`;
          ctx.font = '600 10.5px "JetBrains Mono", Consolas, monospace';
          const bW = Math.ceil(ctx.measureText(bTxt).width) + 12;
          const midX = (x1 + x2) * 0.5;
          const bxP = Math.max(6, Math.min(plotW - bW - 6, midX - bW * 0.5));
          const byP = Math.max(44, Math.min(plotH - 24, by - 22));
          badge = this._drawPill(ctx, bxP, byP, bTxt, pnlCol, isWin ? '#26c6a0' : '#ff6b78', 'rgba(19, 23, 34, 0.88)');
        }

        ctx.restore();

        this._renderedTradeHits.push({
          tr,
          x1,
          y1,
          x2,
          y2,
          box: { x: bx, y: by, w: bw, h: bh },
          entryTag,
          exitTag,
          badge,
        });
      }

      // Show compact legend hint when trades exist on this symbol
      if (this._renderedTradeHits.length && !this.selectedTradeId && !this.hoveredTradeId) {
        ctx.save();
        ctx.font = '500 10.5px "Inter", system-ui, sans-serif';
        const hint = `Klikni na obchod v grafu pro zisk/ztrátu · ▲ Vstup  ◆ Výstup`;
        const hw = Math.ceil(ctx.measureText(hint).width) + 14;
        const hx = Math.max(10, Math.min(plotW - hw - 10, (plotW - hw) * 0.5));
        const hy = 8;
        ctx.fillStyle = 'rgba(19, 23, 34, 0.78)';
        ctx.strokeStyle = 'rgba(42, 46, 57, 0.9)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(hx, hy, hw, 20, 3);
        else ctx.rect(hx, hy, hw, 20);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#9aa3b2';
        ctx.fillText(hint, hx + 7, hy + 13.5);
        ctx.restore();
      }
    }

    _renderDrawing(ctx, d, isSel, plotW, plotH) {
      const pts = (d.points || []).map((p) => this._dataToXY(p));
      if (pts.some((p) => !p)) return;

      ctx.save();
      ctx.strokeStyle = d.color || '#2962ff';
      ctx.fillStyle = d.color || '#2962ff';
      ctx.lineWidth = d.width || 1.5;
      this._setDash(ctx, d.style || 'solid');

      if (d.type === 'hline') {
        const y = Math.round(pts[0].y) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        // Price tag on right edge of plot
        const txt = window.ApexChart.fmtPrice(d.points[0].price);
        ctx.font = '500 10px "JetBrains Mono", Consolas, monospace';
        const tw = ctx.measureText(txt).width + 8;
        ctx.fillStyle = d.color || '#2962ff';
        ctx.fillRect(plotW - tw - 2, y - 9, tw, 17);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(txt, plotW - tw + 2, y + 3);
      } else if (d.type === 'vline') {
        const x = Math.round(pts[0].x) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, plotH);
        ctx.stroke();
      } else if (d.type === 'trendline') {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[1].x, pts[1].y);
        ctx.stroke();
      } else if (d.type === 'ray') {
        const dx = pts[1].x - pts[0].x;
        const dy = pts[1].y - pts[0].y;
        const len = Math.hypot(dx, dy) || 1;
        const scale = Math.max(plotW, plotH) * 2.5 / len;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[0].x + dx * scale, pts[0].y + dy * scale);
        ctx.stroke();
      } else if (d.type === 'channel' && pts.length >= 2) {
        const p0 = pts[0];
        const p1 = pts[1];
        const p2 = pts[2] || p1;
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.lineTo(p1.x + dx, p1.y + dy);
        ctx.lineTo(p0.x + dx, p0.y + dy);
        ctx.closePath();
        ctx.fillStyle = this._withAlpha(d.color || '#2962ff', 0.11);
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y);
        ctx.moveTo(p0.x + dx, p0.y + dy); ctx.lineTo(p1.x + dx, p1.y + dy);
        ctx.stroke();
        // Midline
        ctx.setLineDash([4, 4]);
        ctx.globalAlpha = 0.65;
        ctx.beginPath();
        ctx.moveTo(p0.x + dx / 2, p0.y + dy / 2);
        ctx.lineTo(p1.x + dx / 2, p1.y + dy / 2);
        ctx.stroke();
      } else if (d.type === 'rect') {
        const x = Math.min(pts[0].x, pts[1].x);
        const y = Math.min(pts[0].y, pts[1].y);
        const w = Math.abs(pts[1].x - pts[0].x);
        const h = Math.abs(pts[1].y - pts[0].y);
        ctx.fillStyle = this._withAlpha(d.color || '#2962ff', 0.14);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      } else if (d.type === 'fib') {
        const x0 = Math.min(pts[0].x, pts[1].x);
        const x1 = Math.max(pts[0].x, pts[1].x);
        const pHigh = d.points[0].price;
        const pLow = d.points[1].price;
        const span = pLow - pHigh;
        ctx.font = '500 10px "JetBrains Mono", Consolas, monospace';
        for (let i = 0; i < FIB_LEVELS.length; i++) {
          const lv = FIB_LEVELS[i];
          const price = pHigh + span * lv.r;
          const y = this.chart.priceToY(price);
          if (y == null) continue;
          if (i > 0) {
            const prevPrice = pHigh + span * FIB_LEVELS[i - 1].r;
            const prevY = this.chart.priceToY(prevPrice);
            if (prevY != null) {
              ctx.fillStyle = this._withAlpha(lv.c, 0.06);
              ctx.fillRect(x0, Math.min(y, prevY), Math.max(1, x1 - x0), Math.abs(y - prevY));
            }
          }
          ctx.strokeStyle = lv.c;
          ctx.lineWidth = 1;
          ctx.setLineDash(lv.r === 0 || lv.r === 1 ? [] : [4, 3]);
          ctx.beginPath();
          ctx.moveTo(x0, y);
          ctx.lineTo(x1, y);
          ctx.stroke();
          ctx.fillStyle = lv.c;
          ctx.fillText(`${lv.r.toFixed(3)} (${window.ApexChart.fmtPrice(price)})`, x0 + 4, y - 3);
        }
      } else if ((d.type === 'longpos' || d.type === 'shortpos') && pts.length >= 4) {
        const x0 = Math.min(pts[0].x, pts[1].x);
        const x1 = Math.max(pts[0].x, pts[1].x);
        const w = Math.max(24, x1 - x0);
        const yE = pts[0].y;
        const yTP = pts[2].y;
        const ySL = pts[3].y;

        // Profit zone
        ctx.fillStyle = 'rgba(8, 153, 129, 0.22)';
        ctx.fillRect(x0, Math.min(yE, yTP), w, Math.abs(yTP - yE));
        ctx.strokeStyle = '#089981';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0, Math.min(yE, yTP), w, Math.abs(yTP - yE));

        // Risk zone
        ctx.fillStyle = 'rgba(242, 54, 69, 0.22)';
        ctx.fillRect(x0, Math.min(yE, ySL), w, Math.abs(ySL - yE));
        ctx.strokeStyle = '#f23645';
        ctx.strokeRect(x0, Math.min(yE, ySL), w, Math.abs(ySL - yE));

        // Entry midline
        ctx.strokeStyle = '#d1d4dc';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(x0, yE);
        ctx.lineTo(x0 + w, yE);
        ctx.stroke();

        const pE = d.points[0].price;
        const pTP = d.points[2].price;
        const pSL = d.points[3].price;
        const rewPct = pE ? Math.abs((pTP - pE) / pE) * 100 : 0;
        const riskPct = pE ? Math.abs((pE - pSL) / pE) * 100 : 0;
        const rr = riskPct > 0 ? (rewPct / riskPct) : 0;

        ctx.font = '600 10px "JetBrains Mono", Consolas, monospace';
        ctx.fillStyle = '#089981';
        ctx.fillText(`TP ${window.ApexChart.fmtPrice(pTP)} (+${rewPct.toFixed(2)}%)`, x0 + 6, Math.min(yE, yTP) + 12);
        ctx.fillStyle = '#f23645';
        ctx.fillText(`SL ${window.ApexChart.fmtPrice(pSL)} (-${riskPct.toFixed(2)}%)`, x0 + 6, Math.max(yE, ySL) - 5);
        ctx.fillStyle = '#d1d4dc';
        ctx.fillText(`R:R ${rr.toFixed(2)}`, x0 + w - 58, yE - 4);
      } else if (d.type === 'brush') {
        if (pts.length >= 2) {
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
          ctx.stroke();
        }
      } else if (d.type === 'text') {
        ctx.font = '500 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
        const txt = d.text || '';
        const tw = ctx.measureText(txt).width + 12;
        ctx.fillStyle = 'rgba(24, 28, 39, 0.88)';
        ctx.strokeStyle = isSel ? '#2962ff' : '#2a2e39';
        ctx.lineWidth = 1;
        ctx.fillRect(pts[0].x, pts[0].y - 18, tw, 22);
        ctx.strokeRect(pts[0].x, pts[0].y - 18, tw, 22);
        ctx.fillStyle = d.color || '#d1d4dc';
        ctx.fillText(txt, pts[0].x + 6, pts[0].y - 3);
      }

      // Selection handles
      if (isSel && d.type !== 'brush') {
        ctx.setLineDash([]);
        for (const p of pts) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = '#131722';
          ctx.fill();
          ctx.strokeStyle = d.locked || this.allLocked ? '#868993' : '#2962ff';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      }

      ctx.restore();
    }

    _renderMeasure(ctx, m, plotW, plotH) {
      const p1 = this._dataToXY(m.p1);
      const p2 = this._dataToXY(m.p2);
      if (!p1 || !p2) return;

      const x = Math.min(p1.x, p2.x);
      const y = Math.min(p1.y, p2.y);
      const w = Math.abs(p2.x - p1.x);
      const h = Math.abs(p2.y - p1.y);
      const dp = m.p2.price - m.p1.price;
      const pct = m.p1.price ? (dp / m.p1.price) * 100 : 0;
      const isUp = dp >= 0;
      const col = isUp ? '#2962ff' : '#f23645';

      ctx.save();
      ctx.fillStyle = this._withAlpha(col, 0.16);
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);

      // Center axes arrows
      const cx = x + w / 2;
      const cy = y + h / 2;
      ctx.beginPath();
      ctx.moveTo(x, cy); ctx.lineTo(x + w, cy);
      ctx.moveTo(cx, y); ctx.lineTo(cx, y + h);
      ctx.stroke();

      const bars = Math.round(Math.abs(this.chart.timeToLogical(m.p2.time) - this.chart.timeToLogical(m.p1.time)));
      const dur = fmtDur(m.p2.time - m.p1.time);
      const sign = dp >= 0 ? '+' : '';
      const line1 = `${sign}${window.ApexChart.fmtPrice(dp)} (${sign}${pct.toFixed(2)}%)`;
      const line2 = `${bars} svíček, ${dur}`;

      ctx.font = '600 11px "JetBrains Mono", Consolas, monospace';
      const bw = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width) + 16;
      const bh = 38;
      const bx = Math.max(8, Math.min(plotW - bw - 8, cx - bw / 2));
      const by = isUp ? Math.max(8, y - bh - 6) : Math.min(plotH - bh - 8, y + h + 6);

      ctx.fillStyle = col;
      ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(line1, bx + 8, by + 15);
      ctx.font = '500 10px "JetBrains Mono", Consolas, monospace';
      ctx.fillText(line2, bx + 8, by + 30);
      ctx.restore();
    }

    _withAlpha(hex, alpha) {
      if (!hex || !hex.startsWith('#') || hex.length !== 7) return `rgba(41,98,255,${alpha})`;
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return `rgba(${r},${g},${b},${alpha})`;
    }
  }

  window.ApexDrawings = { DrawingManager, PALETTE };
})();
