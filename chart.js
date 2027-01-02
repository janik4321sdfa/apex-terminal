/* chart.js — TradingView-grade chart controller over Lightweight Charts v5 */
(function () {
  'use strict';

  const LWC = window.LightweightCharts;

  function calcEMA(candles, period) {
    if (!candles || candles.length < period) return [];
    const k = 2 / (period + 1);
    const out = [];
    let ema = 0;
    for (let i = 0; i < period; i++) ema += candles[i].close;
    ema /= period;
    out.push({ time: candles[period - 1].time, value: ema });
    for (let i = period; i < candles.length; i++) {
      ema = candles[i].close * k + ema * (1 - k);
      out.push({ time: candles[i].time, value: ema });
    }
    return out;
  }

  function fmtPrice(v) {
    if (v == null || !Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a === 0) return '0';
    if (a >= 1000) return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (a >= 10) return v.toFixed(3);
    if (a >= 1) return v.toFixed(4);
    if (a >= 0.01) return v.toFixed(5);
    return v.toFixed(6);
  }

  function pricePrecision(v) {
    const a = Math.abs(v || 1);
    if (a >= 1000) return { precision: 2, minMove: 0.01 };
    if (a >= 10) return { precision: 3, minMove: 0.001 };
    if (a >= 1) return { precision: 4, minMove: 0.0001 };
    if (a >= 0.01) return { precision: 5, minMove: 0.00001 };
    return { precision: 6, minMove: 0.000001 };
  }

  function fmtVol(v) {
    if (v == null || !Number.isFinite(v)) return '—';
    if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(2) + 'K';
    return v.toFixed(1);
  }

  function fmtTimePrague(sec) {
    if (!sec) return '—';
    const d = new Date(sec * 1000);
    return new Intl.DateTimeFormat('cs-CZ', {
      timeZone: 'Europe/Prague',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  }

  function fmtShortTimePrague(sec) {
    if (!sec) return '';
    const d = new Date(sec * 1000);
    return new Intl.DateTimeFormat('cs-CZ', {
      timeZone: 'Europe/Prague',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  }

  class ChartController {
    constructor(containerEl, opts = {}) {
      this.container = containerEl;
      this.onRangeChange = opts.onRangeChange || (() => {});
      this.onCrosshairMove = opts.onCrosshairMove || (() => {});
      this.onLegendUpdate = opts.onLegendUpdate || (() => {});

      this.candles = [];
      this.candleByTime = new Map();
      this.ema20ByTime = new Map();
      this.ema50ByTime = new Map();
      this.timeIndex = [];
      this.avgStepSec = 3600;
      this.chartType = 'candles';
      this.showEma20 = false;
      this.showEma50 = false;
      this.showVol = true;
      this.showTrades = true;
      this.scaleMode = 'auto'; // auto | log | pct

      this.symbol = 'BTCUSDT';
      this.tf = '6h';
      this.symbolTrades = [];
      this.selectedTradeId = null;
      this.openPosition = null;
      this.tradeDisplayMode = 'all'; // 'all' | 'single' | 'off'
      this.priceLines = [];
      this.markersPlugin = null;

      this._initChart();
    }

    _initChart() {
      const tzFormatter = (time) => {
        if (typeof time !== 'number') return String(time);
        const d = new Date(time * 1000);
        const parts = new Intl.DateTimeFormat('cs-CZ', {
          timeZone: 'Europe/Prague',
          day: '2-digit',
          month: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).formatToParts(d);
        const g = (t) => (parts.find((p) => p.type === t) || {}).value || '';
        return `${g('day')}.${g('month')} ${g('hour')}:${g('minute')}`;
      };

      this.chart = LWC.createChart(this.container, {
        width: this.container.clientWidth || 800,
        height: this.container.clientHeight || 500,
        layout: {
          background: { type: 'solid', color: '#131722' },
          textColor: '#868993',
          fontFamily: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", "Segoe UI", Roboto, sans-serif',
          fontSize: 11,
          attributionLogo: false,
        },
        grid: {
          vertLines: { color: '#1d2230', style: 0 },
          horzLines: { color: '#1d2230', style: 0 },
        },
        crosshair: {
          mode: LWC.CrosshairMode ? LWC.CrosshairMode.Normal : 0,
          vertLine: { color: '#5d606b', width: 1, style: 2, labelBackgroundColor: '#2a2e39' },
          horzLine: { color: '#5d606b', width: 1, style: 2, labelBackgroundColor: '#2a2e39' },
        },
        rightPriceScale: {
          borderColor: '#2a2e39',
          scaleMargins: { top: 0.08, bottom: 0.18 },
          autoScale: true,
        },
        timeScale: {
          borderColor: '#2a2e39',
          timeVisible: true,
          secondsVisible: false,
          rightOffset: 10,
          barSpacing: 9,
          minBarSpacing: 1.5,
          tickMarkFormatter: (time, tickMarkType) => {
            if (typeof time !== 'number') return String(time);
            const d = new Date(time * 1000);
            if (tickMarkType <= 1) {
              return new Intl.DateTimeFormat('cs-CZ', { timeZone: 'Europe/Prague', month: 'short', year: '2-digit' }).format(d);
            }
            if (tickMarkType === 2) {
              return new Intl.DateTimeFormat('cs-CZ', { timeZone: 'Europe/Prague', day: '2-digit', month: '2-digit' }).format(d);
            }
            return new Intl.DateTimeFormat('cs-CZ', { timeZone: 'Europe/Prague', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
          },
        },
        localization: {
          locale: 'cs-CZ',
          timeFormatter: tzFormatter,
        },
        handleScroll: {
          mouseWheel: true,
          pressedMouseMove: true,
          horzTouchDrag: true,
          vertTouchDrag: true,
        },
        handleScale: {
          axisPressedMouseMove: { time: true, price: true },
          axisDoubleClickReset: { time: true, price: true },
          mouseWheel: true,
          pinch: true,
        },
      });

      this._createMainSeries('candles');

      this.volumeSeries = this.chart.addSeries(LWC.HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'vol',
        lastValueVisible: false,
        priceLineVisible: false,
      });
      this.chart.priceScale('vol').applyOptions({
        scaleMargins: { top: 0.82, bottom: 0 },
        visible: false,
      });

      this.ema20Series = this.chart.addSeries(LWC.LineSeries, {
        color: '#f0b90b',
        lineWidth: 1.5,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        visible: false,
      });

      this.ema50Series = this.chart.addSeries(LWC.LineSeries, {
        color: '#9b72ff',
        lineWidth: 1.5,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        visible: false,
      });

      this.chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
        this.onRangeChange();
      });

      this.chart.subscribeCrosshairMove((param) => {
        this._handleCrosshair(param);
      });

      this._ro = new ResizeObserver(() => {
        this.resize();
      });
      this._ro.observe(this.container);

      // Keep overlay canvas synced even during pure vertical price-scale drag or wheel zoom
      let scaleDragging = false;
      this.container.addEventListener('pointerdown', () => {
        scaleDragging = true;
      }, true);
      window.addEventListener('pointermove', () => {
        if (scaleDragging) this.onRangeChange();
      });
      window.addEventListener('pointerup', () => {
        if (scaleDragging) {
          scaleDragging = false;
          this.onRangeChange();
        }
      });
      this.container.addEventListener('wheel', () => {
        requestAnimationFrame(() => this.onRangeChange());
      }, { passive: true });
      this.container.addEventListener('dblclick', () => {
        requestAnimationFrame(() => this.onRangeChange());
      });
    }

    _createMainSeries(type) {
      if (this.mainSeries) {
        this._clearPriceLines();
        if (this.markersPlugin && this.markersPlugin.detach) {
          try { this.markersPlugin.detach(); } catch (_) {}
        }
        this.markersPlugin = null;
        this.chart.removeSeries(this.mainSeries);
      }
      this.chartType = type;
      if (type === 'line') {
        this.mainSeries = this.chart.addSeries(LWC.LineSeries, {
          color: '#2962ff',
          lineWidth: 2,
          lastValueVisible: true,
          priceLineVisible: true,
          priceLineColor: '#2962ff',
        });
      } else {
        this.mainSeries = this.chart.addSeries(LWC.CandlestickSeries, {
          upColor: '#089981',
          downColor: '#f23645',
          borderUpColor: '#089981',
          borderDownColor: '#f23645',
          wickUpColor: '#089981',
          wickDownColor: '#f23645',
          lastValueVisible: true,
          priceLineVisible: true,
        });
      }
      if (LWC.createSeriesMarkers) {
        this.markersPlugin = LWC.createSeriesMarkers(this.mainSeries, []);
      }
    }

    resize() {
      const w = this.container.clientWidth;
      const h = this.container.clientHeight;
      if (w > 0 && h > 0) {
        this.chart.applyOptions({ width: w, height: h });
        this.onRangeChange();
      }
    }

    setInteractionEnabled(enabled) {
      this.chart.applyOptions({
        handleScroll: {
          mouseWheel: true,
          pressedMouseMove: enabled,
          horzTouchDrag: enabled,
          vertTouchDrag: enabled,
        },
        handleScale: {
          axisPressedMouseMove: { time: enabled, price: enabled },
          axisDoubleClickReset: { time: enabled, price: enabled },
          mouseWheel: true,
          pinch: enabled,
        },
      });
    }

    setChartType(type) {
      if (type === this.chartType) return;
      const range = this.chart.timeScale().getVisibleLogicalRange();
      this._createMainSeries(type);
      this._applySeriesData();
      this._applyTradeOverlays();
      if (range) {
        try { this.chart.timeScale().setVisibleLogicalRange(range); } catch (_) {}
      }
      this.onRangeChange();
    }

    setIndicators({ ema20, ema50, vol, trades }) {
      if (ema20 !== undefined) {
        this.showEma20 = ema20;
        this.ema20Series.applyOptions({ visible: ema20 });
      }
      if (ema50 !== undefined) {
        this.showEma50 = ema50;
        this.ema50Series.applyOptions({ visible: ema50 });
      }
      if (vol !== undefined) {
        this.showVol = vol;
        this.volumeSeries.applyOptions({ visible: vol });
      }
      if (trades !== undefined) {
        this.showTrades = trades;
        this._applyTradeOverlays();
      }
      if (this.candles.length) {
        this._emitLegendForCandle(this.candles[this.candles.length - 1]);
      }
      this.onRangeChange();
    }

    setScaleMode(mode) {
      this.scaleMode = mode;
      const PSM = LWC.PriceScaleMode || { Normal: 0, Logarithmic: 1, Percentage: 2 };
      const ps = this.chart.priceScale('right');
      if (mode === 'log') {
        ps.applyOptions({ mode: PSM.Logarithmic, autoScale: true });
      } else if (mode === 'pct') {
        ps.applyOptions({ mode: PSM.Percentage, autoScale: true });
      } else {
        ps.applyOptions({ mode: PSM.Normal, autoScale: true });
      }
      this.onRangeChange();
    }

    fitContent() {
      this.chart.priceScale('right').applyOptions({ autoScale: true });
      this.chart.timeScale().fitContent();
      this.onRangeChange();
    }

    setCandles(symbol, tf, candles, keepRange = false) {
      const prevRange = keepRange ? this.chart.timeScale().getVisibleLogicalRange() : null;
      this.symbol = symbol;
      this.tf = tf;

      const sorted = (candles || [])
        .filter((c) => c && Number.isFinite(c.time) && Number.isFinite(c.close))
        .sort((a, b) => a.time - b.time);

      // Deduplicate strictly increasing timestamps
      const dedup = [];
      let lastT = -1;
      for (const c of sorted) {
        if (c.time > lastT) {
          dedup.push(c);
          lastT = c.time;
        } else if (dedup.length) {
          dedup[dedup.length - 1] = c;
        }
      }

      this.candles = dedup;
      this.candleByTime.clear();
      this.timeIndex = [];
      for (let i = 0; i < dedup.length; i++) {
        this.candleByTime.set(dedup[i].time, dedup[i]);
        this.timeIndex.push(dedup[i].time);
      }

      if (dedup.length >= 2) {
        const diffs = [];
        const stepSample = Math.min(dedup.length - 1, 30);
        for (let i = dedup.length - stepSample; i < dedup.length; i++) {
          const d = dedup[i].time - dedup[i - 1].time;
          if (d > 0) diffs.push(d);
        }
        diffs.sort((a, b) => a - b);
        this.avgStepSec = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 3600;
      } else {
        const mapStep = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '6h': 21600, '1D': 86400, '1W': 604800 };
        this.avgStepSec = mapStep[tf] || 3600;
      }

      this._applySeriesData();
      this._applyTradeOverlays();

      if (prevRange && dedup.length) {
        try { this.chart.timeScale().setVisibleLogicalRange(prevRange); } catch (_) {}
      } else if (dedup.length) {
        const total = dedup.length;
        const showBars = Math.min(total, 130);
        this.chart.timeScale().setVisibleLogicalRange({
          from: Math.max(0, total - showBars),
          to: total + 8,
        });
      }

      if (dedup.length) {
        this._emitLegendForCandle(dedup[dedup.length - 1]);
      }
      this.onRangeChange();
    }

    updateLiveBar(bar) {
      if (!bar || !Number.isFinite(bar.time) || !Number.isFinite(bar.close) || !this.candles.length) return;
      const last = this.candles[this.candles.length - 1];
      if (bar.time < last.time) return;
      if (bar.time === last.time) {
        this.candles[this.candles.length - 1] = bar;
      } else {
        this.candles.push(bar);
        this.timeIndex.push(bar.time);
      }
      this.candleByTime.set(bar.time, bar);

      try {
        if (this.chartType === 'line') {
          this.mainSeries.update({ time: bar.time, value: bar.close });
        } else {
          this.mainSeries.update({
            time: bar.time,
            open: bar.open,
            high: bar.high,
            low: bar.low,
            close: bar.close,
          });
        }
        this.volumeSeries.update({
          time: bar.time,
          value: bar.volume || 0,
          color: bar.close >= bar.open ? 'rgba(8,153,129,0.34)' : 'rgba(242,54,69,0.34)',
        });
      } catch (_) {}
      this._emitLegendForCandle(bar);
      this.onRangeChange();
    }

    updateLiveTickPrice(price) {
      if (!Number.isFinite(price) || !this.candles.length) return;
      const last = this.candles[this.candles.length - 1];
      const updated = {
        time: last.time,
        open: last.open,
        high: Math.max(last.high, price),
        low: Math.min(last.low, price),
        close: price,
        volume: last.volume || 0,
      };
      this.updateLiveBar(updated);
    }

    _applySeriesData() {
      const lastClose = this.candles.length ? this.candles[this.candles.length - 1].close : 1;
      const pf = pricePrecision(lastClose);
      this.mainSeries.applyOptions({
        priceFormat: { type: 'price', precision: pf.precision, minMove: pf.minMove },
      });

      if (this.chartType === 'line') {
        this.mainSeries.setData(this.candles.map((c) => ({ time: c.time, value: c.close })));
      } else {
        this.mainSeries.setData(this.candles.map((c) => ({
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        })));
      }

      this.volumeSeries.setData(this.candles.map((c) => ({
        time: c.time,
        value: c.volume || 0,
        color: c.close >= c.open ? 'rgba(8,153,129,0.34)' : 'rgba(242,54,69,0.34)',
      })));
      this.volumeSeries.applyOptions({ visible: this.showVol });

      const e20 = calcEMA(this.candles, 20);
      const e50 = calcEMA(this.candles, 50);
      this.ema20ByTime.clear();
      this.ema50ByTime.clear();
      for (const p of e20) this.ema20ByTime.set(p.time, p.value);
      for (const p of e50) this.ema50ByTime.set(p.time, p.value);
      this.ema20Series.setData(e20);
      this.ema50Series.setData(e50);
      this.ema20Series.applyOptions({ visible: this.showEma20 });
      this.ema50Series.applyOptions({ visible: this.showEma50 });
    }

    setTradesOverlay(tradesForSymbol, selectedTradeId, openPosition, displayMode) {
      this.symbolTrades = tradesForSymbol || [];
      this.selectedTradeId = selectedTradeId || null;
      this.openPosition = openPosition || null;
      if (displayMode) this.tradeDisplayMode = displayMode;
      this._applyTradeOverlays();
      this.onRangeChange();
    }

    setTradeDisplayMode(mode) {
      this.tradeDisplayMode = mode === 'single' ? 'single' : (mode === 'off' ? 'off' : 'all');
      this.showTrades = this.tradeDisplayMode !== 'off';
      this._applyTradeOverlays();
      this.onRangeChange();
    }

    _clearPriceLines() {
      for (const pl of this.priceLines) {
        try { this.mainSeries.removePriceLine(pl); } catch (_) {}
      }
      this.priceLines = [];
    }

    _snapTimeToCandle(t) {
      if (!this.timeIndex.length) return t;
      let lo = 0;
      let hi = this.timeIndex.length - 1;
      if (t <= this.timeIndex[0]) return this.timeIndex[0];
      if (t >= this.timeIndex[hi]) return this.timeIndex[hi];
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const v = this.timeIndex[mid];
        if (v === t) return v;
        if (v < t) lo = mid + 1;
        else hi = mid - 1;
      }
      // Pick the candle whose bucket contains t (timeIndex[hi] <= t)
      return this.timeIndex[Math.max(0, hi)];
    }

    _applyTradeOverlays() {
      this._clearPriceLines();
      // Exact-price ENTRY/EXIT markers, zones, fills & clickable badges are rendered cleanly on the canvas overlay
      if (this.markersPlugin) {
        this.markersPlugin.setMarkers([]);
      }
      if (!this.showTrades || this.tradeDisplayMode === 'off' || !this.candles.length) {
        return;
      }

      const selectedTrade = this.symbolTrades.find((tr) => tr.id === this.selectedTradeId) || null;
      if (this.tradeDisplayMode === 'single' && !selectedTrade) {
        return;
      }

      // Price lines on right Y-axis: selected trade entry/exit or live open position entry
      const entryPxOf = (tr) => (Number.isFinite(tr.entry_px) ? tr.entry_px
        : (Number.isFinite(tr.entry_price) ? tr.entry_price : tr.avg_entry));
      if (selectedTrade && Number.isFinite(entryPxOf(selectedTrade))) {
        const isLong = selectedTrade.side === 'LONG';
        const pnl = Number.isFinite(selectedTrade.pnl_usd) ? selectedTrade.pnl_usd : 0;
        const pnlColor = pnl >= 0 ? '#089981' : '#f23645';
        this.priceLines.push(this.mainSeries.createPriceLine({
          price: entryPxOf(selectedTrade),
          color: isLong ? '#089981' : '#f23645',
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: `VSTUP ${selectedTrade.side}`,
        }));
        const realExit = Number.isFinite(selectedTrade.exit_px) ? selectedTrade.exit_px
          : (Number.isFinite(selectedTrade.exit_price) ? selectedTrade.exit_price : selectedTrade.avg_exit);
        const exitPx = selectedTrade.status === 'CLOSED' && Number.isFinite(realExit)
          ? realExit
          : (selectedTrade.last_price ?? selectedTrade.mark_price);
        if (Number.isFinite(exitPx)) {
          this.priceLines.push(this.mainSeries.createPriceLine({
            price: exitPx,
            color: pnlColor,
            lineWidth: 1,
            lineStyle: selectedTrade.status === 'CLOSED' ? 3 : 1,
            axisLabelVisible: true,
            title: `${selectedTrade.status === 'CLOSED' ? 'VÝSTUP' : 'AKTUÁLNÍ'} ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}`,
          }));
        }
      } else if (this.openPosition && Number.isFinite(this.openPosition.entry)) {
        const isLong = this.openPosition.side === 'LONG';
        const upnl = this.openPosition.upnl || 0;
        this.priceLines.push(this.mainSeries.createPriceLine({
          price: this.openPosition.entry,
          color: isLong ? '#089981' : '#f23645',
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: `OTEVŘENO ${this.openPosition.side} ${upnl >= 0 ? '+' : ''}$${upnl.toFixed(2)}`,
        }));
      }
    }

    focusTrade(trade) {
      if (!trade || !this.timeIndex.length) return;
      const openIdx = this.timeToLogical(trade.entry_t || trade.open_t);
      const endT = trade.exit_t || trade.close_t || this.timeIndex[this.timeIndex.length - 1];
      const closeIdx = this.timeToLogical(endT);
      const span = Math.max(12, closeIdx - openIdx);
      const padLeft = Math.max(10, Math.round(span * 0.45));
      const padRight = Math.max(10, Math.round(span * 0.45));
      try {
        this.chart.priceScale('right').applyOptions({ autoScale: true });
        this.chart.timeScale().setVisibleLogicalRange({
          from: openIdx - padLeft,
          to: closeIdx + padRight,
        });
      } catch (_) {}
      this.onRangeChange();
    }

    // ---- Coordinate conversion with full extrapolation beyond loaded candles ----

    timeToLogical(t) {
      const idx = this.timeIndex;
      const n = idx.length;
      if (!n) return 0;
      const step = this.avgStepSec || 3600;
      if (t <= idx[0]) {
        return (t - idx[0]) / step;
      }
      if (t >= idx[n - 1]) {
        return (n - 1) + (t - idx[n - 1]) / step;
      }
      let lo = 0;
      let hi = n - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (idx[mid] === t) return mid;
        if (idx[mid] < t) lo = mid + 1;
        else hi = mid - 1;
      }
      const i0 = Math.max(0, hi);
      const i1 = Math.min(n - 1, lo);
      const span = idx[i1] - idx[i0];
      if (span <= 0) return i0;
      return i0 + (t - idx[i0]) / span;
    }

    logicalToTime(logical) {
      const idx = this.timeIndex;
      const n = idx.length;
      if (!n) return Math.floor(Date.now() / 1000);
      const step = this.avgStepSec || 3600;
      if (logical <= 0) return Math.round(idx[0] + logical * step);
      if (logical >= n - 1) return Math.round(idx[n - 1] + (logical - (n - 1)) * step);
      const i0 = Math.floor(logical);
      const i1 = Math.min(n - 1, i0 + 1);
      const frac = logical - i0;
      return Math.round(idx[i0] + frac * (idx[i1] - idx[i0]));
    }

    timeToX(t) {
      const logical = this.timeToLogical(t);
      if (!Number.isFinite(logical)) return null;
      const ts = this.chart.timeScale();
      // Lightweight Charts v5 logicalToCoordinate requires INTEGER logical index (floats return 0!)
      const i0 = Math.floor(logical);
      const frac = logical - i0;
      const x0 = ts.logicalToCoordinate(i0);
      if (x0 == null) return null;
      if (Math.abs(frac) < 1e-6) return x0;
      const x1 = ts.logicalToCoordinate(i0 + 1);
      if (x1 == null) return x0;
      return x0 + frac * (x1 - x0);
    }

    // X of the CENTER of the candle whose bucket [time_i, time_i+1) contains t (TradingView-like).
    // Used for trade ENTRY/EXIT/fill markers so they never drift onto a neighbouring candle on 1D/1W.
    candleIndexOf(t) {
      const idx = this.timeIndex;
      const n = idx.length;
      if (!n || !Number.isFinite(t)) return null;
      const step = this.avgStepSec || 3600;
      if (t < idx[0] || t >= idx[n - 1] + step) return null;
      let lo = 0;
      let hi = n - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (idx[mid] <= t) lo = mid + 1;
        else hi = mid - 1;
      }
      return Math.max(0, hi);
    }

    timeToXSnap(t) {
      const i = this.candleIndexOf(t);
      if (i == null) return this.timeToX(t);
      const x = this.chart.timeScale().logicalToCoordinate(i);
      return x == null ? this.timeToX(t) : x;
    }

    xToTime(x) {
      const logical = this.chart.timeScale().coordinateToLogical(x);
      if (logical == null || !Number.isFinite(logical)) return null;
      return this.logicalToTime(logical);
    }

    priceToY(price) {
      if (price == null || !Number.isFinite(price)) return null;
      const y = this.mainSeries.priceToCoordinate(price);
      return y == null ? null : y;
    }

    yToPrice(y) {
      const p = this.mainSeries.coordinateToPrice(y);
      return p == null || !Number.isFinite(p) ? null : p;
    }

    snapPointWithMagnet(x, y) {
      const t = this.xToTime(x);
      const p = this.yToPrice(y);
      if (t == null || p == null) return null;
      if (!this.candles.length) return { time: t, price: p };

      const logical = Math.round(this.timeToLogical(t));
      if (logical < 0 || logical >= this.candles.length) {
        return { time: t, price: p };
      }
      const c = this.candles[logical];
      const candidates = [c.open, c.high, c.low, c.close];
      let bestP = p;
      let bestDist = Infinity;
      for (const cp of candidates) {
        const cy = this.priceToY(cp);
        if (cy != null) {
          const d = Math.abs(cy - y);
          if (d < bestDist) {
            bestDist = d;
            bestP = cp;
          }
        }
      }
      return { time: c.time, price: bestDist <= 28 ? bestP : p };
    }

    getPlotSize() {
      const w = this.container.clientWidth;
      const h = this.container.clientHeight;
      let priceAxisW = 64;
      let timeAxisH = 26;
      try {
        priceAxisW = this.chart.priceScale('right').width() || 64;
        timeAxisH = this.chart.timeScale().height() || 26;
      } catch (_) {}
      return {
        width: w,
        height: h,
        plotW: Math.max(0, w - priceAxisW),
        plotH: Math.max(0, h - timeAxisH),
      };
    }

    _handleCrosshair(param) {
      if (!param || !param.time) {
        if (this.candles.length) {
          this._emitLegendForCandle(this.candles[this.candles.length - 1]);
        }
        this.onCrosshairMove(null);
        return;
      }
      const c = this.candleByTime.get(param.time);
      if (c) this._emitLegendForCandle(c);
      this.onCrosshairMove(param);
    }

    _emitLegendForCandle(c) {
      if (!c) return;
      const chg = c.open ? ((c.close - c.open) / c.open) * 100 : 0;
      this.onLegendUpdate({
        symbol: this.symbol,
        tf: this.tf,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
        chgPct: chg,
        time: c.time,
        ema20: this.showEma20 ? this.ema20ByTime.get(c.time) : null,
        ema50: this.showEma50 ? this.ema50ByTime.get(c.time) : null,
      });
    }
  }

  window.ApexChart = {
    ChartController,
    fmtPrice,
    fmtVol,
    fmtTimePrague,
    fmtShortTimePrague,
  };
})();
