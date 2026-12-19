/* panels.js — Watchlist, Trade Inspector, Bottom Dock tables (Trades, Positions, Fills, Rebalances, Summary) */
(function () {
  'use strict';

  const fmtPrice = (v) => window.ApexChart.fmtPrice(v);
  const fmtTime = (s) => window.ApexChart.fmtTimePrague(s);
  const fmtShort = (s) => window.ApexChart.fmtShortTimePrague(s);

  function fmtUsd(v, signed = true) {
    if (v == null || !Number.isFinite(v)) return '—';
    const sign = signed ? (v > 0 ? '+' : v < 0 ? '-' : '') : (v < 0 ? '-' : '');
    return `${sign}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function fmtPct(v, signed = true) {
    if (v == null || !Number.isFinite(v)) return '—';
    const sign = signed ? (v > 0 ? '+' : '') : '';
    return `${sign}${v.toFixed(2)}%`;
  }

  function fmtQty(v) {
    if (v == null || !Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a >= 1000) return v.toLocaleString('en-US', { maximumFractionDigits: 1 });
    if (a >= 1) return v.toFixed(3);
    return v.toFixed(5);
  }

  function fmtHold(h) {
    if (h == null || !Number.isFinite(h)) return '—';
    if (h >= 24) {
      const d = Math.floor(h / 24);
      const rem = Math.round(h % 24);
      return `${d}d ${rem}h`;
    }
    return `${h.toFixed(1)}h`;
  }

  function clsSign(v) {
    if (v == null || !Number.isFinite(v) || Math.abs(v) < 1e-9) return 'neu';
    return v > 0 ? 'pos' : 'neg';
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function actionLabel(act) {
    const map = {
      OPEN: 'Otevření',
      ADD: 'Navýšení',
      REDUCE: 'Redukce',
      CLOSE: 'Uzavření',
      FLIP_CLOSE: 'Otočení (zavř.)',
      FLIP_OPEN: 'Otočení (otevř.)',
    };
    return map[act] || act || 'Rebalance';
  }

  class PanelsController {
    constructor(opts = {}) {
      this.onSelectSymbol = opts.onSelectSymbol || (() => {});
      this.onSelectTrade = opts.onSelectTrade || (() => {});
      this.onStepTrade = opts.onStepTrade || (() => {});
      this.onSwitchToLive = opts.onSwitchToLive || (() => {});
      this.onLiveSummaryChange = opts.onLiveSummaryChange || (() => {});

      this.symbols = [];
      this.trades = [];
      this.filteredTrades = [];
      this.positions = [];
      this.orders = [];
      this.rebalances = [];
      this.summary = null;

      this.activeSymbol = 'BTCUSDT';
      this.selectedTradeId = null;

      this.wlFilter = 'ALL';
      this.wlQuery = '';
      this.wlSort = 'pnl_desc';

      this.tradeFilter = 'ALL';
      this.tradeQuery = '';
      this.tradeSortKey = 'open_t';
      this.tradeSortDir = -1;

      this.livePosFilter = 'ALL';
      this.livePosQuery = '';
      this.livePosSort = 'upnl_desc';

      this.livePrices = {}; // symbol -> {p, chg24_pct}
      this._bindUI();
    }

    _bindUI() {
      // Watchlist filters
      document.querySelectorAll('.wl-flt').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.querySelectorAll('.wl-flt').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          this.wlFilter = btn.dataset.wl;
          this.renderWatchlist();
        });
      });

      const wlSearch = document.getElementById('wl-search');
      if (wlSearch) {
        wlSearch.addEventListener('input', () => {
          this.wlQuery = wlSearch.value.trim().toUpperCase();
          this.renderWatchlist();
        });
      }

      const wlSort = document.getElementById('wl-sort');
      if (wlSort) {
        wlSort.addEventListener('change', () => {
          this.wlSort = wlSort.value;
          this.renderWatchlist();
        });
      }

      // Trade filters
      document.querySelectorAll('.flt-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.querySelectorAll('.flt-btn').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          this.tradeFilter = btn.dataset.flt;
          this.renderTradesTable();
        });
      });

      const trSearch = document.getElementById('trades-search');
      if (trSearch) {
        trSearch.addEventListener('input', () => {
          this.tradeQuery = trSearch.value.trim().toUpperCase();
          this.renderTradesTable();
        });
      }

      // Trade table sorting
      document.querySelectorAll('#tbl-trades thead th[data-sort]').forEach((th) => {
        th.addEventListener('click', () => {
          const key = th.dataset.sort;
          if (this.tradeSortKey === key) this.tradeSortDir *= -1;
          else {
            this.tradeSortKey = key;
            this.tradeSortDir = key === 'symbol' || key === 'side' || key === 'status' ? 1 : -1;
          }
          this.renderTradesTable();
        });
      });

      // Trade inspector prev/next
      const btnPrev = document.getElementById('btn-prev-trade');
      const btnNext = document.getElementById('btn-next-trade');
      if (btnPrev) btnPrev.addEventListener('click', () => this.onStepTrade(-1));
      if (btnNext) btnNext.addEventListener('click', () => this.onStepTrade(1));

      // Live positions view controls
      document.querySelectorAll('.live-flt-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.querySelectorAll('.live-flt-btn').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          this.livePosFilter = btn.dataset.lflt || 'ALL';
          this.renderLivePositionsView();
        });
      });

      const liveSearch = document.getElementById('live-pos-search');
      if (liveSearch) {
        liveSearch.addEventListener('input', () => {
          this.livePosQuery = liveSearch.value.trim().toUpperCase();
          this.renderLivePositionsView();
        });
      }

      const liveSort = document.getElementById('live-pos-sort');
      if (liveSort) {
        liveSort.addEventListener('change', () => {
          this.livePosSort = liveSort.value;
          this.renderLivePositionsView();
        });
      }

      document.getElementById('btn-live-view-switch')?.addEventListener('click', () => {
        this.onSwitchToLive();
      });
    }

    setData({ symbols, trades, positions, orders, rebalances, summary }) {
      if (symbols !== undefined) this.symbols = symbols || [];
      if (trades !== undefined) this.trades = trades || [];
      if (positions !== undefined) this.positions = positions || [];
      if (orders !== undefined) this.orders = orders || [];
      if (rebalances !== undefined) this.rebalances = rebalances || [];
      if (summary !== undefined) this.summary = summary || null;

      this.renderCounts();
      this.renderWatchlist();
      this.renderTradesTable();
      this.renderPositionsTable();
      this.renderLivePositionsView();
      this.renderOrdersTable();
      this.renderRebalancesTable();
      this.renderSummaryMini();
      this.onLiveSummaryChange(this.computePositionsSummary());
    }

    setActiveSymbol(sym) {
      this.activeSymbol = sym;
      document.querySelectorAll('#wl-list .wl-row').forEach((row) => {
        row.classList.toggle('active', row.dataset.symbol === sym);
      });
    }

    setSelectedTradeId(id) {
      this.selectedTradeId = id;
      document.querySelectorAll('#tbody-trades tr').forEach((row) => {
        row.classList.toggle('selected', row.dataset.tradeId === id);
      });
    }

    applyLiveTicks(pricesMap) {
      if (!pricesMap || typeof pricesMap !== 'object') return;
      for (const [sym, info] of Object.entries(pricesMap)) {
        if (info && Number.isFinite(info.p)) {
          this.livePrices[sym] = info;
        }
      }
      // Update DOM prices in watchlist without full re-render
      document.querySelectorAll('#wl-list .wl-row').forEach((row) => {
        const sym = row.dataset.symbol;
        const lp = this.livePrices[sym];
        if (!lp) return;
        const pEl = row.querySelector('.wl-live-px');
        const cEl = row.querySelector('.wl-live-chg');
        if (pEl) pEl.textContent = fmtPrice(lp.p);
        if (cEl && Number.isFinite(lp.chg24_pct)) {
          cEl.textContent = fmtPct(lp.chg24_pct);
          cEl.className = `wl-sub wl-live-chg num ${clsSign(lp.chg24_pct)}`;
        }
      });

      // Update open positions live mark + uPnL in table ONLY for live paper accounts (never overwrite historical backtest marks with today's SSE prices)
      if (this.summary && this.summary.kind === 'backtest') {
        return;
      }
      if (this.summary) {
        this.summary.live_prices_t = Math.floor(Date.now() / 1000);
      }
      const eqRef = this.summary && Number.isFinite(this.summary.equity_live)
        ? this.summary.equity_live
        : (this.summary && Number.isFinite(this.summary.equity) ? this.summary.equity : 0);
      let changedPos = false;
      for (const pos of this.positions) {
        const lp = this.livePrices[pos.symbol];
        if (!lp || !Number.isFinite(lp.p)) continue;
        pos.live = lp.p;
        pos.price = lp.p;
        const qSigned = Number.isFinite(pos.qty_signed)
          ? pos.qty_signed
          : (Number.isFinite(pos.qty) ? (pos.side === 'SHORT' ? -Math.abs(pos.qty) : Math.abs(pos.qty)) : NaN);
        if (Number.isFinite(qSigned) && Number.isFinite(pos.entry)) {
          pos.upnl = qSigned * (lp.p - pos.entry);
          const denom = Math.abs(qSigned * pos.entry);
          pos.upnl_pct = denom > 0 ? (pos.upnl / denom) * 100 : 0;
          pos.notional = qSigned * lp.p;
          if (eqRef > 0) pos.weight_pct = (pos.notional / eqRef) * 100;
          if (Number.isFinite(pos._net_offset)) {
            pos.pnl_usd = pos.upnl + pos._net_offset;
          }
          changedPos = true;
        }
      }
      let changedTrades = false;
      for (const tr of this.trades) {
        if (tr.status !== 'OPEN') continue;
        const lp = this.livePrices[tr.symbol];
        if (!lp || !Number.isFinite(lp.p)) continue;
        const qtyAbs = Math.abs(Number(tr.qty_open ?? tr.qty ?? 0));
        if (!Number.isFinite(qtyAbs) || qtyAbs <= 0 || !Number.isFinite(tr.avg_entry)) continue;
        const sideSign = tr.side === 'LONG' ? 1 : -1;
        const up = (lp.p - tr.avg_entry) * qtyAbs * sideSign;
        const realized = Number(tr.realized_pnl ?? tr.realized_usd ?? 0) || 0;
        const fees = Number(tr.fees ?? tr.fees_usd ?? 0) || 0;
        const funding = Number(tr.funding ?? tr.funding_usd ?? 0) || 0;
        const net = up + realized - fees + funding;
        const refNotl = Math.abs(Number(tr.max_notional ?? tr.entry_notional) || (qtyAbs * tr.avg_entry)) || 1;
        tr.last_price = lp.p;
        tr.upnl = up;
        tr.unrealized_usd = up;
        tr.pnl_usd = net;
        tr.pnl_pct = (net / refNotl) * 100;
        changedTrades = true;
      }
      if (changedTrades) {
        document.querySelectorAll('#tbody-trades tr[data-trade-id]').forEach((row) => {
          const tid = row.dataset.tradeId;
          const t = this.trades.find((x) => x.id === tid);
          if (!t || t.status !== 'OPEN') return;
          const tds = row.children;
          if (tds && tds.length >= 10) {
            tds[6].textContent = fmtPrice(t.last_price);
            tds[8].className = `num ${clsSign(t.pnl_usd)}`;
            tds[8].innerHTML = `<strong>${fmtUsd(t.pnl_usd)}</strong>`;
            tds[9].className = `num ${clsSign(t.pnl_pct)}`;
            tds[9].textContent = fmtPct(t.pnl_pct);
          }
        });
      }
      if (changedPos) {
        this.renderPositionsTable();
        this.renderLivePositionsView();
        this.onLiveSummaryChange(this.computePositionsSummary());
      }
    }

    computePositionsSummary() {
      const s = this.summary || {};
      const eq = Number.isFinite(s.equity_live) ? s.equity_live : (Number.isFinite(s.equity) ? s.equity : (s.initial || 10000));
      const posList = this.positions || [];

      if (!posList.length) {
        const srv = s.pos_summary || s.open_summary;
        if (srv && (srv.count || srv.n)) {
          return {
            count: srv.count ?? srv.n ?? 0,
            n_long: srv.n_long ?? 0,
            n_short: srv.n_short ?? 0,
            n_profit: srv.n_profit ?? srv.n_green ?? 0,
            n_loss: srv.n_loss ?? srv.n_red ?? 0,
            total_upnl_usd: srv.total_upnl_usd ?? srv.upnl_usd ?? 0,
            total_upnl_pct: srv.total_upnl_pct ?? srv.upnl_pct_equity ?? 0,
            total_net_pnl_usd: srv.total_net_pnl_usd ?? srv.net_pnl_usd ?? (srv.total_upnl_usd ?? srv.upnl_usd ?? 0),
            long_upnl_usd: srv.long_upnl_usd ?? 0,
            short_upnl_usd: srv.short_upnl_usd ?? 0,
            long_notional: srv.long_notional ?? 0,
            short_notional: srv.short_notional ?? 0,
            total_notional: srv.total_notional ?? ((srv.long_notional || 0) + (srv.short_notional || 0)),
            net_notional: (srv.long_notional || 0) - (srv.short_notional || 0),
            gross_lev: srv.gross_lev ?? (eq > 0 ? ((srv.long_notional || 0) + (srv.short_notional || 0)) / eq : 0),
            net_exp: srv.net_lev ?? (eq > 0 ? ((srv.long_notional || 0) - (srv.short_notional || 0)) / eq : 0),
            best: srv.best || null,
            worst: srv.worst || null,
          };
        }
        return {
          count: 0, n_long: 0, n_short: 0, n_profit: 0, n_loss: 0,
          total_upnl_usd: 0, total_upnl_pct: 0, total_net_pnl_usd: 0,
          long_upnl_usd: 0, short_upnl_usd: 0, long_notional: 0, short_notional: 0,
          total_notional: 0, net_notional: 0, gross_lev: 0, net_exp: 0, best: null, worst: null,
        };
      }

      let nLong = 0, nShort = 0, nProfit = 0, nLoss = 0;
      let totalUpnl = 0, totalNet = 0, longUpnl = 0, shortUpnl = 0;
      let longNotl = 0, shortNotl = 0;
      let best = null, worst = null;

      for (const p of posList) {
        const upnl = Number.isFinite(p.upnl) ? p.upnl : 0;
        const net = Number.isFinite(p.pnl_usd) ? p.pnl_usd : upnl;
        const absNotl = Math.abs(p.notional || 0);
        totalUpnl += upnl;
        totalNet += net;
        if (p.side === 'LONG') {
          nLong++;
          longNotl += absNotl;
          longUpnl += upnl;
        } else {
          nShort++;
          shortNotl += absNotl;
          shortUpnl += upnl;
        }
        if (upnl > 1e-6) nProfit++;
        else if (upnl < -1e-6) nLoss++;

        if (!best || upnl > best.upnl) {
          best = { symbol: p.symbol, side: p.side, upnl, upnl_pct: p.upnl_pct, trade_id: p.trade_id };
        }
        if (!worst || upnl < worst.upnl) {
          worst = { symbol: p.symbol, side: p.side, upnl, upnl_pct: p.upnl_pct, trade_id: p.trade_id };
        }
      }

      const totalNotl = longNotl + shortNotl;
      const netNotl = longNotl - shortNotl;
      return {
        count: posList.length,
        n_long: nLong,
        n_short: nShort,
        n_profit: nProfit,
        n_loss: nLoss,
        total_upnl_usd: totalUpnl,
        total_upnl_pct: eq > 0 ? (totalUpnl / eq) * 100 : 0,
        total_net_pnl_usd: totalNet,
        long_upnl_usd: longUpnl,
        short_upnl_usd: shortUpnl,
        long_notional: longNotl,
        short_notional: shortNotl,
        total_notional: totalNotl,
        net_notional: netNotl,
        gross_lev: eq > 0 ? totalNotl / eq : 0,
        net_exp: eq > 0 ? netNotl / eq : 0,
        best,
        worst,
      };
    }

    renderCounts() {
      const setTxt = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(v);
      };
      setTxt('cnt-trades', this.trades.length);
      setTxt('cnt-positions', this.positions.length);
      setTxt('cnt-orders', this.orders.length);
      setTxt('cnt-rebalances', this.rebalances.length);
      const isBt = this.summary && this.summary.kind === 'backtest';
      const navCnt = document.getElementById('nav-live-cnt');
      const navDot = document.getElementById('nav-live-dot');
      if (navCnt) {
        navCnt.textContent = String(this.positions.length);
        navCnt.classList.toggle('has-open', !isBt && this.positions.length > 0);
      }
      if (navDot) {
        navDot.classList.toggle('is-active', !isBt && this.positions.length > 0);
      }
    }

    renderWatchlist() {
      const el = document.getElementById('wl-list');
      if (!el) return;

      let list = this.symbols.slice();
      if (this.wlFilter === 'OPEN') list = list.filter((s) => !!s.open_side);
      else if (this.wlFilter === 'TRADED') list = list.filter((s) => (s.n_trades || 0) > 0);
      if (this.wlQuery) list = list.filter((s) => s.symbol.toUpperCase().includes(this.wlQuery));

      list.sort((a, b) => {
        if (this.wlSort === 'pnl_desc') return (b.pnl_usd || 0) - (a.pnl_usd || 0);
        if (this.wlSort === 'pnl_asc') return (a.pnl_usd || 0) - (b.pnl_usd || 0);
        if (this.wlSort === 'abs_pnl') return Math.abs(b.pnl_usd || 0) - Math.abs(a.pnl_usd || 0);
        return a.symbol.localeCompare(b.symbol);
      });

      if (!list.length) {
        el.innerHTML = '<div class="ti-empty">Žádné odpovídající symboly.</div>';
        return;
      }

      const frag = document.createDocumentFragment();
      for (const s of list) {
        const row = document.createElement('div');
        row.className = 'wl-row' + (s.symbol === this.activeSymbol ? ' active' : '');
        row.dataset.symbol = s.symbol;

        const live = this.livePrices[s.symbol];
        const px = live ? live.p : s.last;
        const chg = live ? live.chg24_pct : s.chg24_pct;
        const badge = s.open_side === 'LONG'
          ? '<span class="wl-pos-badge wl-pos-l">L</span>'
          : (s.open_side === 'SHORT' ? '<span class="wl-pos-badge wl-pos-s">S</span>' : '');

        row.innerHTML = `
          <div class="wl-sym-cell">
            <span class="wl-sym">${esc(s.symbol.replace('USDT', ''))}</span>
            ${badge}
          </div>
          <div class="wl-price-cell">
            <span class="wl-live-px num">${fmtPrice(px)}</span>
            <span class="wl-sub wl-live-chg num ${clsSign(chg)}">${Number.isFinite(chg) ? fmtPct(chg) : ''}</span>
          </div>
          <div class="wl-pnl-cell">
            <span class="num ${clsSign(s.pnl_usd)}">${fmtUsd(s.pnl_usd)}</span>
            <span class="wl-sub num">${s.n_trades || 0} ob.</span>
          </div>
        `;
        row.addEventListener('click', () => this.onSelectSymbol(s.symbol));
        frag.appendChild(row);
      }
      el.innerHTML = '';
      el.appendChild(frag);
    }

    getFilteredTrades() {
      let list = this.trades.slice();
      if (this.tradeFilter === 'LONG') list = list.filter((t) => t.side === 'LONG');
      else if (this.tradeFilter === 'SHORT') list = list.filter((t) => t.side === 'SHORT');
      else if (this.tradeFilter === 'OPEN') list = list.filter((t) => t.status === 'OPEN');
      else if (this.tradeFilter === 'CLOSED') list = list.filter((t) => t.status === 'CLOSED');
      else if (this.tradeFilter === 'WIN') list = list.filter((t) => (t.pnl_usd || 0) > 0);
      else if (this.tradeFilter === 'LOSS') list = list.filter((t) => (t.pnl_usd || 0) < 0);

      if (this.tradeQuery) {
        list = list.filter((t) => t.symbol.toUpperCase().includes(this.tradeQuery));
      }

      const k = this.tradeSortKey;
      const dir = this.tradeSortDir;
      list.sort((a, b) => {
        const va = a[k];
        const vb = b[k];
        if (typeof va === 'string' || typeof vb === 'string') {
          return String(va || '').localeCompare(String(vb || '')) * dir;
        }
        return ((va ?? -Infinity) - (vb ?? -Infinity)) * dir;
      });
      return list;
    }

    renderTradesTable() {
      const tbody = document.getElementById('tbody-trades');
      if (!tbody) return;
      this.filteredTrades = this.getFilteredTrades();

      if (!this.filteredTrades.length) {
        tbody.innerHTML = '<tr><td colspan="12" class="neu" style="text-align:center;padding:16px;">Žádné obchody pro zvolený filtr.</td></tr>';
        return;
      }

      const limit = Math.min(this.filteredTrades.length, 400);
      const rows = [];
      for (let i = 0; i < limit; i++) {
        const t = this.filteredTrades[i];
        const selCls = t.id === this.selectedTradeId ? ' class="selected"' : '';
        const sideCls = t.side === 'LONG' ? 'side-long' : 'side-short';
        const stCls = t.status === 'OPEN' ? 'status-tag status-open' : 'status-tag';
        const stTxt = t.status === 'OPEN' ? 'Otevřeno' : 'Uzavřeno';
        const entryPx = Number.isFinite(t.entry_px) ? t.entry_px : (Number.isFinite(t.entry_price) ? t.entry_price : t.avg_entry);
        const exitPx = t.status === 'CLOSED'
          ? (Number.isFinite(t.exit_px) ? t.exit_px : (Number.isFinite(t.exit_price) ? t.exit_price : t.avg_exit))
          : (t.last_price ?? t.mark_price);
        const mfeStr = Number.isFinite(t.mfe_pct) ? fmtPct(t.mfe_pct) : '—';
        const maeStr = Number.isFinite(t.mae_pct) ? fmtPct(t.mae_pct) : '—';

        rows.push(`
          <tr${selCls} data-trade-id="${esc(t.id)}">
            <td><strong>${esc(t.symbol)}</strong></td>
            <td><span class="side-tag ${sideCls}">${esc(t.side)}</span></td>
            <td><span class="${stCls}">${stTxt}</span></td>
            <td class="num">${fmtShort(t.open_t)}</td>
            <td class="num">${t.close_t ? fmtShort(t.close_t) : '—'}</td>
            <td class="num" title="Prům. vstup (VWAP): ${fmtPrice(t.avg_entry)}">${fmtPrice(entryPx)}</td>
            <td class="num" title="${t.status === 'CLOSED' ? 'Prům. výstup (VWAP): ' + fmtPrice(t.avg_exit) : 'Aktuální živá cena'}">${fmtPrice(exitPx)}</td>
            <td class="num">${fmtUsd(t.max_notional, false)}</td>
            <td class="num ${clsSign(t.pnl_usd)}"><strong>${fmtUsd(t.pnl_usd)}</strong></td>
            <td class="num ${clsSign(t.pnl_pct)}">${fmtPct(t.pnl_pct)}</td>
            <td class="num"><span class="pos">${mfeStr}</span> / <span class="neg">${maeStr}</span></td>
            <td class="num">${t.n_fills ?? (t.fills ? t.fills.length : 0)}</td>
          </tr>
        `);
      }
      tbody.innerHTML = rows.join('');

      tbody.querySelectorAll('tr[data-trade-id]').forEach((tr) => {
        tr.addEventListener('click', () => {
          const id = tr.dataset.tradeId;
          const found = this.filteredTrades.find((x) => x.id === id);
          if (found) this.onSelectTrade(found);
        });
      });
    }

    renderPositionsTable() {
      const tbody = document.getElementById('tbody-positions');
      const sumStrip = document.getElementById('bp-pos-summary');
      if (!tbody) return;

      const ps = this.computePositionsSummary();
      if (sumStrip) {
        if (ps.count > 0) {
          const stCls = ps.total_upnl_usd > 0 ? 'pos' : ps.total_upnl_usd < 0 ? 'neg' : 'neu';
          const stText = ps.total_upnl_usd > 0 ? 'CELKOVĚ V PLUSU' : ps.total_upnl_usd < 0 ? 'CELKOVĚ V MÍNUSU' : 'NA NULE';
          sumStrip.innerHTML = `
            <span class="bp-ps-pill ${stCls}">${stText}</span>
            <span class="bp-ps-item">Otevř. uPnL: <strong class="num ${clsSign(ps.total_upnl_usd)}">${fmtUsd(ps.total_upnl_usd)} (${fmtPct(ps.total_upnl_pct)})</strong></span>
            <span class="bp-ps-item">Pozic: <strong class="num">${ps.count}</strong> (<span class="pos">${ps.n_profit} v plusu</span> · <span class="neg">${ps.n_loss} v mínusu</span>)</span>
            <span class="bp-ps-item">Long: <strong class="num">${ps.n_long}</strong> (${fmtUsd(ps.long_notional, false)} · <span class="${clsSign(ps.long_upnl_usd)}">${fmtUsd(ps.long_upnl_usd)}</span>)</span>
            <span class="bp-ps-item">Short: <strong class="num">${ps.n_short}</strong> (${fmtUsd(ps.short_notional, false)} · <span class="${clsSign(ps.short_upnl_usd)}">${fmtUsd(ps.short_upnl_usd)}</span>)</span>
            <span class="bp-ps-item">Expozice: <strong class="num">${fmtUsd(ps.total_notional, false)} (${ps.gross_lev.toFixed(2)}×)</strong></span>
          `;
        } else {
          sumStrip.innerHTML = '';
        }
      }

      if (!this.positions.length) {
        const isBt = this.summary && this.summary.kind === 'backtest';
        if (isBt) {
          tbody.innerHTML = `<tr><td colspan="10" class="neu" style="text-align:center;padding:16px;">
            <div class="empty-bt-box">
              <span>Aktuálně máš vybraný <strong>1. Backtest (2020–2026)</strong>, který končí 30. 11. 2026. Živé otevřené pozice bota jsou na účtu <strong>2. Live účet</strong>.</span>
              <button type="button" class="empty-bt-btn" id="btn-pos-switch-live">Přepnout na Live účet</button>
            </div>
          </td></tr>`;
          document.getElementById('btn-pos-switch-live')?.addEventListener('click', () => this.onSwitchToLive());
        } else {
          tbody.innerHTML = '<tr><td colspan="10" class="neu" style="text-align:center;padding:16px;">Žádné otevřené pozice.</td></tr>';
        }
        return;
      }

      const sorted = this.positions.slice().sort((a, b) => (b.upnl || 0) - (a.upnl || 0));
      tbody.innerHTML = sorted.map((p) => {
        const sideCls = p.side === 'LONG' ? 'side-long' : 'side-short';
        const markPx = Number.isFinite(p.live) ? p.live : (Number.isFinite(p.price) ? p.price : p.mark);
        const firstEntry = Number.isFinite(p.entry_px) ? p.entry_px : (Number.isFinite(p.entry_price) ? p.entry_price : p.entry);
        return `
          <tr data-symbol="${esc(p.symbol)}" data-trade-id="${esc(p.trade_id || '')}">
            <td><strong>${esc(p.symbol)}</strong></td>
            <td><span class="side-tag ${sideCls}">${esc(p.side)}</span></td>
            <td class="num">${fmtQty(p.qty)}</td>
            <td class="num">${fmtPrice(firstEntry)}</td>
            <td class="num neu">${fmtPrice(p.entry)}</td>
            <td class="num">${fmtPrice(markPx)}</td>
            <td class="num">${fmtUsd(Math.abs(p.notional || 0), false)}</td>
            <td class="num">${fmtPct(p.weight_pct)}</td>
            <td class="num ${clsSign(p.upnl)}"><strong>${fmtUsd(p.upnl)}</strong></td>
            <td class="num ${clsSign(p.upnl_pct)}">${fmtPct(p.upnl_pct)}</td>
          </tr>
        `;
      }).join('');

      tbody.querySelectorAll('tr[data-symbol]').forEach((tr) => {
        tr.addEventListener('click', () => {
          const tid = tr.dataset.tradeId;
          const match = tid ? this.trades.find((t) => t.id === tid) : null;
          if (match) this.onSelectTrade(match);
          else this.onSelectSymbol(tr.dataset.symbol);
        });
      });
    }

    renderLivePositionsView() {
      const cardsEl = document.getElementById('live-summary-cards');
      const tbody = document.getElementById('tbody-live-positions');
      const tfoot = document.getElementById('tfoot-live-positions');
      const subEl = document.getElementById('live-acct-subtitle');
      const updEl = document.getElementById('live-updated-label');
      const btBanner = document.getElementById('live-bt-banner');
      if (!cardsEl || !tbody) return;

      const s = this.summary || {};
      const isBt = s.kind === 'backtest';
      if (btBanner) btBanner.classList.toggle('hidden', !isBt);

      if (subEl) {
        const periodPart = s.period_label ? ` · ${s.period_label}` : '';
        subEl.textContent = `${s.label || s.acct || '—'}${periodPart}`;
      }
      if (updEl) {
        const t = s.live_prices_t || s.updated_t;
        updEl.textContent = isBt
          ? 'Historický stav k 30. 11. 2026 (bez živých ticků)'
          : (t ? `Živá data · ${fmtTime(t)}` : 'Živá data');
      }

      const ps = this.computePositionsSummary();
      const heroCls = ps.count === 0 ? '' : (ps.total_upnl_usd > 0 ? 'hero-pos' : ps.total_upnl_usd < 0 ? 'hero-neg' : '');
      const badgeCls = ps.count === 0 ? 'neu' : (ps.total_upnl_usd > 0 ? 'pos' : ps.total_upnl_usd < 0 ? 'neg' : 'neu');
      const badgeTxt = ps.count === 0 ? 'BEZ POZIC' : (ps.total_upnl_usd > 0 ? 'V PLUSU' : ps.total_upnl_usd < 0 ? 'V MÍNUSU' : 'NA NULE');
      const winShare = ps.count > 0 ? ((ps.n_profit / ps.count) * 100).toFixed(0) + '%' : '—';

      const bestHtml = ps.best
        ? `<span class="live-card-jump" data-jump-sym="${esc(ps.best.symbol)}" data-jump-tid="${esc(ps.best.trade_id || '')}">${esc(ps.best.symbol.replace('USDT', ''))}</span> <strong class="pos num">${fmtUsd(ps.best.upnl)}</strong>`
        : '—';
      const worstHtml = ps.worst
        ? `<span class="live-card-jump" data-jump-sym="${esc(ps.worst.symbol)}" data-jump-tid="${esc(ps.worst.trade_id || '')}">${esc(ps.worst.symbol.replace('USDT', ''))}</span> <strong class="neg num">${fmtUsd(ps.worst.upnl)}</strong>`
        : '—';

      cardsEl.innerHTML = `
        <div class="live-card ${heroCls}">
          <div class="live-card-k">
            <span>Celkový stav otevřených pozic</span>
            <span class="live-status-badge ${badgeCls}">${badgeTxt}</span>
          </div>
          <div class="live-card-v num ${clsSign(ps.total_upnl_usd)}">${fmtUsd(ps.total_upnl_usd)}</div>
          <div class="live-card-sub num">
            <span>${fmtPct(ps.total_upnl_pct)} z equity</span>
            <span>·</span>
            <span>Čistý PnL: <strong class="${clsSign(ps.total_net_pnl_usd)}">${fmtUsd(ps.total_net_pnl_usd)}</strong></span>
          </div>
        </div>
        <div class="live-card">
          <div class="live-card-k"><span>Otevřené pozice</span></div>
          <div class="live-card-v num">${ps.count}</div>
          <div class="live-card-sub num">
            <span class="pos">${ps.n_profit} v plusu (${winShare})</span>
            <span>·</span>
            <span class="neg">${ps.n_loss} v mínusu</span>
          </div>
        </div>
        <div class="live-card">
          <div class="live-card-k"><span>Long vs Short</span></div>
          <div class="live-card-v num"><span class="pos">${ps.n_long}L</span> / <span class="neg">${ps.n_short}S</span></div>
          <div class="live-card-sub num">
            <span>L: <strong class="${clsSign(ps.long_upnl_usd)}">${fmtUsd(ps.long_upnl_usd)}</strong></span>
            <span>·</span>
            <span>S: <strong class="${clsSign(ps.short_upnl_usd)}">${fmtUsd(ps.short_upnl_usd)}</strong></span>
          </div>
        </div>
        <div class="live-card">
          <div class="live-card-k"><span>Expozice a páka</span></div>
          <div class="live-card-v num">${fmtUsd(ps.total_notional, false)}</div>
          <div class="live-card-sub num">
            <span>Hrubá: <strong>${ps.gross_lev.toFixed(2)}×</strong></span>
            <span>·</span>
            <span>Čistá: <strong>${(ps.net_exp >= 0 ? '+' : '') + ps.net_exp.toFixed(2)}×</strong></span>
          </div>
        </div>
        <div class="live-card">
          <div class="live-card-k"><span>Nejlepší / Nejhorší</span></div>
          <div class="live-card-v" style="font-size:14px;line-height:1.4;">${bestHtml}</div>
          <div class="live-card-sub">Nejhorší: ${worstHtml}</div>
        </div>
      `;

      cardsEl.querySelectorAll('.live-card-jump').forEach((el) => {
        el.addEventListener('click', () => {
          const tid = el.dataset.jumpTid;
          const sym = el.dataset.jumpSym;
          const match = tid ? this.trades.find((t) => t.id === tid) : null;
          if (match) this.onSelectTrade(match);
          else if (sym) this.onSelectSymbol(sym);
        });
      });

      let list = this.positions.slice();
      if (this.livePosFilter === 'LONG') list = list.filter((p) => p.side === 'LONG');
      else if (this.livePosFilter === 'SHORT') list = list.filter((p) => p.side === 'SHORT');
      else if (this.livePosFilter === 'WIN') list = list.filter((p) => (p.upnl || 0) > 0);
      else if (this.livePosFilter === 'LOSS') list = list.filter((p) => (p.upnl || 0) < 0);

      if (this.livePosQuery) {
        list = list.filter((p) => p.symbol.toUpperCase().includes(this.livePosQuery));
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const getHoldH = (p) => {
        if (Number.isFinite(p.hold_h)) return p.hold_h;
        if (Number.isFinite(p.open_t)) return Math.max(0, (nowSec - p.open_t) / 3600);
        return 0;
      };

      list.sort((a, b) => {
        if (this.livePosSort === 'upnl_desc') return (b.upnl || 0) - (a.upnl || 0);
        if (this.livePosSort === 'upnl_asc') return (a.upnl || 0) - (b.upnl || 0);
        if (this.livePosSort === 'upnl_pct_desc') return (b.upnl_pct || 0) - (a.upnl_pct || 0);
        if (this.livePosSort === 'notional_desc') return Math.abs(b.notional || 0) - Math.abs(a.notional || 0);
        if (this.livePosSort === 'hold_desc') return getHoldH(b) - getHoldH(a);
        return a.symbol.localeCompare(b.symbol);
      });

      if (!list.length) {
        tbody.innerHTML = `<tr><td colspan="13" class="neu" style="text-align:center;padding:24px;">${
          this.positions.length
            ? 'Žádná otevřená pozice neodpovídá filtru.'
            : (isBt ? 'Historický backtest nemá otevřené pozice. Klikni nahoře na „Přepnout na Live účet“.' : 'Tento účet nemá žádné otevřené pozice.')
        }</td></tr>`;
        if (tfoot) tfoot.innerHTML = '';
        return;
      }

      let sumNotl = 0, sumWt = 0, sumUpnl = 0, sumNet = 0;
      tbody.innerHTML = list.map((p) => {
        const sideCls = p.side === 'LONG' ? 'side-long' : 'side-short';
        const markPx = Number.isFinite(p.live) ? p.live : (Number.isFinite(p.price) ? p.price : p.mark);
        const firstEntry = Number.isFinite(p.entry_px) ? p.entry_px : (Number.isFinite(p.entry_price) ? p.entry_price : p.entry);
        const absNotl = Math.abs(p.notional || 0);
        const holdH = getHoldH(p);
        const netPnl = Number.isFinite(p.pnl_usd) ? p.pnl_usd : p.upnl;
        const trMatch = p.trade_id ? this.trades.find((t) => t.id === p.trade_id) : null;
        const nFills = p.n_fills ?? (trMatch ? trMatch.n_fills : null);

        sumNotl += absNotl;
        sumWt += Math.abs(p.weight_pct || 0);
        sumUpnl += (p.upnl || 0);
        sumNet += (netPnl || 0);

        return `
          <tr data-symbol="${esc(p.symbol)}" data-trade-id="${esc(p.trade_id || '')}">
            <td><strong>${esc(p.symbol)}</strong></td>
            <td><span class="side-tag ${sideCls}">${esc(p.side)}</span></td>
            <td class="num">${p.open_t ? fmtShort(p.open_t) : '—'} <span class="neu">· ${fmtHold(holdH)}</span></td>
            <td class="num">${fmtPrice(firstEntry)}</td>
            <td class="num neu">${fmtPrice(p.entry)}</td>
            <td class="num"><strong>${fmtPrice(markPx)}</strong></td>
            <td class="num">${fmtUsd(absNotl, false)}</td>
            <td class="num">${fmtPct(p.weight_pct)}</td>
            <td class="num ${clsSign(p.upnl)}"><strong>${fmtUsd(p.upnl)}</strong></td>
            <td class="num ${clsSign(p.upnl_pct)}">${fmtPct(p.upnl_pct)}</td>
            <td class="num ${clsSign(netPnl)}">${fmtUsd(netPnl)}</td>
            <td class="num neu">${nFills != null ? nFills : '—'}</td>
            <td><button type="button" class="live-row-chart-btn">Graf →</button></td>
          </tr>
        `;
      }).join('');

      if (tfoot) {
        const filtPct = sumNotl > 0 ? (sumUpnl / sumNotl) * 100 : 0;
        tfoot.innerHTML = `
          <tr>
            <td colspan="6">Součet zobrazených (${list.length} z ${this.positions.length} pozic)</td>
            <td class="num">${fmtUsd(sumNotl, false)}</td>
            <td class="num">${fmtPct(sumWt, false)}</td>
            <td class="num ${clsSign(sumUpnl)}">${fmtUsd(sumUpnl)}</td>
            <td class="num ${clsSign(filtPct)}">${fmtPct(filtPct)}</td>
            <td class="num ${clsSign(sumNet)}">${fmtUsd(sumNet)}</td>
            <td colspan="2"></td>
          </tr>
        `;
      }

      tbody.querySelectorAll('tr[data-symbol]').forEach((tr) => {
        tr.addEventListener('click', () => {
          const tid = tr.dataset.tradeId;
          const match = tid ? this.trades.find((t) => t.id === tid) : null;
          if (match) this.onSelectTrade(match);
          else this.onSelectSymbol(tr.dataset.symbol);
        });
      });
    }

    renderOrdersTable() {
      const tbody = document.getElementById('tbody-orders');
      if (!tbody) return;
      if (!this.orders.length) {
        tbody.innerHTML = '<tr><td colspan="9" class="neu" style="text-align:center;padding:16px;">Žádné vyplněné příkazy.</td></tr>';
        return;
      }
      const limit = Math.min(this.orders.length, 300);
      const rows = [];
      for (let i = 0; i < limit; i++) {
        const o = this.orders[i];
        const sideCls = o.side === 'BUY' ? 'side-long' : 'side-short';
        rows.push(`
          <tr data-symbol="${esc(o.symbol)}" data-trade-id="${esc(o.trade_id || '')}">
            <td class="num">${fmtTime(o.t)}</td>
            <td><strong>${esc(o.symbol)}</strong></td>
            <td><span class="side-tag ${sideCls}">${esc(o.side)}</span></td>
            <td class="num">${fmtQty(o.qty_delta ?? o.qty)}</td>
            <td class="num">${fmtPrice(o.price)}</td>
            <td class="num">${fmtUsd(o.notional, false)}</td>
            <td class="num">${Number.isFinite(o.slip_bps) ? o.slip_bps.toFixed(2) + ' bp' : '—'}</td>
            <td class="num">${fmtUsd(o.fee, false)}</td>
            <td class="neu">${esc(o.reason || 'rebalance')}</td>
          </tr>
        `);
      }
      tbody.innerHTML = rows.join('');

      tbody.querySelectorAll('tr[data-symbol]').forEach((tr) => {
        tr.addEventListener('click', () => {
          const tid = tr.dataset.tradeId;
          const match = tid ? this.trades.find((t) => t.id === tid) : null;
          if (match) this.onSelectTrade(match);
          else this.onSelectSymbol(tr.dataset.symbol);
        });
      });
    }

    renderRebalancesTable() {
      const tbody = document.getElementById('tbody-rebalances');
      if (!tbody) return;
      if (!this.rebalances.length) {
        tbody.innerHTML = '<tr><td colspan="10" class="neu" style="text-align:center;padding:16px;">Žádné záznamy rebalancí.</td></tr>';
        return;
      }
      const sorted = this.rebalances.slice().reverse().slice(0, 200);
      tbody.innerHTML = sorted.map((r) => `
        <tr>
          <td class="num">${fmtTime(r.t)}</td>
          <td class="num">${fmtUsd(r.equity_after, false)}</td>
          <td class="num ${clsSign(r.price_pnl)}">${fmtUsd(r.price_pnl)}</td>
          <td class="num ${clsSign(r.funding)}">${fmtUsd(r.funding)}</td>
          <td class="num neg">${fmtUsd(-Math.abs(r.fees || 0))}</td>
          <td class="num">${fmtUsd(r.turnover, false)}</td>
          <td class="num">${r.n_orders ?? 0}</td>
          <td class="num">${r.n_positions ?? 0}</td>
          <td class="num">${Number.isFinite(r.gross_lev) ? r.gross_lev.toFixed(2) + '×' : '—'}</td>
          <td class="num">${Number.isFinite(r.net_exp) ? fmtPct(r.net_exp * 100) : '—'}</td>
        </tr>
      `).join('');
    }

    renderSummaryMini() {
      const el = document.getElementById('stats-mini-grid');
      if (!el || !this.summary) return;
      const s = this.summary;
      const eqLive = Number.isFinite(s.equity_live) ? s.equity_live : s.equity;
      const items = [
        { k: 'Live equity', v: fmtUsd(eqLive, false), s: `Ledger ${fmtUsd(s.equity, false)}`, c: '' },
        { k: 'Celkový výnos', v: fmtPct(s.ret_pct), s: `BTC ${fmtPct(s.btc_ret_pct)}`, c: clsSign(s.ret_pct) },
        { k: 'Win Rate', v: fmtPct(s.win_rate, false), s: `${s.wins ?? 0}W / ${s.losses ?? 0}L (${s.n_closed ?? 0} uzavř.)`, c: '' },
        { k: 'Profit Factor', v: Number.isFinite(s.profit_factor) ? s.profit_factor.toFixed(2) : '—', s: `Expectancy ${fmtUsd(s.expectancy_usd)}`, c: '' },
        { k: 'Long obchody', v: fmtUsd(s.long_stats?.pnl_usd), s: `${s.long_stats?.n ?? 0} ob., WR ${fmtPct(s.long_stats?.win_rate, false)}`, c: clsSign(s.long_stats?.pnl_usd) },
        { k: 'Short obchody', v: fmtUsd(s.short_stats?.pnl_usd), s: `${s.short_stats?.n ?? 0} ob., WR ${fmtPct(s.short_stats?.win_rate, false)}`, c: clsSign(s.short_stats?.pnl_usd) },
        { k: 'Max Drawdown', v: fmtPct(s.max_dd_pct), s: `Aktuální ${fmtPct(s.dd_pct)}`, c: 'neg' },
        { k: 'Sharpe (ann.)', v: Number.isFinite(s.sharpe_ann) ? s.sharpe_ann.toFixed(2) : '—', s: `Prům. držení ${fmtHold(s.avg_hold_h)}`, c: '' },
        { k: 'Hrubá páka / Net', v: `${(s.gross_lev || 0).toFixed(2)}×`, s: `Net ${fmtPct((s.net_exp || 0) * 100)} (${s.n_long_pos ?? 0}L / ${s.n_short_pos ?? 0}S)`, c: '' },
        { k: 'Poplatky + Slippage', v: fmtUsd(-((s.fees || 0) + (s.slippage || 0))), s: `Funding ${fmtUsd(s.funding)}`, c: 'neg' },
      ];
      el.innerHTML = items.map((it) => `
        <div class="stat-item">
          <span class="stat-item-k">${it.k}</span>
          <span class="stat-item-v num ${it.c}">${it.v}</span>
          <span class="stat-item-s num">${it.s}</span>
        </div>
      `).join('');
    }

    renderTradeInspector(trade, idx, total) {
      const body = document.getElementById('ti-body');
      const cnt = document.getElementById('ti-counter');
      const btnPrev = document.getElementById('btn-prev-trade');
      const btnNext = document.getElementById('btn-next-trade');

      if (!trade) {
        if (cnt) cnt.textContent = '—';
        if (btnPrev) btnPrev.disabled = true;
        if (btnNext) btnNext.disabled = true;
        if (body) body.innerHTML = '<div class="ti-empty">Vyber obchod v tabulce nebo na grafu.</div>';
        return;
      }

      if (cnt) cnt.textContent = total > 0 ? `${idx + 1} / ${total}` : '1 / 1';
      if (btnPrev) btnPrev.disabled = idx <= 0;
      if (btnNext) btnNext.disabled = idx >= total - 1;

      const sideCls = trade.side === 'LONG' ? 'side-long' : 'side-short';
      const fills = Array.isArray(trade.fills) ? trade.fills : [];
      const firstEntryPx = Number.isFinite(trade.entry_px) ? trade.entry_px
        : (Number.isFinite(trade.entry_price) ? trade.entry_price
        : (fills.length && Number.isFinite(fills[0].price) ? fills[0].price : trade.avg_entry));
      const lastExitPx = trade.status === 'OPEN'
        ? (trade.last_price ?? trade.mark_price)
        : (Number.isFinite(trade.exit_px) ? trade.exit_px
          : (Number.isFinite(trade.exit_price) ? trade.exit_price
          : (fills.length && Number.isFinite(fills[fills.length - 1].price) ? fills[fills.length - 1].price : trade.avg_exit)));
      const isBt = this.summary && this.summary.kind === 'backtest';
      const entryTime = Number.isFinite(trade.entry_t) ? trade.entry_t : trade.open_t;
      const exitTime = Number.isFinite(trade.exit_t) ? trade.exit_t : trade.close_t;

      const fillsHtml = fills.length
        ? fills.map((f) => {
            const fCls = f.side === 'BUY' ? 'pos' : 'neg';
            return `
              <div class="ti-fill-row">
                <span class="num ${fCls}"><strong>${esc(f.side)}</strong></span>
                <span class="num">${fmtPrice(f.price)} · ${fmtUsd(f.notional, false)}</span>
                <span class="neu num">${fmtShort(f.t)}</span>
              </div>
              <div style="font-size:10px;color:var(--text-muted);padding:0 6px 2px;display:flex;justify-content:space-between;">
                <span>${esc(actionLabel(f.action))}</span>
                <span class="num">Fee ${fmtUsd(f.fee, false)}</span>
              </div>
            `;
          }).join('')
        : '<div class="neu" style="font-size:11px;">Načítám fills...</div>';

      const defNote = this.summary && this.summary.trade_definition
        ? `<div class="ti-note">${esc(this.summary.trade_definition)}</div>`
        : '';

      body.innerHTML = `
        <div class="ti-header-row">
          <div>
            <div class="ti-sym">${esc(trade.symbol)} <span class="side-tag ${sideCls}">${esc(trade.side)}</span></div>
            <div class="neu" style="font-size:11px;">${trade.status === 'OPEN' ? 'Otevřená pozice' : 'Uzavřený obchod'} · ${fmtHold(trade.hold_h)}</div>
          </div>
          <div class="ti-pnl-big num ${clsSign(trade.pnl_usd)}">
            <div>${fmtUsd(trade.pnl_usd)}</div>
            <div style="font-size:11px;">${fmtPct(trade.pnl_pct)}</div>
          </div>
        </div>

        <div class="ti-grid">
          <div class="ti-kv"><span class="ti-k">1. vstup</span><span class="ti-v num">${fmtPrice(firstEntryPx)}</span></div>
          <div class="ti-kv"><span class="ti-k">${trade.status === 'OPEN' ? (isBt ? 'Cena konec BT' : 'Živá cena') : 'Posl. výstup'}</span><span class="ti-v num">${fmtPrice(lastExitPx)}</span></div>
          <div class="ti-kv"><span class="ti-k">Ø vstup (VWAP)</span><span class="ti-v num neu">${fmtPrice(trade.avg_entry)}</span></div>
          <div class="ti-kv"><span class="ti-k">${trade.status === 'OPEN' ? 'Otevřeno' : 'Ø výstup (VWAP)'}</span><span class="ti-v num neu">${trade.status === 'OPEN' ? fmtShort(entryTime) : fmtPrice(trade.avg_exit)}</span></div>
          <div class="ti-kv"><span class="ti-k">${trade.status === 'OPEN' ? 'Doba držení' : 'Otevřeno'}</span><span class="ti-v num">${trade.status === 'OPEN' ? fmtHold(trade.hold_h) : fmtShort(entryTime)}</span></div>
          <div class="ti-kv"><span class="ti-k">Uzavřeno</span><span class="ti-v num">${exitTime ? fmtShort(exitTime) : (isBt ? (Number.isFinite(trade.mark_t) ? `Konec BT (${fmtShort(trade.mark_t)})` : 'Konec BT') : 'Aktivní')}</span></div>
          <div class="ti-kv"><span class="ti-k">Max velikost</span><span class="ti-v num">${fmtUsd(trade.max_notional, false)}</span></div>
          <div class="ti-kv"><span class="ti-k">Hrubý PnL</span><span class="ti-v num ${clsSign(trade.price_pnl)}">${fmtUsd(trade.price_pnl)}</span></div>
          <div class="ti-kv"><span class="ti-k">MFE / MAE</span><span class="ti-v num"><span class="pos">${fmtPct(trade.mfe_pct)}</span> / <span class="neg">${fmtPct(trade.mae_pct)}</span></span></div>
          <div class="ti-kv"><span class="ti-k">Poplatky / Fund.</span><span class="ti-v num">${fmtUsd(-((trade.fees || 0) + (trade.slippage_usd || 0)))} / ${fmtUsd(trade.funding)}</span></div>
        </div>

        <div class="ti-fills-head">Exekuce (${trade.n_fills ?? fills.length})</div>
        <div class="ti-fills-list">${fillsHtml}</div>
        ${defNote}
      `;
    }
  }

  window.ApexPanels = {
    PanelsController,
    fmtUsd,
    fmtPct,
    fmtHold,
    clsSign,
    esc,
  };
})();
