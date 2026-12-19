/* journal.js — Trading Calendar, Automatic Daily Journal, and Fullscreen Analytics (Equity vs BTC, DD/Leverage) */
(function () {
  'use strict';

  const MONTHS_CS = [
    'Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen',
    'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec',
  ];

  const { fmtUsd, fmtPct, fmtHold, clsSign, esc } = window.ApexPanels;
  const fmtPrice = (v) => window.ApexChart.fmtPrice(v);
  const fmtShort = (s) => window.ApexChart.fmtShortTimePrague(s);
  const fmtTime = (s) => window.ApexChart.fmtTimePrague(s);

  function parseYM(ym) {
    const [y, m] = (ym || '2026-12').split('-').map(Number);
    return { y: y || 2026, m: m || 12 };
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function shiftMonth(ym, delta) {
    const { y, m } = parseYM(ym);
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
  }

  function formatMonthTitle(ym) {
    const { y, m } = parseYM(ym);
    return `${MONTHS_CS[m - 1] || m} ${y}`;
  }

  function heatClass(pnlUsd, maxAbs) {
    if (!Number.isFinite(pnlUsd) || Math.abs(pnlUsd) < 1e-6) return '';
    const ratio = maxAbs > 0 ? Math.abs(pnlUsd) / maxAbs : 0.5;
    const lvl = ratio > 0.66 ? 3 : ratio > 0.25 ? 2 : 1;
    return pnlUsd > 0 ? `day-pos-${lvl}` : `day-neg-${lvl}`;
  }

  class JournalController {
    constructor(opts = {}) {
      this.onLoadMonth = opts.onLoadMonth || (() => {});
      this.onLoadYear = opts.onLoadYear || (() => {});
      this.onLoadDay = opts.onLoadDay || (() => {});
      this.onJumpToTrade = opts.onJumpToTrade || (() => {});
      this.onJumpToSymbol = opts.onJumpToSymbol || (() => {});
      this.onOpenFullCalendar = opts.onOpenFullCalendar || (() => {});
      this.onSwitchToLive = opts.onSwitchToLive || (() => {});
      this.onSwitchToBacktest = opts.onSwitchToBacktest || (() => {});

      this.currentMonth = '2026-12';
      this.monthsAvailable = [];
      this.calendarData = null;
      this.yearData = null;
      this.yearVisible = false;
      this.selectedDate = null;
      this.equityData = [];
      this.summary = null;
      this.symbols = [];

      this._bindUI();
    }

    _bindUI() {
      const prevBtn = document.getElementById('cal-prev-month');
      const nextBtn = document.getElementById('cal-next-month');
      const jumpSel = document.getElementById('cal-month-jump');
      const latestBtn = document.getElementById('cal-latest-btn');
      const yearBtn = document.getElementById('cal-year-toggle');
      const histBtn = document.getElementById('cal-switch-history-btn');
      const openFullBtn = document.getElementById('btn-open-full-cal');

      if (histBtn) {
        histBtn.addEventListener('click', () => this.onSwitchToBacktest());
      }

      if (prevBtn) {
        prevBtn.addEventListener('click', () => {
          this.currentMonth = shiftMonth(this.currentMonth, -1);
          this.onLoadMonth(this.currentMonth);
        });
      }
      if (nextBtn) {
        nextBtn.addEventListener('click', () => {
          this.currentMonth = shiftMonth(this.currentMonth, 1);
          this.onLoadMonth(this.currentMonth);
        });
      }
      if (jumpSel) {
        jumpSel.addEventListener('change', () => {
          if (jumpSel.value && jumpSel.value !== this.currentMonth) {
            this.currentMonth = jumpSel.value;
            this.onLoadMonth(this.currentMonth);
          }
        });
      }
      if (latestBtn) {
        latestBtn.addEventListener('click', () => {
          if (this.monthsAvailable.length) {
            this.currentMonth = this.monthsAvailable[this.monthsAvailable.length - 1];
            this.onLoadMonth(this.currentMonth);
          }
        });
      }
      if (yearBtn) {
        yearBtn.addEventListener('click', () => {
          this.yearVisible = !this.yearVisible;
          yearBtn.classList.toggle('active', this.yearVisible);
          document.getElementById('cal-year-strip')?.classList.toggle('hidden', !this.yearVisible);
          if (this.yearVisible) {
            const { y } = parseYM(this.currentMonth);
            this.onLoadYear(String(y));
          }
        });
      }
      if (openFullBtn) {
        openFullBtn.addEventListener('click', () => this.onOpenFullCalendar());
      }

      window.addEventListener('resize', () => {
        if (document.getElementById('view-analytics')?.classList.contains('active')) {
          this.renderAnalyticsCharts();
        }
      });
    }

    setYearData(data) {
      this.yearData = data;
      const el = document.getElementById('cal-year-strip');
      if (!el || !data || !Array.isArray(data.months)) return;
      const byM = new Map(data.months.map((m) => [m.month, m]));
      const y = data.year || parseYM(this.currentMonth).y;
      const cards = [];
      for (let m = 1; m <= 12; m++) {
        const ym = `${y}-${pad2(m)}`;
        const rec = byM.get(ym);
        const cls = rec ? (rec.pnl_usd > 0 ? 'day-pos' : rec.pnl_usd < 0 ? 'day-neg' : '') : '';
        const act = ym === this.currentMonth ? ' active' : '';
        cards.push(`
          <div class="cal-ym-card ${cls}${act}" data-ym="${ym}">
            <span class="cal-ym-name">${MONTHS_CS[m - 1].slice(0, 3)} ${y}</span>
            <span class="cal-ym-val num ${rec ? clsSign(rec.pnl_usd) : 'neu'}">${rec ? fmtPct(rec.pnl_pct) : '—'}</span>
          </div>
        `);
      }
      el.innerHTML = cards.join('');
      el.querySelectorAll('.cal-ym-card').forEach((card) => {
        card.addEventListener('click', () => {
          this.currentMonth = card.dataset.ym;
          this.onLoadMonth(this.currentMonth);
        });
      });
    }

    setCalendarData(data) {
      this.calendarData = data;
      if (data && data.month) this.currentMonth = data.month;
      if (data && Array.isArray(data.months_available)) {
        this.monthsAvailable = data.months_available;
      }
      this.renderCalendar();
      this.renderMiniCalendar();
      if (this.yearVisible) {
        const { y } = parseYM(this.currentMonth);
        this.onLoadYear(String(y));
      }
    }

    renderMiniCalendar() {
      const titleEl = document.getElementById('mini-cal-title');
      const stripEl = document.getElementById('mini-cal-strip');
      if (!stripEl || !this.calendarData) return;

      if (titleEl) {
        const d = this.calendarData;
        titleEl.textContent = `${formatMonthTitle(d.month)} · ${fmtUsd(d.pnl_usd)} (${fmtPct(d.pnl_pct)})`;
      }

      const days = (this.calendarData.days || []).slice().reverse();
      if (!days.length) {
        stripEl.innerHTML = '<div class="neu">Žádné aktivní dny v tomto měsíci.</div>';
        return;
      }

      stripEl.innerHTML = days.map((day) => {
        const cls = day.pnl_usd > 0 ? 'day-pos' : day.pnl_usd < 0 ? 'day-neg' : '';
        const subMini = (day.n_fills || 0) > 0
          ? `${fmtPct(day.pnl_pct)} · ${day.n_fills} př.${(day.wins || day.losses) ? ` · ${day.wins}W/${day.losses}L` : ((day.fill_wins || day.fill_losses) ? ` · ${day.fill_wins}W/${day.fill_losses}L` : '')}`
          : `${fmtPct(day.pnl_pct)} · Ot.${day.opened || 0}/Uz.${day.closed ?? day.n_trades ?? 0}`;
        return `
          <div class="mini-day-cell ${cls}" data-date="${esc(day.date)}">
            <span class="neu num" style="font-size:11px;">${esc(day.date)}</span>
            <strong class="num ${clsSign(day.pnl_usd)}">${fmtUsd(day.pnl_usd)}</strong>
            <span class="neu num" style="font-size:10px;">${subMini}</span>
          </div>
        `;
      }).join('');

      stripEl.querySelectorAll('.mini-day-cell').forEach((cell) => {
        cell.addEventListener('click', () => {
          const dt = cell.dataset.date;
          this.onOpenFullCalendar(dt);
        });
      });
    }

    renderCalendar() {
      const titleEl = document.getElementById('cal-month-title');
      const sumEl = document.getElementById('cal-month-summary');
      const gridEl = document.getElementById('cal-grid');
      if (!gridEl) return;

      const data = this.calendarData || { month: this.currentMonth, days: [], weeks: [] };
      const ym = data.month || this.currentMonth;
      if (titleEl) titleEl.textContent = formatMonthTitle(ym);

      const jumpSel = document.getElementById('cal-month-jump');
      if (jumpSel) {
        if (this.monthsAvailable.length >= 1) {
          jumpSel.classList.remove('hidden');
          const rev = this.monthsAvailable.slice().reverse();
          jumpSel.innerHTML = rev.map((m) => `<option value="${esc(m)}"${m === ym ? ' selected' : ''}>${esc(formatMonthTitle(m))}</option>`).join('');
        } else {
          jumpSel.classList.add('hidden');
        }
      }

      const daysMap = new Map();
      let maxAbs = 0;
      let winDays = 0;
      let lossDays = 0;
      let totalClosed = 0;
      let totalOpened = 0;
      let totalFills = 0;
      let totalFillWins = 0;
      let totalFillLosses = 0;
      for (const d of data.days || []) {
        daysMap.set(d.date, d);
        maxAbs = Math.max(maxAbs, Math.abs(d.pnl_usd || 0));
        if ((d.pnl_usd || 0) > 0) winDays++;
        else if ((d.pnl_usd || 0) < 0) lossDays++;
        totalClosed += (d.closed ?? d.n_trades ?? 0);
        totalOpened += (d.opened || 0);
        totalFills += (d.n_fills || 0);
        totalFillWins += (d.fill_wins || 0);
        totalFillLosses += (d.fill_losses || 0);
      }

      const btBanner = document.getElementById('cal-bt-banner');
      const histBtn = document.getElementById('cal-switch-history-btn');
      const isBt = (this.summary && this.summary.kind === 'backtest') || String(data.acct || '').startsWith('backtest');
      if (histBtn) histBtn.classList.toggle('hidden', isBt);

      if (btBanner) {
        const lastAvail = this.monthsAvailable.length ? this.monthsAvailable[this.monthsAvailable.length - 1] : null;
        if (isBt && (ym >= '2026-12' || !(data.days && data.days.length))) {
          btBanner.classList.remove('hidden');
          btBanner.innerHTML = `
            <div><strong>Backtest končí 30. 11. 2026</strong> — v měsíci ${esc(formatMonthTitle(ym))} simulace neobchoduje. Pro aktuální živé obchody bota přepni na <strong>2. Live účet</strong>.</div>
            <div class="cal-bt-actions">
              ${lastAvail && lastAvail !== ym ? `<button type="button" class="btn-outline" id="cal-jump-last-bt">Přejít na ${esc(formatMonthTitle(lastAvail))}</button>` : ''}
              <button type="button" class="live-bt-switch-btn" id="cal-switch-live-btn">Přepnout na Live účet</button>
            </div>
          `;
          document.getElementById('cal-switch-live-btn')?.addEventListener('click', () => this.onSwitchToLive());
          document.getElementById('cal-jump-last-bt')?.addEventListener('click', () => {
            this.currentMonth = lastAvail;
            this.onLoadMonth(lastAvail);
          });
        } else if (!isBt && !(data.days && data.days.length)) {
          btBanner.classList.remove('hidden');
          btBanner.innerHTML = `
            <div><strong>Live účet za ${esc(formatMonthTitle(ym))} nemá data.</strong> Pro dřívější měsíce (leden 2020 – listopad 2026) přepni kalendář na <strong>1. Backtest (2020–2026)</strong>.</div>
            <div class="cal-bt-actions">
              ${lastAvail && lastAvail !== ym ? `<button type="button" class="btn-outline" id="cal-jump-last-live">Zpět na ${esc(formatMonthTitle(lastAvail))}</button>` : ''}
              <button type="button" class="live-bt-switch-btn" id="cal-switch-hist-banner">Otevřít 1. Backtest (2020–2026)</button>
            </div>
          `;
          document.getElementById('cal-switch-hist-banner')?.addEventListener('click', () => this.onSwitchToBacktest());
          document.getElementById('cal-jump-last-live')?.addEventListener('click', () => {
            this.currentMonth = lastAvail;
            this.onLoadMonth(lastAvail);
          });
        } else if (!isBt && this.monthsAvailable.length <= 1) {
          btBanner.classList.remove('hidden');
          btBanner.innerHTML = `
            <div><strong>Live účet má zatím aktivní jen prosinec 2026.</strong> Chceš vidět dřívější měsíce a roky 2020–2026?</div>
            <div class="cal-bt-actions">
              <button type="button" class="live-bt-switch-btn" id="cal-switch-hist-banner">Zobrazit 1. Backtest (2020–2026 · 83 měsíců)</button>
            </div>
          `;
          document.getElementById('cal-switch-hist-banner')?.addEventListener('click', () => this.onSwitchToBacktest());
        } else {
          btBanner.classList.add('hidden');
          btBanner.innerHTML = '';
        }
      }

      if (sumEl) {
        sumEl.innerHTML = `
          <div class="cal-sum-item">
            <span class="cal-sum-k">Měsíční PnL</span>
            <span class="cal-sum-v num ${clsSign(data.pnl_usd)}">${fmtUsd(data.pnl_usd)} (${fmtPct(data.pnl_pct)})</span>
          </div>
          <div class="cal-sum-item">
            <span class="cal-sum-k">Ziskové / ztrátové dny</span>
            <span class="cal-sum-v num"><span class="pos">${winDays}</span> / <span class="neg">${lossDays}</span></span>
          </div>
          <div class="cal-sum-item">
            <span class="cal-sum-k">Příkazy (realizace W/L)</span>
            <span class="cal-sum-v num">${totalFills} (<span class="pos">${totalFillWins}W</span>/<span class="neg">${totalFillLosses}L</span>)</span>
          </div>
          <div class="cal-sum-item">
            <span class="cal-sum-k">Nové / Uzavřené pozice</span>
            <span class="cal-sum-v num">${totalOpened} / ${totalClosed}</span>
          </div>
        `;
      }

      // Build Monday-aligned calendar grid for the month
      const { y, m } = parseYM(ym);
      const firstOfMonth = new Date(Date.UTC(y, m - 1, 1));
      const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
      // JS getUTCDay(): Sun=0, Mon=1..Sat=6 -> Mon=0..Sun=6
      const leadOffset = (firstOfMonth.getUTCDay() + 6) % 7;
      const totalCells = Math.ceil((leadOffset + daysInMonth) / 7) * 7;

      const weeksRows = [];
      let wkNum = 1;
      for (let i = 0; i < totalCells; i += 7) {
        let weekPnl = 0;
        let weekDays = 0;
        let weekOpened = 0;
        let weekClosed = 0;
        let weekStartEq = null;

        const cellsHtml = [];
        for (let col = 0; col < 7; col++) {
          const dayNum = i + col - leadOffset + 1;
          if (dayNum < 1 || dayNum > daysInMonth) {
            cellsHtml.push('<div class="cal-cell outside"></div>');
            continue;
          }
          const dateStr = `${y}-${pad2(m)}-${pad2(dayNum)}`;
          const rec = daysMap.get(dateStr);
          if (rec) {
            weekPnl += rec.pnl_usd || 0;
            weekDays++;
            weekOpened += rec.opened || 0;
            weekClosed += (rec.closed ?? rec.n_trades ?? 0);
            if (weekStartEq == null && Number.isFinite(rec.equity)) {
              weekStartEq = rec.equity - (rec.pnl_usd || 0);
            }
          }
          const hCls = rec ? heatClass(rec.pnl_usd, maxAbs) : '';
          const selCls = dateStr === this.selectedDate ? ' selected' : '';
          let cntBadge = '';
          let wlBadge = '';
          if (rec) {
            const nFills = rec.n_fills || 0;
            const nClosed = rec.closed ?? rec.n_trades ?? 0;
            const nOpened = rec.opened || 0;
            const wClosed = rec.wins || 0;
            const lClosed = rec.losses || 0;
            const wFill = rec.fill_wins || 0;
            const lFill = rec.fill_losses || 0;
            if (nFills > 0) {
              cntBadge = `<span class="cal-day-cnt num" title="Provedené příkazy: ${nFills} (${rec.n_adds || 0} otevř./dokup, ${rec.n_reduces || 0} odprodej/uzavř.) · Nové pozice ${nOpened} / Úplně uzavřeno ${nClosed}">${nFills} př.${nClosed ? ` · ${nClosed} uz.` : ''}</span>`;
            } else {
              cntBadge = `<span class="cal-day-cnt num" title="Otevřeno ${nOpened} / Uzavřeno ${nClosed}">Ot.${nOpened} / Uz.${nClosed}</span>`;
            }
            if (wClosed + lClosed > 0) {
              wlBadge = `<span title="Úplně uzavřené obchody: ${wClosed} zisk / ${lClosed} ztráta">${wClosed}W/${lClosed}L</span>`;
            } else if (wFill + lFill > 0) {
              wlBadge = `<span title="Částečné odprodeje/realizace (bez úplného zavření pozice): ${wFill} zisk / ${lFill} ztráta">${wFill}W/${lFill}L</span>`;
            } else if (nFills > 0) {
              wlBadge = `<span title="Pouze otevírání nebo dokupy pozic (zatím bez realizace)">+${nFills} ot.</span>`;
            } else {
              wlBadge = `<span>—</span>`;
            }
          }
          const inner = rec
            ? `
              <div class="cal-cell-top">
                <span class="cal-day-num num">${dayNum}</span>
                ${cntBadge}
              </div>
              <div class="cal-cell-pnl num ${clsSign(rec.pnl_usd)}">${fmtUsd(rec.pnl_usd)}</div>
              <div class="cal-cell-sub num">
                <span>${fmtPct(rec.pnl_pct)}</span>
                ${wlBadge}
              </div>
            `
            : `
              <div class="cal-cell-top"><span class="cal-day-num num">${dayNum}</span></div>
              <div class="neu" style="font-size:11px;">—</div>
            `;
          cellsHtml.push(`<div class="cal-cell ${hCls}${selCls}" data-date="${dateStr}">${inner}</div>`);
        }

        const wkPct = weekStartEq && weekStartEq > 0 ? (weekPnl / weekStartEq) * 100 : null;
        const wkTotalHtml = `
          <div class="cal-week-total">
            <span class="cal-wt-label">Týden ${wkNum}</span>
            <span class="cal-wt-val num ${weekDays ? clsSign(weekPnl) : 'neu'}">${weekDays ? fmtUsd(weekPnl) : '—'}</span>
            <span class="cal-wt-sub num">${weekDays ? `${wkPct != null ? fmtPct(wkPct) + ' · ' : ''}Ot.${weekOpened}/Uz.${weekClosed}` : ''}</span>
          </div>
        `;
        weeksRows.push(`<div class="cal-week-row">${cellsHtml.join('')}${wkTotalHtml}</div>`);
        wkNum++;
      }

      gridEl.innerHTML = weeksRows.join('');
      gridEl.querySelectorAll('.cal-cell[data-date]').forEach((cell) => {
        cell.addEventListener('click', () => {
          const dt = cell.dataset.date;
          this.selectDate(dt);
        });
      });

      // Auto-select latest active day if nothing selected in this month
      if (!this.selectedDate || !this.selectedDate.startsWith(ym)) {
        const activeDays = data.days || [];
        if (activeDays.length) {
          this.selectDate(activeDays[activeDays.length - 1].date);
        } else {
          this.renderDayDetail(null);
        }
      }
    }

    selectDate(dateStr) {
      this.selectedDate = dateStr;
      document.querySelectorAll('#cal-grid .cal-cell').forEach((c) => {
        c.classList.toggle('selected', c.dataset.date === dateStr);
      });
      this.onLoadDay(dateStr);
    }

    renderDayDetail(detail) {
      const titleEl = document.getElementById('cal-day-title');
      const pnlEl = document.getElementById('cal-day-pnl');
      const metaEl = document.getElementById('cal-day-meta');
      const bodyEl = document.getElementById('cal-day-body');
      if (!bodyEl) return;

      if (!detail) {
        if (titleEl) titleEl.textContent = 'Žádný aktivní den';
        if (pnlEl) pnlEl.textContent = '';
        if (metaEl) metaEl.innerHTML = '';
        bodyEl.innerHTML = '<div class="ti-empty">Vyber den s aktivitou bota v kalendáři.</div>';
        return;
      }

      if (titleEl) titleEl.textContent = detail.date;
      if (pnlEl) {
        pnlEl.textContent = `${fmtUsd(detail.pnl_usd)} (${fmtPct(detail.pnl_pct)})`;
        pnlEl.className = `cal-day-pnl num ${clsSign(detail.pnl_usd)}`;
      }

      const closed = detail.closed || [];
      const opened = detail.opened || [];
      const dayFills = detail.day_fills || [];
      const rebs = detail.rebalances || [];
      const shields = detail.shield || [];
      const syms = detail.symbols || [];
      const fWins = detail.fill_wins || 0;
      const fLoss = detail.fill_losses || 0;

      if (metaEl) {
        metaEl.innerHTML = `
          <span>Příkazy: <strong class="num">${dayFills.length}</strong></span>
          <span>Realizace: <strong class="num"><span class="pos">${fWins}W</span> / <span class="neg">${fLoss}L</span></strong></span>
          <span>Úplně uzavřeno: <strong class="num">${closed.length}</strong></span>
          <span>Nově otevřeno: <strong class="num">${opened.length}</strong></span>
          <span>Rebalancy: <strong class="num">${rebs.length}</strong></span>
          ${shields.length ? `<span>Shield: <strong class="num">${shields.length}</strong></span>` : ''}
        `;
      }

      const sections = [];

      if (closed.length) {
        sections.push('<div class="ti-fills-head">Uzavřené obchody</div>');
        for (const t of closed) {
          const sCls = t.side === 'LONG' ? 'side-long' : 'side-short';
          sections.push(`
            <div class="cal-trade-card" data-trade-id="${esc(t.id)}" data-symbol="${esc(t.symbol)}">
              <div class="cal-tc-top">
                <span><strong>${esc(t.symbol)}</strong> <span class="side-tag ${sCls}">${esc(t.side)}</span></span>
                <strong class="num ${clsSign(t.pnl_usd)}">${fmtUsd(t.pnl_usd)}</strong>
              </div>
              <div class="cal-tc-bot num">
                <span>${fmtShort(t.open_t)} – ${fmtShort(t.close_t)}</span>
                <span class="${clsSign(t.pnl_pct)}">${fmtPct(t.pnl_pct)}</span>
              </div>
            </div>
          `);
        }
      }

      if (opened.length) {
        sections.push('<div class="ti-fills-head">Otevřené pozice v tento den</div>');
        for (const t of opened) {
          const sCls = t.side === 'LONG' ? 'side-long' : 'side-short';
          sections.push(`
            <div class="cal-trade-card" data-trade-id="${esc(t.id)}" data-symbol="${esc(t.symbol)}">
              <div class="cal-tc-top">
                <span><strong>${esc(t.symbol)}</strong> <span class="side-tag ${sCls}">${esc(t.side)}</span></span>
                <span class="num ${clsSign(t.pnl_usd)}">${fmtUsd(t.pnl_usd)}</span>
              </div>
              <div class="cal-tc-bot num">
                <span>Otevřeno ${fmtShort(t.open_t)}</span>
                <span>${fmtUsd(t.max_notional, false)}</span>
              </div>
            </div>
          `);
        }
      }

      if (dayFills.length) {
        const actCz = { OPEN: 'OTEVŘ.', FLIP_OPEN: 'OTOČENÍ', ADD: 'DOKUP', REDUCE: 'ODPRODEJ', CLOSE: 'UZAVŘ.', FLIP_CLOSE: 'OTOČ.UZ.' };
        sections.push(`<div class="ti-fills-head">Provedené příkazy bota (${dayFills.length}) · částečné úpravy i uzavření</div>`);
        for (const f of dayFills.slice(0, 60)) {
          const sCls = f.trade_side === 'LONG' ? 'side-long' : 'side-short';
          const hasReal = Number.isFinite(f.realized_usd);
          const rightVal = hasReal
            ? `<strong class="num ${clsSign(f.realized_usd)}">${fmtUsd(f.realized_usd)}</strong>`
            : `<span class="num neu">${fmtUsd(f.notional, false)}</span>`;
          sections.push(`
            <div class="cal-trade-card" data-trade-id="${esc(f.trade_id)}" data-symbol="${esc(f.symbol)}">
              <div class="cal-tc-top">
                <span><strong>${esc(f.symbol)}</strong> <span class="side-tag ${sCls}">${esc(f.trade_side)}</span> <span class="neu" style="font-size:10px">${esc(actCz[f.action] || f.action)}</span></span>
                ${rightVal}
              </div>
              <div class="cal-tc-bot num">
                <span>${fmtShort(f.t)} · ${esc(f.order_side)} @ ${fmtPrice(f.price)}</span>
                <span>${fmtUsd(f.notional, false)}</span>
              </div>
            </div>
          `);
        }
      }

      if (rebs.length) {
        sections.push('<div class="ti-fills-head">Automatický záznam rebalancí</div>');
        for (const r of rebs) {
          sections.push(`
            <div class="ti-fill-row">
              <span class="num neu">${fmtShort(r.t).slice(-5)}</span>
              <span class="num">${r.n_orders ?? 0} příkazů · ${Number.isFinite(r.gross_lev) ? r.gross_lev.toFixed(2) + '×' : ''}</span>
              <span class="num ${clsSign(r.price_pnl)}">${fmtUsd(r.price_pnl)}</span>
            </div>
          `);
        }
      }

      if (shields.length) {
        sections.push('<div class="ti-fills-head">Shield zásahy</div>');
        for (const sh of shields) {
          sections.push(`
            <div class="ti-fill-row">
              <span class="num">${fmtShort(sh.t)}</span>
              <span class="num">Faktor ${sh.prev_factor} → ${sh.new_factor}</span>
              <span class="num">${sh.n_orders} př.</span>
            </div>
          `);
        }
      }

      if (syms.length && !closed.length) {
        sections.push('<div class="ti-fills-head">Bilance podle coinů</div>');
        for (const sy of syms.slice(0, 12)) {
          sections.push(`
            <div class="ti-fill-row" style="cursor:pointer" data-jump-sym="${esc(sy.symbol)}">
              <strong>${esc(sy.symbol)}</strong>
              <span></span>
              <span class="num ${clsSign(sy.pnl_usd)}">${fmtUsd(sy.pnl_usd)}</span>
            </div>
          `);
        }
      }

      if (!sections.length) {
        sections.push('<div class="ti-empty">V tento den nedošlo k žádné uzavřené ani rebalanční události.</div>');
      }

      bodyEl.innerHTML = sections.join('');

      bodyEl.querySelectorAll('.cal-trade-card').forEach((card) => {
        card.addEventListener('click', () => {
          this.onJumpToTrade(card.dataset.tradeId, card.dataset.symbol);
        });
      });
      bodyEl.querySelectorAll('[data-jump-sym]').forEach((el) => {
        el.addEventListener('click', () => this.onJumpToSymbol(el.dataset.jumpSym));
      });
    }

    // ---- ANALYTICS VIEW ----

    setAnalyticsData({ summary, equity, symbols }) {
      if (summary !== undefined) this.summary = summary;
      if (equity !== undefined) this.equityData = equity || [];
      if (symbols !== undefined) this.symbols = symbols || [];
      this.renderAnalytics();
    }

    renderAnalytics() {
      if (!this.summary) return;
      const s = this.summary;
      const eqLive = Number.isFinite(s.equity_live) ? s.equity_live : s.equity;
      const netPnl = eqLive - (s.initial || 0);

      const heroEl = document.getElementById('an-hero-row');
      if (heroEl) {
        heroEl.innerHTML = `
          <div class="an-kpi-primary">
            <span class="an-k">Aktuální hodnota účtu (${esc(s.acct)})</span>
            <span class="an-v num">${fmtUsd(eqLive, false)}</span>
            <span class="an-s num ${clsSign(netPnl)}">${fmtUsd(netPnl)} (${fmtPct(s.ret_pct)}) vs BTC ${fmtPct(s.btc_ret_pct)}</span>
          </div>
          <div class="an-kpi">
            <span class="an-k">Win Rate</span>
            <span class="an-v num">${fmtPct(s.win_rate, false)}</span>
            <span class="an-s num">${s.wins ?? 0}W / ${s.losses ?? 0}L</span>
          </div>
          <div class="an-kpi">
            <span class="an-k">Profit Factor</span>
            <span class="an-v num">${Number.isFinite(s.profit_factor) ? s.profit_factor.toFixed(2) : '—'}</span>
            <span class="an-s num">Exp. ${fmtUsd(s.expectancy_usd)}</span>
          </div>
          <div class="an-kpi">
            <span class="an-k">Max Drawdown</span>
            <span class="an-v num neg">${fmtPct(s.max_dd_pct)}</span>
            <span class="an-s num">Akt. ${fmtPct(s.dd_pct)}</span>
          </div>
          <div class="an-kpi">
            <span class="an-k">Sharpe (ann.)</span>
            <span class="an-v num">${Number.isFinite(s.sharpe_ann) ? s.sharpe_ann.toFixed(2) : '—'}</span>
            <span class="an-s num">Prům. držení ${fmtHold(s.avg_hold_h)}</span>
          </div>
          <div class="an-kpi">
            <span class="an-k">Expozice</span>
            <span class="an-v num">${(s.gross_lev || 0).toFixed(2)}×</span>
            <span class="an-s num">${s.n_long_pos ?? 0}L / ${s.n_short_pos ?? 0}S</span>
          </div>
        `;
      }

      const lsEl = document.getElementById('an-ls-table');
      if (lsEl) {
        const L = s.long_stats || {};
        const S = s.short_stats || {};
        lsEl.innerHTML = `
          <div class="an-kv-list">
            <div class="an-kv-row"><span>Long PnL</span><strong class="num ${clsSign(L.pnl_usd)}">${fmtUsd(L.pnl_usd)}</strong></div>
            <div class="an-kv-row"><span>Long Win Rate / Počet</span><span class="num">${fmtPct(L.win_rate, false)} (${L.n ?? 0} ob.)</span></div>
            <div class="an-kv-row"><span>Short PnL</span><strong class="num ${clsSign(S.pnl_usd)}">${fmtUsd(S.pnl_usd)}</strong></div>
            <div class="an-kv-row"><span>Short Win Rate / Počet</span><span class="num">${fmtPct(S.win_rate, false)} (${S.n ?? 0} ob.)</span></div>
            <div class="an-kv-row"><span>Průměrný ziskový obchod</span><span class="num pos">${fmtUsd(s.avg_win)}</span></div>
            <div class="an-kv-row"><span>Průměrný ztrátový obchod</span><span class="num neg">${fmtUsd(s.avg_loss)}</span></div>
          </div>
        `;
      }

      const costEl = document.getElementById('an-cost-table');
      if (costEl) {
        costEl.innerHTML = `
          <div class="an-kv-list">
            <div class="an-kv-row"><span>Realizovaný PnL</span><span class="num ${clsSign(s.realized_pnl)}">${fmtUsd(s.realized_pnl)}</span></div>
            <div class="an-kv-row"><span>Nerealizovaný PnL</span><span class="num ${clsSign(s.unrealized_pnl)}">${fmtUsd(s.unrealized_pnl)}</span></div>
            <div class="an-kv-row"><span>Poplatky burzy</span><span class="num neg">${fmtUsd(-(s.fees || 0))}</span></div>
            <div class="an-kv-row"><span>Slippage</span><span class="num neg">${fmtUsd(-(s.slippage || 0))}</span></div>
            <div class="an-kv-row"><span>Funding</span><span class="num ${clsSign(s.funding)}">${fmtUsd(s.funding)}</span></div>
            <div class="an-kv-row"><span>Obrat / Rebalancy</span><span class="num">${fmtUsd(s.turnover, false)} / ${s.n_rebalances ?? 0}</span></div>
          </div>
        `;
      }

      const coinsEl = document.getElementById('an-coins-table');
      if (coinsEl) {
        const sorted = (this.symbols || []).slice().sort((a, b) => (b.pnl_usd || 0) - (a.pnl_usd || 0));
        const top = sorted.slice(0, 4);
        const bot = sorted.slice(-4).reverse();
        const combined = [...top, ...bot.filter((b) => !top.includes(b))];
        coinsEl.innerHTML = `
          <div class="an-kv-list">
            ${combined.map((c) => `
              <div class="an-kv-row clickable" data-sym="${esc(c.symbol)}">
                <span><strong>${esc(c.symbol)}</strong> <span class="neu">(${c.n_trades || 0} ob.)</span></span>
                <span class="num ${clsSign(c.pnl_usd)}"><strong>${fmtUsd(c.pnl_usd)}</strong></span>
              </div>
            `).join('')}
          </div>
        `;
        coinsEl.querySelectorAll('[data-sym]').forEach((r) => {
          r.addEventListener('click', () => this.onJumpToSymbol(r.dataset.sym));
        });
      }

      this.renderAnalyticsCharts();
    }

    renderAnalyticsCharts() {
      this._drawEquityCanvas();
      this._drawDdCanvas();
    }

    _setupCanvas(id) {
      const c = document.getElementById(id);
      if (!c) return null;
      const dpr = window.devicePixelRatio || 1;
      const w = c.clientWidth || 500;
      const h = c.clientHeight || 220;
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      const ctx = c.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      return { ctx, w, h };
    }

    _drawEquityCanvas() {
      const res = this._setupCanvas('an-equity-canvas');
      if (!res || this.equityData.length < 2) return;
      const { ctx, w, h } = res;
      const data = this.equityData;
      const pad = { l: 56, r: 16, t: 12, b: 22 };
      const pw = w - pad.l - pad.r;
      const ph = h - pad.t - pad.b;

      const eqVals = data.map((d) => d.equity).filter(isFinite);
      const btcVals = data.map((d) => d.btc).filter(isFinite);
      const all = [...eqVals, ...btcVals];
      const minV = Math.min(...all);
      const maxV = Math.max(...all);
      const span = Math.max(1e-6, maxV - minV);

      const xOf = (i) => pad.l + (i / (data.length - 1)) * pw;
      const yOf = (v) => pad.t + ph - ((v - minV) / span) * ph;

      // Subtle horizontal gridlines
      ctx.strokeStyle = '#202430';
      ctx.lineWidth = 1;
      ctx.font = '500 10px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = '#868993';
      for (let g = 0; g <= 4; g++) {
        const val = minV + (span * g) / 4;
        const y = Math.round(yOf(val)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(pad.l, y);
        ctx.lineTo(w - pad.r, y);
        ctx.stroke();
        ctx.fillText('$' + Math.round(val).toLocaleString('en-US'), 4, y + 3);
      }

      // BTC benchmark line
      if (btcVals.length === data.length) {
        ctx.strokeStyle = '#6c7280';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        data.forEach((d, i) => {
          const x = xOf(i);
          const y = yOf(d.btc);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Strategy equity curve
      ctx.strokeStyle = '#2962ff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      data.forEach((d, i) => {
        const x = xOf(i);
        const y = yOf(d.equity);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      // Bottom time labels (start, mid, end)
      ctx.fillStyle = '#5d606b';
      const idxs = [0, Math.floor(data.length / 2), data.length - 1];
      for (const i of idxs) {
        const lbl = fmtShort(data[i].t);
        const x = Math.min(w - 76, Math.max(pad.l, xOf(i) - 24));
        ctx.fillText(lbl, x, h - 6);
      }

      const leg = document.getElementById('an-eq-legend');
      if (leg) {
        const last = data[data.length - 1];
        leg.innerHTML = `
          <span style="color:#6ea0ff">Strategie ${fmtUsd(last.equity, false)}</span>
          ${Number.isFinite(last.btc) ? `<span>BTC ${fmtUsd(last.btc, false)}</span>` : ''}
        `;
      }
    }

    _drawDdCanvas() {
      const res = this._setupCanvas('an-dd-canvas');
      if (!res || this.equityData.length < 2) return;
      const { ctx, w, h } = res;
      const data = this.equityData;
      const pad = { l: 48, r: 36, t: 12, b: 22 };
      const pw = w - pad.l - pad.r;
      const ph = h - pad.t - pad.b;

      const dds = data.map((d) => Math.min(0, d.dd_pct || 0));
      const minDD = Math.min(-0.5, ...dds);
      const maxLev = Math.max(0.5, ...data.map((d) => d.gross_lev || 0));

      const xOf = (i) => pad.l + (i / (data.length - 1)) * pw;
      const yDD = (v) => pad.t + ((0 - v) / Math.abs(minDD)) * ph;
      const yLev = (v) => pad.t + ph - (v / maxLev) * ph;

      // Grid
      ctx.strokeStyle = '#202430';
      ctx.lineWidth = 1;
      ctx.font = '500 10px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = '#868993';
      for (let g = 0; g <= 3; g++) {
        const v = (minDD * g) / 3;
        const y = Math.round(yDD(v)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(pad.l, y);
        ctx.lineTo(w - pad.r, y);
        ctx.stroke();
        ctx.fillText(v.toFixed(1) + '%', 4, y + 3);
      }

      // Drawdown filled area
      ctx.fillStyle = 'rgba(242, 54, 69, 0.22)';
      ctx.beginPath();
      ctx.moveTo(xOf(0), yDD(0));
      data.forEach((d, i) => ctx.lineTo(xOf(i), yDD(Math.min(0, d.dd_pct || 0))));
      ctx.lineTo(xOf(data.length - 1), yDD(0));
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#f23645';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      data.forEach((d, i) => {
        const x = xOf(i);
        const y = yDD(Math.min(0, d.dd_pct || 0));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      // Gross leverage line
      ctx.strokeStyle = '#e5a93c';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      data.forEach((d, i) => {
        const x = xOf(i);
        const y = yLev(d.gross_lev || 0);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      ctx.fillStyle = '#e5a93c';
      ctx.fillText(maxLev.toFixed(1) + '×', w - pad.r + 4, pad.t + 8);
      ctx.fillText('0×', w - pad.r + 4, pad.t + ph);

      const leg = document.getElementById('an-dd-legend');
      if (leg) {
        const last = data[data.length - 1];
        leg.innerHTML = `
          <span class="neg">DD ${fmtPct(last.dd_pct)}</span>
          <span style="color:#e5a93c">Páka ${(last.gross_lev || 0).toFixed(2)}×</span>
        `;
      }
    }
  }

  window.ApexJournal = { JournalController };
})();
