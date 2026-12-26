/* app.js — Main orchestrator for APEX Terminal */
(function () {
  'use strict';

  const Api = window.ApexApi;
  const { ChartController, fmtPrice, fmtVol } = window.ApexChart;
  const { DrawingManager, PALETTE } = window.ApexDrawings;
  const { PanelsController, fmtUsd, fmtPct, clsSign, esc } = window.ApexPanels;
  const { JournalController } = window.ApexJournal;

  const state = {
    accounts: [],
    acct: '',
    lastPaperAcct: '',
    symbol: 'BTCUSDT',
    tf: '6h',
    view: 'chart', // chart | calendar | analytics
    summary: null,
    trades: [],
    symbolTrades: [], // All trades for currently viewed symbol (never truncated by 1500 limit)
    positions: [],
    orders: [],
    rebalances: [],
    symbols: [],
    equity: [],
    selectedTradeId: null,
    tradeDisplayMode: 'all', // 'all' | 'single' | 'off'
    popoverTradeId: null,
    loadingHistory: false,
    noMoreHistory: false,
    sse: null,
    textCallback: null,
  };

  let chartCtrl = null;
  let drawMgr = null;
  let panels = null;
  let journal = null;

  function setChartStatus(msg) {
    const el = document.getElementById('chart-status');
    if (!el) return;
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
    } else {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
  }

  function fmtPeriodShort(summary) {
    if (!summary) return { short: '', full: '' };
    const isBt = summary.kind === 'backtest';
    const full = summary.period_label || '';
    const days = Number.isFinite(summary.period_days)
      ? summary.period_days
      : (Number.isFinite(summary.start_t) && Number.isFinite(summary.updated_t)
        ? Math.max(0, (summary.updated_t - summary.start_t) / 86400)
        : null);
    if (isBt) {
      const yrs = days != null ? (days / 365.25).toFixed(1).replace('.', ',') : '6,9';
      const cagr = Number.isFinite(summary.cagr_pct) ? ` · ${summary.cagr_pct.toFixed(0)}%/r` : '';
      return {
        short: `2020–2026 (${yrs} r.${cagr})`,
        full: full || `1. 1. 2020 – 30. 11. 2026 (${yrs} r., bez reinvestice${Number.isFinite(summary.cagr_pct) ? `, CAGR ${summary.cagr_pct.toFixed(1)}%/r` : ''})`,
      };
    }
    const dInt = days != null ? Math.max(1, Math.round(days)) : null;
    let startShort = '';
    if (Number.isFinite(summary.start_t)) {
      const sd = new Date(summary.start_t * 1000);
      startShort = `od ${sd.getDate()}.${sd.getMonth() + 1}.`;
    }
    return {
      short: dInt != null ? `${startShort || 'Live'} (${dInt} d)` : 'Live účet',
      full: full || (dInt != null ? `Live účet · za posledních ${dInt} dní` : 'Live účet'),
    };
  }

  function isBacktestAcct(acctId) {
    if (state.summary && state.summary.id === acctId) return state.summary.kind === 'backtest';
    const found = state.accounts.find((a) => a.id === acctId);
    return found ? found.kind === 'backtest' : String(acctId || '').startsWith('backtest');
  }

  function updateLiveUpnlKpi(ps) {
    const upnlBox = document.getElementById('kpi-upnl-box');
    const upnlEl = document.getElementById('kpi-upnl');
    const upnlLbl = document.getElementById('kpi-upnl-label');
    if (!upnlEl || !upnlBox) return;
    const isBt = isBacktestAcct(state.acct);
    if (isBt) {
      upnlBox.classList.add('hidden');
      return;
    }
    upnlBox.classList.remove('hidden');
    if (!ps) ps = panels ? panels.computePositionsSummary() : null;
    if (!ps) return;
    if (upnlLbl) upnlLbl.textContent = `Otevř. (${ps.count})`;
    upnlEl.textContent = `${fmtUsd(ps.total_upnl_usd)} (${fmtPct(ps.total_upnl_pct)})`;
    upnlEl.className = `tb-kpi-val num ${clsSign(ps.total_upnl_usd)}`;
    upnlBox.title = `Celkem ${ps.count} otevřených pozic: ${ps.n_profit} v plusu, ${ps.n_loss} v mínusu · Long ${fmtUsd(ps.long_upnl_usd)} / Short ${fmtUsd(ps.short_upnl_usd)}`;
  }

  function updateTopbarKpis(summary) {
    if (!summary) return;
    const isBt = summary.kind === 'backtest';
    const eq = Number.isFinite(summary.equity_live) ? summary.equity_live : summary.equity;
    const eqEl = document.getElementById('kpi-equity');
    const retEl = document.getElementById('kpi-ret');
    const retLbl = document.getElementById('kpi-ret-label');
    const retBox = document.getElementById('kpi-ret-box');
    const wrEl = document.getElementById('kpi-wr');
    const wrLbl = document.getElementById('kpi-wr-label');
    const wrBox = document.getElementById('kpi-wr-box');
    const levEl = document.getElementById('kpi-lev');
    const levLbl = document.getElementById('kpi-lev-label');
    const levBox = document.getElementById('kpi-lev-box');

    if (eqEl) eqEl.textContent = fmtUsd(eq, false);

    const period = fmtPeriodShort(summary);
    if (retLbl) retLbl.textContent = period.short ? `Výnos · ${period.short}` : 'Výnos';
    if (retEl) {
      retEl.textContent = fmtPct(summary.ret_pct);
      retEl.className = `tb-kpi-val num ${clsSign(summary.ret_pct)}`;
    }
    if (retBox) {
      retBox.title = `Výnos ${fmtPct(summary.ret_pct)} · ${period.full}`;
    }

    if (wrLbl) {
      wrLbl.textContent = Number.isFinite(summary.n_closed) ? `Win Rate (${summary.n_closed})` : 'Win Rate';
    }
    if (wrEl) {
      wrEl.textContent = Number.isFinite(summary.win_rate) ? summary.win_rate.toFixed(1) + '%' : '—';
    }
    if (wrBox) {
      wrBox.title = `Win Rate uzavřených obchodů: ${summary.wins ?? 0} ziskových / ${summary.losses ?? 0} ztrátových (${period.full})`;
    }

    const curLev = Number.isFinite(summary.cur_gross_lev) ? summary.cur_gross_lev : summary.gross_lev;
    const avgLev = Number.isFinite(summary.avg_gross_lev) ? summary.avg_gross_lev : null;
    if (levLbl) levLbl.textContent = isBt ? 'Páka (Ø / konec)' : 'Páka (teď / Ø)';
    if (levEl) {
      if (isBt && avgLev != null) {
        levEl.textContent = `Ø ${avgLev.toFixed(2)}×`;
      } else if (curLev != null && avgLev != null) {
        levEl.textContent = `${curLev.toFixed(2)}× / Ø${avgLev.toFixed(2)}×`;
      } else if (curLev != null) {
        levEl.textContent = `${curLev.toFixed(2)}×`;
      } else {
        levEl.textContent = '—';
      }
    }
    if (levBox) {
      levBox.title = isBt
        ? `Průměrná hrubá páka během backtestu: ${avgLev != null ? avgLev.toFixed(2) + '×' : '—'} (na konci simulace: ${curLev != null ? curLev.toFixed(2) + '×' : '—'})`
        : `Aktuální hrubá páka: ${curLev != null ? curLev.toFixed(2) + '×' : '—'}${avgLev != null ? ` · Průměrná: ${avgLev.toFixed(2)}×` : ''}`;
    }

    updateLiveUpnlKpi(panels ? panels.computePositionsSummary() : null);
  }

  function updateLegend(info) {
    const set = (id, v, cls) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = v;
      if (cls !== undefined) el.className = cls;
    };
    set('leg-symbol', info.symbol);
    set('leg-tf', info.tf);
    const chgCls = clsSign(info.chgPct);
    set('leg-o', fmtPrice(info.open), chgCls);
    set('leg-h', fmtPrice(info.high), chgCls);
    set('leg-l', fmtPrice(info.low), chgCls);
    set('leg-c', fmtPrice(info.close), chgCls);
    set('leg-chg', fmtPct(info.chgPct), `leg-chg ${chgCls}`);
    set('leg-vol', `Vol ${fmtVol(info.volume)}`);

    const posEl = document.getElementById('leg-pos');
    if (posEl) {
      const pos = state.positions.find((p) => p.symbol === state.symbol);
      if (pos) {
        posEl.innerHTML = `<span class="${pos.side === 'LONG' ? 'pos' : 'neg'}">${pos.side}</span> ${fmtUsd(Math.abs(pos.notional || 0), false)} (<span class="${clsSign(pos.upnl)}">${fmtUsd(pos.upnl)}</span>)`;
      } else {
        posEl.textContent = '';
      }
    }

    const emaEl = document.getElementById('leg-ema');
    if (emaEl) {
      const parts = [];
      if (Number.isFinite(info.ema20)) parts.push(`<span style="color:#f0b90b">EMA20 ${fmtPrice(info.ema20)}</span>`);
      if (Number.isFinite(info.ema50)) parts.push(`<span style="color:#9b72ff">EMA50 ${fmtPrice(info.ema50)}</span>`);
      emaEl.innerHTML = parts.join('');
    }
  }

  function updateFloatingBar(drawing) {
    const bar = document.getElementById('draw-float-bar');
    if (!bar) return;
    if (!drawing) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');

    bar.querySelectorAll('.dfb-swatch').forEach((sw) => {
      sw.classList.toggle('active', sw.dataset.color === (drawing.color || '#2962ff'));
    });

    const wSel = document.getElementById('dfb-width');
    const sSel = document.getElementById('dfb-style');
    const lockBtn = document.getElementById('dfb-lock');
    if (wSel) wSel.value = String(drawing.width || 1.5);
    if (sSel) sSel.value = drawing.style || 'solid';
    if (lockBtn) {
      lockBtn.classList.toggle('active', !!drawing.locked);
      lockBtn.textContent = drawing.locked ? 'Odemknout' : 'Zamknout';
    }
  }

  function initFloatingBar() {
    const colorsEl = document.getElementById('dfb-colors');
    if (colorsEl) {
      colorsEl.innerHTML = PALETTE.map(
        (c) => `<button type="button" class="dfb-swatch" data-color="${c}" style="background:${c}" aria-label="Barva ${c}"></button>`
      ).join('');
      colorsEl.querySelectorAll('.dfb-swatch').forEach((sw) => {
        sw.addEventListener('click', () => {
          drawMgr.updateSelectedStyle({ color: sw.dataset.color });
        });
      });
    }

    const wSel = document.getElementById('dfb-width');
    if (wSel) {
      wSel.addEventListener('change', () => {
        drawMgr.updateSelectedStyle({ width: parseFloat(wSel.value) });
      });
    }

    const sSel = document.getElementById('dfb-style');
    if (sSel) {
      sSel.addEventListener('change', () => {
        drawMgr.updateSelectedStyle({ style: sSel.value });
      });
    }

    const lockBtn = document.getElementById('dfb-lock');
    if (lockBtn) {
      lockBtn.addEventListener('click', () => {
        const sel = drawMgr.getSelected();
        if (sel) drawMgr.updateSelectedStyle({ locked: !sel.locked });
      });
    }

    const delBtn = document.getElementById('dfb-delete');
    if (delBtn) {
      delBtn.addEventListener('click', () => drawMgr.deleteSelected());
    }
  }

  function setActiveView(view) {
    state.view = view;
    document.querySelectorAll('#view-switcher .tb-view-btn').forEach((b) => {
      const act = b.dataset.view === view;
      b.classList.toggle('active', act);
      b.setAttribute('aria-selected', act ? 'true' : 'false');
    });
    document.querySelectorAll('.center-column > .view-pane').forEach((p) => {
      p.classList.toggle('active', p.id === `view-${view}`);
    });
    if (view === 'chart') {
      setTimeout(() => {
        chartCtrl.resize();
        drawMgr.resize();
      }, 20);
    } else if (view === 'live') {
      panels?.renderLivePositionsView();
    } else if (view === 'analytics') {
      setTimeout(() => journal.renderAnalyticsCharts(), 30);
    }
  }

  function fmtDateTimeShort(t) {
    if (!Number.isFinite(t)) return '—';
    const d = new Date(t * 1000);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yy = String(d.getFullYear()).slice(2);
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${dd}.${mm}.${yy} ${hh}:${mi}`;
  }

  function fmtDurShort(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '—';
    const h = sec / 3600;
    if (h < 24) return `${h.toFixed(1)} h`;
    const d = Math.floor(h / 24);
    const rh = Math.round(h - d * 24);
    return `${d}d ${rh}h`;
  }

  function updateAccountBadge() {
    const sel = document.getElementById('account-select');
    const liveBtn = document.getElementById('btn-switch-live');
    const modeBadge = document.getElementById('acct-mode-badge');
    const isBt = isBacktestAcct(state.acct);
    if (sel) sel.classList.toggle('is-backtest', isBt);
    if (modeBadge) {
      modeBadge.textContent = isBt ? 'BACKTEST' : 'LIVE ÚČET';
      modeBadge.classList.toggle('is-bt', isBt);
      modeBadge.classList.toggle('is-live', !isBt);
      modeBadge.title = isBt
        ? 'Historický backtest 2020–2026 (stejná strategie jako live účet)'
        : 'Živý obchodní účet s reálnými cenami a otevřenými pozicemi';
    }
    if (liveBtn) {
      if (isBt) {
        liveBtn.textContent = '→ Live';
        liveBtn.classList.remove('hidden');
      } else {
        liveBtn.classList.add('hidden');
      }
    }
  }

  function switchToLivePaper() {
    const defPaper = state.accounts.find((a) => a.is_default && a.kind !== 'backtest')
      || state.accounts.find((a) => a.kind !== 'backtest');
    const target = state.accounts.some((a) => a.id === state.lastPaperAcct && a.kind !== 'backtest')
      ? state.lastPaperAcct
      : (defPaper ? defPaper.id : '');
    if (target) loadAccount(target, true);
  }

  function switchToBacktest() {
    const bt = state.accounts.find((a) => a.kind === 'backtest');
    if (bt) {
      loadAccount(bt.id, true);
    }
  }

  function syncTradeControlUI() {
    const mode = state.tradeDisplayMode;
    document.getElementById('btn-trades-all')?.classList.toggle('active', mode === 'all');
    document.getElementById('btn-trades-single')?.classList.toggle('active', mode === 'single');
    document.getElementById('btn-trades-off')?.classList.toggle('active', mode === 'off');
    const clearBtn = document.getElementById('btn-clear-trade-sel');
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', !state.selectedTradeId && !state.popoverTradeId);
    }
  }

  function clearTradeSelection() {
    state.selectedTradeId = null;
    hideTradePopover();
    panels?.setSelectedTradeId(null);
    syncSymbolOverlays();
    syncTradeControlUI();
  }

  function setTradeDisplayMode(mode) {
    state.tradeDisplayMode = mode === 'single' ? 'single' : (mode === 'off' ? 'off' : 'all');
    const show = state.tradeDisplayMode !== 'off';
    if (!show) hideTradePopover();

    const symTrades = getActiveSymbolTrades();
    if (state.tradeDisplayMode === 'single') {
      if (!state.selectedTradeId || !symTrades.some((t) => t.id === state.selectedTradeId)) {
        if (symTrades.length) {
          state.selectedTradeId = symTrades[0].id;
          panels.setSelectedTradeId(symTrades[0].id);
          const idx = panels.filteredTrades.findIndex((t) => t.id === symTrades[0].id);
          panels.renderTradeInspector(symTrades[0], idx, panels.filteredTrades.length);
        }
      }
    }

    chartCtrl?.setIndicators({ trades: show });
    chartCtrl?.setTradeDisplayMode(state.tradeDisplayMode);
    drawMgr?.setTradeDisplayMode(state.tradeDisplayMode);
    syncSymbolOverlays();
    syncTradeControlUI();
    if (state.popoverTradeId) {
      const tr = findTradeById(state.popoverTradeId);
      if (tr) updatePopoverModeBtn();
    }
    Api.savePrefs({ tradeMode: state.tradeDisplayMode });
  }

  function getActiveSymbolTrades() {
    if (state.symbolTrades.length && state.symbolTrades[0].symbol === state.symbol) {
      return state.symbolTrades;
    }
    return state.trades.filter((t) => t.symbol === state.symbol);
  }

  function findTradeById(id) {
    if (!id) return null;
    return state.symbolTrades.find((t) => t.id === id)
      || state.trades.find((t) => t.id === id)
      || null;
  }

  function updatePopoverModeBtn() {
    const btn = document.getElementById('tp-toggle-mode');
    if (!btn) return;
    const total = state.symbolTrades.length;
    if (state.tradeDisplayMode === 'single') {
      btn.textContent = total > 1 ? `Ukázat všechny (${total})` : 'Všechny obchody';
    } else {
      btn.textContent = 'Izolovat jen tento';
    }
  }

  function hideTradePopover() {
    state.popoverTradeId = null;
    const pop = document.getElementById('trade-popover');
    if (pop) pop.classList.add('hidden');
  }

  function showTradePopover(tr, clickPos = null) {
    const pop = document.getElementById('trade-popover');
    const stage = document.getElementById('chart-stage');
    if (!pop || !stage || !tr) return;

    state.popoverTradeId = tr.id;
    const isLong = tr.side === 'LONG';
    const pnl = Number.isFinite(tr.pnl_usd) ? tr.pnl_usd : 0;
    const pct = Number.isFinite(tr.pnl_pct) ? tr.pnl_pct : 0;
    const isWin = pnl >= 0;
    const fills = Array.isArray(tr.fills) ? tr.fills : [];
    const firstEntryPx = Number.isFinite(tr.entry_px) ? tr.entry_px
      : (Number.isFinite(tr.entry_price) ? tr.entry_price
      : (fills.length && Number.isFinite(fills[0].price) ? fills[0].price : tr.avg_entry));
    const exitPx = tr.status === 'CLOSED'
      ? (Number.isFinite(tr.exit_px) ? tr.exit_px
        : (Number.isFinite(tr.exit_price) ? tr.exit_price
        : (fills.length && Number.isFinite(fills[fills.length - 1].price) ? fills[fills.length - 1].price : tr.avg_exit)))
      : (tr.last_price ?? tr.mark_price ?? tr.avg_entry);
    const entryT = Number.isFinite(tr.entry_t) ? tr.entry_t : tr.open_t;
    const exitT = Number.isFinite(tr.exit_t) ? tr.exit_t : tr.close_t;

    const sideEl = document.getElementById('tp-side');
    if (sideEl) {
      sideEl.textContent = isLong ? '▲ LONG' : '▼ SHORT';
      sideEl.className = `tp-side ${isLong ? 'long' : 'short'}`;
    }
    const symEl = document.getElementById('tp-symbol');
    if (symEl) symEl.textContent = tr.symbol;
    const isBt = isBacktestAcct(state.acct);
    const stEl = document.getElementById('tp-status');
    if (stEl) {
      stEl.textContent = tr.status === 'OPEN' ? (isBt ? 'OTEVŘ. NA KONCI BT' : 'OTEVŘENO') : 'UZAVŘENO';
      stEl.className = `tp-status ${tr.status === 'OPEN' ? 'open' : ''}`;
    }

    const hero = document.getElementById('tp-pnl-hero');
    if (hero) {
      hero.innerHTML = `<span class="tp-pnl-usd ${clsSign(pnl)}">${fmtUsd(pnl)}</span><span class="tp-pnl-pct ${clsSign(pct)}">(${fmtPct(pct)})</span>`;
    }

    const costTotal = (tr.fees || 0) + (tr.slippage_usd || 0);
    const fundingVal = Number.isFinite(tr.funding) ? tr.funding : 0;
    const maxNot = Number.isFinite(tr.max_notional) ? tr.max_notional : 0;
    const durSec = Number.isFinite(tr.hold_h) ? tr.hold_h * 3600 : NaN;
    const grid = document.getElementById('tp-grid');
    if (grid) {
      grid.innerHTML = `
        <div class="tp-cell">
          <div class="tp-lbl">1. VSTUP (Ø ${fmtPrice(tr.avg_entry)})</div>
          <div class="tp-val">${fmtPrice(firstEntryPx)}</div>
          <div class="tp-sub">${fmtDateTimeShort(entryT)}</div>
        </div>
        <div class="tp-cell">
          <div class="tp-lbl">${tr.status === 'CLOSED' ? `POSL. VÝSTUP (Ø ${fmtPrice(tr.avg_exit)})` : (isBt ? 'CENA NA KONCI BACKTESTU' : 'AKTUÁLNÍ CENA')}</div>
          <div class="tp-val ${isWin ? 'pos' : 'neg'}">${fmtPrice(exitPx)}</div>
          <div class="tp-sub">${tr.status === 'CLOSED' ? fmtDateTimeShort(exitT) : (isBt ? (Number.isFinite(tr.mark_t) ? fmtDateTimeShort(tr.mark_t) : '30. 11. 2026') : 'běží živě')}</div>
        </div>
        <div class="tp-cell">
          <div class="tp-lbl">MAX VELIKOST · DOKUPY</div>
          <div class="tp-val">${fmtUsd(maxNot, false)}</div>
          <div class="tp-sub">${tr.n_fills || 1} exekucí · ${fmtDurShort(durSec)}</div>
        </div>
        <div class="tp-cell">
          <div class="tp-lbl">POPLATKY · FUNDING</div>
          <div class="tp-val">${fmtUsd(-costTotal)} / <span class="${clsSign(fundingVal)}">${fmtUsd(fundingVal)}</span></div>
          <div class="tp-sub">MFE ${fmtPct(tr.mfe_pct, 1)} · MAE ${fmtPct(tr.mae_pct, 1)}</div>
        </div>
      `;
    }

    updatePopoverModeBtn();
    pop.classList.remove('hidden');

    // Position popover smartly inside chart-stage (near click or top-right when chosen from list)
    const rect = stage.getBoundingClientRect();
    const popW = pop.offsetWidth || 308;
    const popH = pop.offsetHeight || 220;
    const rightGutter = 82; // leave price scale visible
    let left;
    let top;
    if (clickPos && Number.isFinite(clickPos.x) && Number.isFinite(clickPos.y)) {
      left = clickPos.x + 18;
      if (left + popW > rect.width - rightGutter) left = clickPos.x - popW - 18;
      top = clickPos.y - popH * 0.45;
    } else {
      left = rect.width - popW - rightGutter;
      top = 48;
    }
    left = Math.max(10, Math.min(rect.width - popW - rightGutter, left));
    top = Math.max(42, Math.min(rect.height - popH - 36, top));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function syncSymbolOverlays() {
    const symTrades = getActiveSymbolTrades();
    const openPos = state.positions.find((p) => p.symbol === state.symbol) || null;
    const show = state.tradeDisplayMode !== 'off';
    const allBtn = document.getElementById('btn-trades-all');
    if (allBtn) {
      allBtn.textContent = `Všechny (${symTrades.length})`;
      allBtn.title = symTrades.length <= 1
        ? `Na coinu ${state.symbol} má tento účet celkem ${symTrades.length} obchod${symTrades.length === 1 ? '' : 'ů'}`
        : `Zobrazí všech ${symTrades.length} obchodů na coinu ${state.symbol} najednou`;
    }
    chartCtrl.setTradesOverlay(symTrades, state.selectedTradeId, openPos, state.tradeDisplayMode);
    drawMgr.setTradeZones(symTrades, state.selectedTradeId, show, state.tradeDisplayMode);
    syncTradeControlUI();
  }

  async function loadSymbol(symbol, tf = state.tf, focusTradeObj = null) {
    const symbolChanged = symbol !== state.symbol;
    state.symbol = symbol;
    state.tf = tf;
    state.noMoreHistory = false;
    state.loadingHistory = false;

    if (symbolChanged && !focusTradeObj) {
      state.selectedTradeId = null;
      hideTradePopover();
      panels.setSelectedTradeId(null);
    }

    const tbSym = document.getElementById('tb-symbol-name');
    if (tbSym) tbSym.textContent = symbol;

    document.querySelectorAll('#tf-switcher .tb-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tf === tf);
    });

    panels.setActiveSymbol(symbol);
    setChartStatus(`Načítám ${symbol} (${tf})...`);

    let fromParam = null;
    let toParam = null;
    if (focusTradeObj && isBacktestAcct(state.acct)) {
      const stepMap = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '6h': 21600, '1D': 86400, '1W': 604800 };
      const step = stepMap[tf] || 21600;
      const startT = Number.isFinite(focusTradeObj.entry_t) ? focusTradeObj.entry_t : focusTradeObj.open_t;
      const endT = Number.isFinite(focusTradeObj.exit_t)
        ? focusTradeObj.exit_t
        : (Number.isFinite(focusTradeObj.close_t) ? focusTradeObj.close_t : focusTradeObj.mark_t);
      if (Number.isFinite(endT)) {
        toParam = endT + step * 80;
        if (Number.isFinite(startT) && (endT - startT) > step * 850) {
          fromParam = Math.max(0, startT - step * 40);
        }
      }
    }

    try {
      const [candles, drawings, symTrades] = await Promise.all([
        Api.getCandles(symbol, tf, fromParam, toParam, 1000),
        Api.getDrawings(symbol),
        Api.getTrades(state.acct, { symbol, limit: 2000 }).catch(() => null),
      ]);

      if (Array.isArray(symTrades)) {
        // Preserve already-fetched detailed fills if we had them
        const prevMap = new Map(state.symbolTrades.map((t) => [t.id, t]));
        state.symbolTrades = symTrades.map((t) => {
          const prev = prevMap.get(t.id);
          if (prev && Array.isArray(prev.fills) && prev.fills.length && (!t.fills || !t.fills.length)) {
            return { ...t, fills: prev.fills };
          }
          return t;
        });
      } else {
        state.symbolTrades = state.trades.filter((t) => t.symbol === symbol);
      }

      setChartStatus('');
      chartCtrl.setCandles(symbol, tf, candles, false);
      drawMgr.setSymbolData(symbol, drawings);

      // Keep right-hand Detail obchodu synced with current symbol (avoid stale AEROUSDT while viewing ZROUSDT)
      if (!focusTradeObj && state.symbolTrades.length) {
        const latest = state.symbolTrades[0];
        const idx = panels.filteredTrades.findIndex((t) => t.id === latest.id);
        panels.renderTradeInspector(latest, idx, panels.filteredTrades.length);
      }

      syncSymbolOverlays();

      if (focusTradeObj) {
        chartCtrl.focusTrade(focusTradeObj);
      }

      Api.savePrefs({ symbol, tf });
      reconnectStream();
    } catch (err) {
      setChartStatus(`Nepodařilo se načíst svíčky pro ${symbol}: ${err.message}`);
    }
  }

  async function maybeLazyLoadHistory() {
    if (state.loadingHistory || state.noMoreHistory || !chartCtrl.candles.length) return;
    const range = chartCtrl.chart.timeScale().getVisibleLogicalRange();
    if (!range || range.from > 15) return;

    state.loadingHistory = true;
    const firstT = chartCtrl.candles[0].time;
    try {
      const older = await Api.getCandles(state.symbol, state.tf, null, firstT - 1, 1000);
      if (!older || !older.length) {
        state.noMoreHistory = true;
      } else {
        const merged = [...older, ...chartCtrl.candles];
        const prevLen = chartCtrl.candles.length;
        const shift = merged.length - prevLen;
        const curRange = chartCtrl.chart.timeScale().getVisibleLogicalRange();
        chartCtrl.setCandles(state.symbol, state.tf, merged, false);
        if (curRange && shift > 0) {
          chartCtrl.chart.timeScale().setVisibleLogicalRange({
            from: curRange.from + shift,
            to: curRange.to + shift,
          });
        }
        syncSymbolOverlays();
      }
    } catch (_) {
      state.noMoreHistory = true;
    } finally {
      state.loadingHistory = false;
    }
  }

  async function selectTrade(trade, switchToChart = true, opts = {}) {
    if (!trade) return;
    const { clickPos = null, focusChart = true, openPopover = true } = opts;
    if (state.tradeDisplayMode === 'off') {
      state.tradeDisplayMode = 'all';
      chartCtrl?.setIndicators({ trades: true });
      chartCtrl?.setTradeDisplayMode('all');
      drawMgr?.setTradeDisplayMode('all');
    }
    state.selectedTradeId = trade.id;
    panels.setSelectedTradeId(trade.id);
    syncTradeControlUI();

    const list = panels.filteredTrades.length ? panels.filteredTrades : state.trades;
    const idx = list.findIndex((t) => t.id === trade.id);

    // Fetch full trade detail (fills) if missing (e.g. backtest)
    let fullTrade = trade;
    if (!Array.isArray(trade.fills) || !trade.fills.length) {
      panels.renderTradeInspector(trade, idx, list.length);
      if (openPopover) showTradePopover(trade, clickPos);
      try {
        const detailed = await Api.getTradeDetail(state.acct, trade.id);
        if (detailed && detailed.id) {
          fullTrade = detailed;
          Object.assign(trade, detailed);
          const inSym = state.symbolTrades.find((t) => t.id === detailed.id);
          if (inSym && inSym !== trade) Object.assign(inSym, detailed);
        }
      } catch (_) {}
    }

    panels.renderTradeInspector(fullTrade, idx, list.length);

    if (switchToChart && state.view !== 'chart') {
      setActiveView('chart');
    }

    const tradeStartT = Number.isFinite(fullTrade.entry_t) ? fullTrade.entry_t : fullTrade.open_t;
    const needReload = fullTrade.symbol !== state.symbol ||
      (chartCtrl.timeIndex.length && (tradeStartT < chartCtrl.timeIndex[0] || tradeStartT > chartCtrl.timeIndex[chartCtrl.timeIndex.length - 1] + chartCtrl.avgStepSec * 5));

    if (needReload) {
      await loadSymbol(fullTrade.symbol, state.tf, fullTrade);
    } else {
      syncSymbolOverlays();
      if (focusChart) chartCtrl.focusTrade(fullTrade);
    }
    if (openPopover) showTradePopover(fullTrade, clickPos);
  }

  function stepTrade(delta) {
    const symList = state.symbolTrades.length > 1 && state.popoverTradeId
      ? state.symbolTrades.slice().sort((a, b) => (a.open_t || 0) - (b.open_t || 0))
      : null;
    const list = symList || (panels.filteredTrades.length ? panels.filteredTrades : state.trades);
    if (!list.length) return;
    let idx = list.findIndex((t) => t.id === state.selectedTradeId);
    if (idx < 0) idx = delta > 0 ? 0 : list.length - 1;
    else idx = Math.max(0, Math.min(list.length - 1, idx + delta));
    selectTrade(list[idx], false, { focusChart: true, openPopover: true });
  }

  async function loadAccount(acctId, keepSymbol = false) {
    state.acct = acctId;
    if (!isBacktestAcct(acctId)) state.lastPaperAcct = acctId;
    state.selectedTradeId = null;
    state.symbolTrades = [];
    hideTradePopover();

    const sel = document.getElementById('account-select');
    if (sel) sel.value = acctId;
    updateAccountBadge();

    try {
      const [summary, trades, positions, orders, rebalances, symbols, equity, cal] = await Promise.all([
        Api.getSummary(acctId),
        Api.getTrades(acctId, { limit: 1500 }),
        Api.getPositions(acctId),
        Api.getOrders(acctId, '', 400).catch(() => []),
        Api.getRebalances(acctId).catch(() => []),
        Api.getSymbols(acctId),
        Api.getEquity(acctId),
        Api.getCalendar(acctId, '').catch(() => null),
      ]);

      state.summary = summary;
      state.trades = Array.isArray(trades) ? trades : [];
      state.positions = Array.isArray(positions) ? positions : [];
      state.orders = Array.isArray(orders) ? orders : [];
      state.rebalances = Array.isArray(rebalances) ? rebalances : [];
      state.symbols = Array.isArray(symbols) ? symbols : [];
      state.equity = Array.isArray(equity) ? equity : [];

      updateTopbarKpis(summary);
      updateAccountBadge();
      panels.setData({
        symbols: state.symbols,
        trades: state.trades,
        positions: state.positions,
        orders: state.orders,
        rebalances: state.rebalances,
        summary: state.summary,
      });

      if (cal) {
        journal.setCalendarData(cal);
      }
      journal.setAnalyticsData({
        summary: state.summary,
        equity: state.equity,
        symbols: state.symbols,
      });

      // Default symbol: keep current if present, otherwise first top-PnL traded symbol or BTCUSDT
      let nextSym = state.symbol;
      if (!keepSymbol || !state.symbols.some((s) => s.symbol === nextSym)) {
        nextSym = state.symbols.length ? state.symbols[0].symbol : 'BTCUSDT';
      }

      await loadSymbol(nextSym, state.tf);

      // Show inspector info for latest trade on symbol without isolating away all trades until user clicks one
      const symList = state.symbolTrades.length ? state.symbolTrades : state.trades.filter((t) => t.symbol === nextSym);
      const latestForSym = symList.length ? symList[0] : (state.trades[0] || null);
      if (latestForSym) {
        const idx = panels.filteredTrades.findIndex((t) => t.id === latestForSym.id);
        panels.renderTradeInspector(latestForSym, idx, panels.filteredTrades.length);
      } else {
        panels.renderTradeInspector(null, -1, 0);
      }
      syncSymbolOverlays();

      // Never persist backtest as startup account so terminal always opens on Live Paper
      if (!isBacktestAcct(acctId) && (!summary || summary.kind !== 'backtest')) {
        Api.savePrefs({ acct: acctId });
      }
    } catch (err) {
      if (isBacktestAcct(acctId) && /503|loading/i.test(String(err.message))) {
        setChartStatus('Načítám historii backtestu 2020–2026… zkusím znovu za 5 s.');
        setTimeout(() => {
          if (state.acct === acctId) loadAccount(acctId, true);
        }, 5000);
      } else {
        setChartStatus(`Chyba načítání účtu ${acctId}: ${err.message}`);
      }
    }
  }

  function reconnectStream() {
    if (state.sse) {
      state.sse.close();
      state.sse = null;
    }
    const ind = document.getElementById('sse-indicator');
    const lbl = document.getElementById('sse-label');

    state.sse = Api.connectStream({
      acct: state.acct,
      symbol: state.symbol,
      tf: state.tf,
      onStatus(st) {
        if (ind) {
          ind.classList.toggle('live', st === 'live');
          ind.classList.toggle('offline', st !== 'live');
        }
        if (lbl) lbl.textContent = st === 'live' ? 'Live' : 'Offline';
      },
      onTick(prices) {
        panels.applyLiveTicks(prices);
        const cur = prices && prices[state.symbol];
        if (cur && Number.isFinite(cur.p)) {
          chartCtrl.updateLiveTickPrice(cur.p);
        }
      },
      onKline(msg) {
        if (msg && msg.symbol === state.symbol && msg.tf === state.tf && msg.bar) {
          chartCtrl.updateLiveBar(msg.bar);
        }
      },
      onAccount(msg) {
        if (msg && msg.acct === state.acct && state.summary) {
          state.summary.equity_live = msg.equity_live;
          state.summary.ret_pct = msg.ret_pct;
          if (msg.pos_summary) {
            state.summary.pos_summary = msg.pos_summary;
            state.summary.open_summary = msg.pos_summary;
          }
          state.summary.live_prices_t = Math.floor(Date.now() / 1000);
          updateTopbarKpis(state.summary);
        }
      },
      onPaperUpdate(msg) {
        if (!msg || !msg.acct || msg.acct === state.acct) {
          loadAccount(state.acct, true);
        }
      },
    });
  }

  // ---- Modals ----

  function openSymbolModal() {
    const modal = document.getElementById('symbol-modal');
    const inp = document.getElementById('modal-symbol-input');
    if (!modal || !inp) return;
    modal.classList.remove('hidden');
    inp.value = '';
    renderSymbolModalList('');
    setTimeout(() => inp.focus(), 10);
  }

  function closeSymbolModal() {
    document.getElementById('symbol-modal')?.classList.add('hidden');
  }

  function renderSymbolModalList(query) {
    const listEl = document.getElementById('modal-symbol-list');
    if (!listEl) return;
    const q = (query || '').trim().toUpperCase();
    const matches = state.symbols
      .filter((s) => !q || s.symbol.toUpperCase().includes(q))
      .slice(0, 60);

    let html = matches.map((s) => `
      <div class="modal-sym-row${s.symbol === state.symbol ? ' active' : ''}" data-sym="${esc(s.symbol)}">
        <strong>${esc(s.symbol)}</strong>
        <span class="neu">${s.open_side ? `Otevřeno ${s.open_side}` : `${s.n_trades || 0} obchodů`}</span>
        <span class="num" style="text-align:right">${fmtPrice(s.last)}</span>
        <span class="num ${clsSign(s.pnl_usd)}" style="text-align:right">${fmtUsd(s.pnl_usd)}</span>
      </div>
    `).join('');

    if (q && !matches.some((m) => m.symbol === q)) {
      const candidate = q.endsWith('USDT') ? q : q + 'USDT';
      html += `
        <div class="modal-sym-row" data-sym="${esc(candidate)}">
          <strong>${esc(candidate)}</strong>
          <span class="neu">Načíst přímo z Binance FAPI / parquetu</span>
          <span></span><span></span>
        </div>
      `;
    }

    listEl.innerHTML = html || '<div class="ti-empty">Nenalezeno.</div>';
    listEl.querySelectorAll('.modal-sym-row').forEach((row) => {
      row.addEventListener('click', () => {
        closeSymbolModal();
        loadSymbol(row.dataset.sym, state.tf);
      });
    });
  }

  function openTextModal(cb) {
    const modal = document.getElementById('text-modal');
    const inp = document.getElementById('modal-text-input');
    if (!modal || !inp) return cb(null);
    state.textCallback = cb;
    inp.value = '';
    modal.classList.remove('hidden');
    setTimeout(() => inp.focus(), 10);
  }

  function closeTextModal(value) {
    document.getElementById('text-modal')?.classList.add('hidden');
    const cb = state.textCallback;
    state.textCallback = null;
    if (cb) cb(value);
  }

  // ---- Splitters ----

  function initSplitters() {
    const hSplit = document.getElementById('splitter-bottom');
    const bottomPanel = document.getElementById('bottom-panel');
    if (hSplit && bottomPanel) {
      hSplit.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        hSplit.classList.add('dragging');
        const startY = ev.clientY;
        const startH = bottomPanel.getBoundingClientRect().height;
        const onMove = (e) => {
          const nh = Math.max(96, Math.min(window.innerHeight - 240, startH - (e.clientY - startY)));
          bottomPanel.classList.remove('collapsed');
          bottomPanel.style.height = nh + 'px';
          chartCtrl.resize();
          drawMgr.resize();
        };
        const onUp = () => {
          hSplit.classList.remove('dragging');
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          Api.savePrefs({ bottomH: Math.round(bottomPanel.getBoundingClientRect().height) });
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    }

    const vSplit = document.getElementById('splitter-right');
    const rightBar = document.getElementById('right-sidebar');
    if (vSplit && rightBar) {
      vSplit.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        vSplit.classList.add('dragging');
        const startX = ev.clientX;
        const startW = rightBar.getBoundingClientRect().width;
        const onMove = (e) => {
          const nw = Math.max(240, Math.min(480, startW - (e.clientX - startX)));
          rightBar.style.width = nw + 'px';
          chartCtrl.resize();
          drawMgr.resize();
        };
        const onUp = () => {
          vSplit.classList.remove('dragging');
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          Api.savePrefs({ rightW: Math.round(rightBar.getBoundingClientRect().width) });
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    }
  }

  // ---- Global UI bindings & Keyboard shortcuts ----

  function bindGlobalUI() {
    // View switcher
    document.querySelectorAll('#view-switcher .tb-view-btn').forEach((btn) => {
      btn.addEventListener('click', () => setActiveView(btn.dataset.view));
    });
    document.getElementById('btn-live-open-chart')?.addEventListener('click', () => setActiveView('chart'));
    document.getElementById('kpi-upnl-box')?.addEventListener('click', () => setActiveView('live'));
    const upnlBoxEl = document.getElementById('kpi-upnl-box');
    if (upnlBoxEl) upnlBoxEl.style.cursor = 'pointer';

    // Timeframe switcher — preserve focus on selected trade when changing TF
    document.querySelectorAll('#tf-switcher .tb-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.tf !== state.tf) {
          const sel = state.selectedTradeId ? findTradeById(state.selectedTradeId) : null;
          loadSymbol(state.symbol, btn.dataset.tf, sel || null);
        }
      });
    });

    // Chart type
    const btnCandles = document.getElementById('btn-chart-candles');
    const btnLine = document.getElementById('btn-chart-line');
    btnCandles?.addEventListener('click', () => {
      btnCandles.classList.add('active');
      btnLine?.classList.remove('active');
      chartCtrl.setChartType('candles');
    });
    btnLine?.addEventListener('click', () => {
      btnLine.classList.add('active');
      btnCandles?.classList.remove('active');
      chartCtrl.setChartType('line');
    });

    // Indicators
    document.querySelectorAll('[data-ind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const active = btn.classList.toggle('active');
        const ind = btn.dataset.ind;
        chartCtrl.setIndicators({ [ind]: active });
        if (ind === 'trades') {
          drawMgr.setTradeZones(
            state.symbolTrades.length ? state.symbolTrades : state.trades.filter((t) => t.symbol === state.symbol),
            state.selectedTradeId,
            active,
            state.tradeDisplayMode
          );
          if (!active) hideTradePopover();
        }
      });
    });

    // Trade display mode: Všechny / Jen vybraný / Skrýt + Odznačit
    document.getElementById('btn-trades-all')?.addEventListener('click', () => setTradeDisplayMode('all'));
    document.getElementById('btn-trades-single')?.addEventListener('click', () => setTradeDisplayMode('single'));
    document.getElementById('btn-trades-off')?.addEventListener('click', () => setTradeDisplayMode('off'));
    document.getElementById('btn-clear-trade-sel')?.addEventListener('click', () => clearTradeSelection());

    // Quick switch back to Live Paper when viewing historical backtest
    document.getElementById('btn-switch-live')?.addEventListener('click', () => switchToLivePaper());

    // Chart trade popover controls
    document.getElementById('tp-close')?.addEventListener('click', () => {
      clearTradeSelection();
    });
    document.getElementById('tp-toggle-mode')?.addEventListener('click', () => {
      setTradeDisplayMode(state.tradeDisplayMode === 'single' ? 'all' : 'single');
    });
    document.getElementById('tp-prev')?.addEventListener('click', () => stepTrade(-1));
    document.getElementById('tp-next')?.addEventListener('click', () => stepTrade(1));
    document.getElementById('tp-open-inspector')?.addEventListener('click', () => {
      const sb = document.getElementById('right-sidebar');
      const sp = document.getElementById('splitter-right');
      if (sb && sb.classList.contains('hidden-panel')) {
        sb.classList.remove('hidden-panel');
        sp?.classList.remove('hidden');
        document.getElementById('btn-toggle-right')?.classList.add('active');
        setTimeout(() => { chartCtrl.resize(); drawMgr.resize(); }, 20);
      }
      document.getElementById('trade-inspector')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });

    // Scale mode buttons
    const scaleBtns = {
      pct: document.getElementById('btn-scale-pct'),
      log: document.getElementById('btn-scale-log'),
      auto: document.getElementById('btn-scale-auto'),
    };
    const setScaleUI = (mode) => {
      Object.entries(scaleBtns).forEach(([k, b]) => b?.classList.toggle('active', k === mode));
      chartCtrl.setScaleMode(mode);
    };
    scaleBtns.pct?.addEventListener('click', () => setScaleUI(chartCtrl.scaleMode === 'pct' ? 'auto' : 'pct'));
    scaleBtns.log?.addEventListener('click', () => setScaleUI(chartCtrl.scaleMode === 'log' ? 'auto' : 'log'));
    scaleBtns.auto?.addEventListener('click', () => setScaleUI('auto'));
    document.getElementById('btn-chart-fit')?.addEventListener('click', () => chartCtrl.fitContent());

    // Account selector
    document.getElementById('account-select')?.addEventListener('change', (ev) => {
      loadAccount(ev.target.value, true);
    });

    // Right sidebar toggle
    const btnToggleRight = document.getElementById('btn-toggle-right');
    btnToggleRight?.addEventListener('click', () => {
      const sb = document.getElementById('right-sidebar');
      const sp = document.getElementById('splitter-right');
      const hidden = sb.classList.toggle('hidden-panel');
      sp?.classList.toggle('hidden', hidden);
      btnToggleRight.classList.toggle('active', !hidden);
      setTimeout(() => {
        chartCtrl.resize();
        drawMgr.resize();
      }, 20);
    });

    // Bottom tabs
    document.querySelectorAll('#bp-tabs .bp-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        document.querySelectorAll('#bp-tabs .bp-tab').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.bp-body > .bp-pane').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
        document.getElementById('trades-toolbar')?.classList.toggle('hidden', tab !== 'trades');
        document.getElementById('bottom-panel')?.classList.remove('collapsed');
        setTimeout(() => {
          chartCtrl.resize();
          drawMgr.resize();
        }, 20);
      });
    });

    // Bottom panel collapse
    document.getElementById('btn-bp-collapse')?.addEventListener('click', () => {
      document.getElementById('bottom-panel')?.classList.toggle('collapsed');
      setTimeout(() => {
        chartCtrl.resize();
        drawMgr.resize();
      }, 20);
    });

    // Left drawing toolbar
    document.querySelectorAll('#left-toolbar .draw-btn[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => drawMgr.setTool(btn.dataset.tool));
    });

    document.getElementById('btn-magnet')?.addEventListener('click', (ev) => {
      const act = ev.currentTarget.classList.toggle('active');
      drawMgr.setMagnet(act);
    });
    document.getElementById('btn-stay-draw')?.addEventListener('click', (ev) => {
      const act = ev.currentTarget.classList.toggle('active');
      drawMgr.setStayInDraw(act);
    });
    document.getElementById('btn-lock-drawings')?.addEventListener('click', (ev) => {
      const act = ev.currentTarget.classList.toggle('active');
      drawMgr.setAllLocked(act);
    });
    document.getElementById('btn-hide-drawings')?.addEventListener('click', (ev) => {
      const act = ev.currentTarget.classList.toggle('active');
      drawMgr.setHidden(act);
    });
    document.getElementById('btn-clear-drawings')?.addEventListener('click', () => {
      drawMgr.clearAll();
    });

    // Symbol modal
    document.getElementById('btn-symbol-search')?.addEventListener('click', openSymbolModal);
    document.getElementById('modal-symbol-close')?.addEventListener('click', closeSymbolModal);
    document.getElementById('symbol-modal')?.addEventListener('click', (ev) => {
      if (ev.target.id === 'symbol-modal') closeSymbolModal();
    });
    const symInp = document.getElementById('modal-symbol-input');
    symInp?.addEventListener('input', () => renderSymbolModalList(symInp.value));
    symInp?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        const first = document.querySelector('#modal-symbol-list .modal-sym-row');
        if (first) first.click();
      } else if (ev.key === 'Escape') {
        closeSymbolModal();
      }
    });

    // Text modal
    document.getElementById('modal-text-close')?.addEventListener('click', () => closeTextModal(null));
    document.getElementById('modal-text-cancel')?.addEventListener('click', () => closeTextModal(null));
    document.getElementById('modal-text-ok')?.addEventListener('click', () => {
      closeTextModal(document.getElementById('modal-text-input')?.value || '');
    });
    document.getElementById('modal-text-input')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') closeTextModal(ev.target.value);
      else if (ev.key === 'Escape') closeTextModal(null);
    });

    // Keyboard shortcuts (TradingView style)
    window.addEventListener('keydown', (ev) => {
      const tag = (ev.target && ev.target.tagName) || '';
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        openSymbolModal();
        return;
      }

      if (ev.key === 'Escape') {
        if (!document.getElementById('symbol-modal')?.classList.contains('hidden')) {
          closeSymbolModal();
          return;
        }
        if (!document.getElementById('text-modal')?.classList.contains('hidden')) {
          closeTextModal(null);
          return;
        }
        if (state.popoverTradeId || state.selectedTradeId) {
          clearTradeSelection();
          return;
        }
        drawMgr.setTool('cursor');
        drawMgr.selectedId = null;
        drawMgr.measureBox = null;
        updateFloatingBar(null);
        drawMgr.requestRender();
        return;
      }

      if (inInput) return;

      if (ev.altKey) {
        const k = ev.key.toLowerCase();
        const toolMap = {
          t: 'trendline',
          j: 'ray',
          h: 'hline',
          v: 'vline',
          p: 'channel',
          f: 'fib',
          r: 'rect',
          b: 'brush',
          x: 'text',
        };
        if (toolMap[k]) {
          ev.preventDefault();
          drawMgr.setTool(toolMap[k]);
          return;
        }
      }

      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') {
        ev.preventDefault();
        drawMgr.undo();
        return;
      }

      if (ev.key === 'Delete' || ev.key === 'Backspace') {
        if (drawMgr.selectedId) {
          ev.preventDefault();
          drawMgr.deleteSelected();
        }
        return;
      }

      if (ev.key.toLowerCase() === 'm' && !ev.ctrlKey && !ev.altKey) {
        const btn = document.getElementById('btn-magnet');
        if (btn) {
          const act = btn.classList.toggle('active');
          drawMgr.setMagnet(act);
        }
        return;
      }

      if (ev.key === '/' && !ev.ctrlKey && !ev.altKey) {
        ev.preventDefault();
        openSymbolModal();
        return;
      }

      if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        stepTrade(-1);
        return;
      }
      if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        stepTrade(1);
      }
    });
  }

  async function bootstrap() {
    chartCtrl = new ChartController(document.getElementById('chart-container'), {
      onRangeChange() {
        drawMgr?.requestRender();
        maybeLazyLoadHistory();
      },
      onLegendUpdate(info) {
        updateLegend(info);
      },
    });

    drawMgr = new DrawingManager(document.getElementById('drawing-canvas'), chartCtrl, {
      onSave(sym, list) {
        Api.saveDrawings(sym, list);
      },
      onSelect(drawing) {
        updateFloatingBar(drawing);
      },
      onToolChange(tool) {
        document.querySelectorAll('#left-toolbar .draw-btn[data-tool]').forEach((b) => {
          b.classList.toggle('active', b.dataset.tool === tool);
        });
      },
      onRequestText(cb) {
        openTextModal(cb);
      },
      onTradeZoneClick(tr, pos) {
        selectTrade(tr, false, { clickPos: pos, focusChart: false, openPopover: true });
      },
      onBlankChartClick() {
        if (state.popoverTradeId || state.selectedTradeId) clearTradeSelection();
      },
    });

    panels = new PanelsController({
      onSelectSymbol(sym) {
        if (state.view !== 'chart') setActiveView('chart');
        loadSymbol(sym, state.tf);
      },
      onSelectTrade(trade) {
        selectTrade(trade, true, { focusChart: true, openPopover: true });
      },
      onStepTrade(delta) {
        stepTrade(delta);
      },
      onSwitchToLive() {
        switchToLivePaper();
      },
      onLiveSummaryChange(ps) {
        updateLiveUpnlKpi(ps);
      },
    });

    journal = new JournalController({
      async onLoadMonth(ym) {
        try {
          const data = await Api.getCalendar(state.acct, ym);
          journal.setCalendarData(data);
        } catch (_) {}
      },
      async onLoadYear(year) {
        try {
          const data = await Api.getCalendarYear(state.acct, year);
          journal.setYearData(data);
        } catch (_) {}
      },
      async onLoadDay(dateStr) {
        try {
          const detail = await Api.getDayDetail(state.acct, dateStr);
          journal.renderDayDetail(detail);
        } catch (_) {
          journal.renderDayDetail(null);
        }
      },
      async onJumpToTrade(tradeId, sym) {
        let found = findTradeById(tradeId);
        if (!found) {
          try {
            found = await Api.getTradeDetail(state.acct, tradeId);
          } catch (_) {}
        }
        if (found) {
          selectTrade(found, true, { focusChart: true, openPopover: true });
        } else if (sym) {
          setActiveView('chart');
          await loadSymbol(sym, state.tf);
        }
      },
      async onJumpToSymbol(sym) {
        setActiveView('chart');
        await loadSymbol(sym, state.tf);
      },
      onOpenFullCalendar(dateStr) {
        setActiveView('calendar');
        if (dateStr) journal.selectDate(dateStr);
      },
      onSwitchToLive() {
        switchToLivePaper();
      },
      onSwitchToBacktest() {
        switchToBacktest();
      },
    });

    initFloatingBar();
    initSplitters();
    bindGlobalUI();

    // Wire lock button
    const lockBtn = document.getElementById('btn-lock-terminal');
    if (lockBtn && typeof Api.lockNow === 'function') {
      lockBtn.addEventListener('click', () => Api.lockNow());
    }

    // Unlock encrypted vault before reading accounts
    if (typeof Api.ensureUnlocked === 'function') {
      await Api.ensureUnlocked();
    }

    // Load saved layout prefs & accounts
    const [prefs, accounts] = await Promise.all([
      Api.getPrefs().catch(() => ({})),
      Api.getAccounts().catch(() => []),
    ]);

    if (prefs.bottomH && prefs.bottomH >= 96) {
      const bp = document.getElementById('bottom-panel');
      if (bp) bp.style.height = prefs.bottomH + 'px';
    }
    if (prefs.rightW && prefs.rightW >= 240) {
      const rs = document.getElementById('right-sidebar');
      if (rs) rs.style.width = prefs.rightW + 'px';
    }
    if (prefs.tf) state.tf = prefs.tf;
    if (prefs.symbol) state.symbol = prefs.symbol;
    if (prefs.tradeMode === 'all' || prefs.tradeMode === 'single' || prefs.tradeMode === 'off') {
      state.tradeDisplayMode = prefs.tradeMode;
    }
    chartCtrl.setIndicators({ trades: state.tradeDisplayMode !== 'off' });
    chartCtrl.setTradeDisplayMode(state.tradeDisplayMode);
    drawMgr.setTradeDisplayMode(state.tradeDisplayMode);
    syncTradeControlUI();

    state.accounts = Array.isArray(accounts) ? accounts : [];
    const sel = document.getElementById('account-select');
    if (sel && state.accounts.length) {
      const optHtml = (a) => {
        if (a.status === 'LOADING') {
          return `<option value="${esc(a.id)}">${esc(a.label || a.id)} (načítá se…)</option>`;
        }
        const ret = Number.isFinite(a.ret_pct) ? ` (${a.ret_pct >= 0 ? '+' : ''}${a.ret_pct.toFixed(2)}%)` : '';
        return `<option value="${esc(a.id)}">${esc(a.label || a.id)}${ret}</option>`;
      };
      // Keep clean flat 2-option selector: 1. Backtest (2020–2026) and 2. Live účet
      const ordered = [
        ...state.accounts.filter((a) => a.kind === 'backtest'),
        ...state.accounts.filter((a) => a.kind !== 'backtest'),
      ];
      sel.innerHTML = ordered.map(optHtml).join('');
    }

    // Always start on Live Paper (last saved paper account or default account); never boot stuck on backtest
    const savedPaper = prefs.acct
      && state.accounts.some((a) => a.id === prefs.acct && a.kind !== 'backtest');
    const defPaper = state.accounts.find((a) => a.is_default && a.kind !== 'backtest')
      || state.accounts.find((a) => a.kind !== 'backtest')
      || state.accounts[0];
    const wantedAcct = savedPaper ? prefs.acct : (defPaper ? defPaper.id : '');
    state.lastPaperAcct = wantedAcct;

    chartCtrl.resize();
    drawMgr.resize();
    await loadAccount(wantedAcct, true);
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
})();
