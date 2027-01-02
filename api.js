/* api.js — Encrypted Static Client + Live Binance FAPI Engine for APEX Terminal (GitHub Pages) */
(function () {
  'use strict';

  const LS_DRAW_PREFIX = 'apex_terminal_drawings_v1_';
  const LS_PREFS_KEY = 'apex_terminal_prefs_v1';
  const LS_PASS_KEY = 'apex_terminal_pass_v1';
  const FAPI_BASE = 'https://fapi.binance.com';
  const MAGIC = 'APXB1';
  const PBKDF2_ITERS = 200000;

  const store = {
    passphrase: null,
    cryptoKeyCache: new Map(), // saltHex -> CryptoKey
    liveBundle: null,          // decrypted live.bin
    btCores: {},               // coreFile -> decrypted account obj (lazy)
    btFills: {},               // fillsFile -> decrypted fills map (lazy)
    btCorePromises: {},
    btFillsPromises: {},
    metaVersion: 0,
    tickers: {},               // sym -> { p, chg24_pct, t }
    tickersAt: 0,
    tickersPromise: null,
    unlockPromise: null,
    unlocked: false,
  };

  function b2hex(u8) {
    let s = '';
    for (let i = 0; i < u8.length; i++) s += u8[i].toString(16).padStart(2, '0');
    return s;
  }

  async function gunzipToString(u8) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('Prohlížeč nepodporuje DecompressionStream (gzip).');
    }
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([u8]).stream().pipeThrough(ds);
    return new Response(stream).text();
  }

  async function deriveAesKey(passphrase, saltU8) {
    const cacheKey = passphrase + ':' + b2hex(saltU8);
    if (store.cryptoKeyCache.has(cacheKey)) return store.cryptoKeyCache.get(cacheKey);
    const enc = new TextEncoder();
    const baseKey = await crypto.subtle.importKey(
      'raw',
      enc.encode(passphrase),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    const aesKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt: saltU8, iterations: PBKDF2_ITERS, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    store.cryptoKeyCache.set(cacheKey, aesKey);
    return aesKey;
  }

  async function decryptApxb1(buf, passphrase) {
    const u8 = new Uint8Array(buf);
    if (u8.length < 33) throw new Error('Neplatný šifrovaný soubor.');
    const hdr = String.fromCharCode(u8[0], u8[1], u8[2], u8[3], u8[4]);
    if (hdr !== MAGIC) throw new Error('Neznámá hlavička balíku.');
    const aad = u8.slice(0, 5);
    const salt = u8.slice(5, 21);
    const nonce = u8.slice(21, 33);
    const ct = u8.slice(33);
    const key = await deriveAesKey(passphrase, salt);
    let plainBuf;
    try {
      plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad }, key, ct);
    } catch (_) {
      throw new Error('Nesprávný přístupový klíč.');
    }
    const text = await gunzipToString(new Uint8Array(plainBuf));
    return JSON.parse(text);
  }

  async function fetchBinary(path, bustCache = false) {
    const url = bustCache ? `${path}${path.includes('?') ? '&' : '?'}t=${Date.now()}` : path;
    const res = await fetch(url, { cache: bustCache ? 'no-store' : 'default' });
    if (!res.ok) throw new Error(`HTTP ${res.status} (${path})`);
    return res.arrayBuffer();
  }

  function buildAccountIndex(raw) {
    if (!raw || raw._indexed) return raw;
    const byId = Object.create(null);
    const openTrades = Object.create(null);
    const trades = Array.isArray(raw.trades) ? raw.trades : [];
    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      byId[t.id] = t;
      if (t.status === 'OPEN') openTrades[t.symbol] = t;
    }
    raw._byId = byId;
    raw._openTrades = openTrades;
    raw._indexed = true;
    return raw;
  }

  async function loadLiveBundle(passphrase, bustCache = false) {
    const [buf, meta] = await Promise.all([
      fetchBinary('data/live.bin', bustCache),
      fetch(`data/meta.json?t=${Date.now()}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);
    const bundle = await decryptApxb1(buf, passphrase);
    for (const aid of Object.keys(bundle.paper || {})) {
      buildAccountIndex(bundle.paper[aid]);
    }
    store.liveBundle = bundle;
    if (meta && Number.isFinite(meta.v)) store.metaVersion = meta.v;
    else if (Number.isFinite(bundle.generated_t)) store.metaVersion = bundle.generated_t;
    return bundle;
  }

  function getBacktestFiles(acctId) {
    if (store.liveBundle && Array.isArray(store.liveBundle.accounts)) {
      const hit = store.liveBundle.accounts.find((a) => a.id === acctId);
      if (hit && hit.kind === 'backtest') {
        return {
          core: hit.core_file || 'data/bt_core.bin',
          fills: hit.fills_file || 'data/bt_fills.bin',
        };
      }
    }
    return { core: 'data/bt_core.bin', fills: 'data/bt_fills.bin' };
  }

  async function ensureBacktestCore(acctId) {
    const file = getBacktestFiles(acctId).core;
    if (store.btCores[file]) return store.btCores[file];
    if (store.btCorePromises[file]) return store.btCorePromises[file];
    store.btCorePromises[file] = (async () => {
      const buf = await fetchBinary(file, false);
      const raw = await decryptApxb1(buf, store.passphrase);
      const acctObj = raw && raw.account ? raw.account : raw;
      buildAccountIndex(acctObj);
      store.btCores[file] = acctObj;
      return acctObj;
    })().catch((err) => {
      delete store.btCorePromises[file];
      throw err;
    });
    return store.btCorePromises[file];
  }

  async function ensureBacktestFills(acctId) {
    const file = getBacktestFiles(acctId).fills;
    if (store.btFills[file]) return store.btFills[file];
    if (store.btFillsPromises[file]) return store.btFillsPromises[file];
    store.btFillsPromises[file] = (async () => {
      const buf = await fetchBinary(file, false);
      const data = await decryptApxb1(buf, store.passphrase);
      store.btFills[file] = data;
      return data;
    })().catch((err) => {
      delete store.btFillsPromises[file];
      throw err;
    });
    return store.btFillsPromises[file];
  }

  function isBacktestId(acctId) {
    if (!acctId) return false;
    if (store.liveBundle && Array.isArray(store.liveBundle.accounts)) {
      const hit = store.liveBundle.accounts.find((a) => a.id === acctId);
      if (hit) return hit.kind === 'backtest';
    }
    return false;
  }

  async function getAccountObj(acctId) {
    if (!store.liveBundle) throw new Error('Data nejsou odemčena.');
    const id = acctId || store.liveBundle.default_acct;
    if (isBacktestId(id)) {
      return ensureBacktestCore(id);
    }
    const obj = store.liveBundle.paper && store.liveBundle.paper[id];
    if (!obj) {
      const firstId = Object.keys(store.liveBundle.paper || {})[0];
      if (!firstId) throw new Error(`Neznámý účet: ${id}`);
      return store.liveBundle.paper[firstId];
    }
    return obj;
  }

  // ---------- LIVE BINANCE TICKERS & KLINES (DIRECT FROM BROWSER) ----------
  let last24hAt = 0;

  async function refreshTickers(force = false, want24h = false) {
    const now = Date.now();
    if (!force && store.tickersAt && now - store.tickersAt < 1800 && Object.keys(store.tickers).length) {
      return store.tickers;
    }
    if (store.tickersPromise) return store.tickersPromise;
    const need24h = want24h || !last24hAt || (now - last24hAt > 20000) || !Object.keys(store.tickers).length;
    store.tickersPromise = (async () => {
      const tSec = Math.floor(Date.now() / 1000);
      if (need24h) {
        const res = await fetch(`${FAPI_BASE}/fapi/v1/ticker/24hr`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`Binance 24hr HTTP ${res.status}`);
        const arr = await res.json();
        const next = {};
        if (Array.isArray(arr)) {
          for (let i = 0; i < arr.length; i++) {
            const x = arr[i];
            const sym = x && x.symbol;
            const p = Number(x && x.lastPrice);
            if (sym && Number.isFinite(p) && p > 0) {
              const chg = Number(x.priceChangePercent);
              next[sym] = {
                p,
                chg24_pct: Number.isFinite(chg) ? chg : null,
                t: tSec,
              };
            }
          }
        }
        if (Object.keys(next).length) {
          store.tickers = next;
          store.tickersAt = Date.now();
          last24hAt = store.tickersAt;
        }
      } else {
        const res = await fetch(`${FAPI_BASE}/fapi/v1/ticker/price`, { cache: 'no-store' });
        if (!res.ok) throw new Error(`Binance price HTTP ${res.status}`);
        const arr = await res.json();
        if (Array.isArray(arr) && arr.length) {
          const next = { ...store.tickers };
          for (let i = 0; i < arr.length; i++) {
            const x = arr[i];
            const sym = x && x.symbol;
            const p = Number(x && x.price);
            if (sym && Number.isFinite(p) && p > 0) {
              const prev = next[sym];
              next[sym] = {
                p,
                chg24_pct: prev ? prev.chg24_pct : null,
                t: tSec,
              };
            }
          }
          store.tickers = next;
          store.tickersAt = Date.now();
        }
      }
      return store.tickers;
    })().finally(() => {
      store.tickersPromise = null;
    });
    return store.tickersPromise;
  }

  function getLivePriceMap() {
    const out = {};
    for (const [sym, x] of Object.entries(store.tickers)) {
      if (x && Number.isFinite(x.p)) out[sym] = x.p;
    }
    return out;
  }

  function liveDeltaUpnl(acctObj, prices) {
    if (!acctObj || acctObj.summary.kind !== 'paper') return 0;
    let delta = 0;
    const marks = acctObj.ledger_marks || {};
    for (const [sym, tr] of Object.entries(acctObj._openTrades || {})) {
      const lp = prices[sym];
      if (!Number.isFinite(lp)) continue;
      const mark = Number.isFinite(marks[sym]) ? marks[sym] : tr.last_price;
      if (!Number.isFinite(mark)) continue;
      const qtyAbs = Math.abs(Number(tr.qty_open ?? tr.qty ?? 0));
      if (!Number.isFinite(qtyAbs) || qtyAbs <= 0) continue;
      const qtySigned = tr.side === 'LONG' ? qtyAbs : -qtyAbs;
      delta += (lp - mark) * qtySigned;
    }
    return delta;
  }

  function computePositionsList(acctObj, prices) {
    const isPaper = acctObj.summary.kind === 'paper';
    const baseEq = Number(acctObj.summary.equity) || 0;
    const delta = isPaper ? liveDeltaUpnl(acctObj, prices) : 0;
    const eq = baseEq + delta;
    const now = Math.floor(Date.now() / 1000);
    const marks = acctObj.ledger_marks || {};
    const out = [];
    for (const [sym, tr] of Object.entries(acctObj._openTrades || {})) {
      const live = isPaper && Number.isFinite(prices[sym]) ? prices[sym] : null;
      const mark = Number.isFinite(marks[sym]) ? marks[sym] : tr.last_price;
      const px = live || mark || tr.avg_entry;
      const qtyAbs = Math.abs(Number(tr.qty_open ?? tr.qty ?? 0));
      if (!Number.isFinite(qtyAbs) || qtyAbs <= 0) continue;
      const sideSign = tr.side === 'LONG' ? 1 : -1;
      const qtySigned = qtyAbs * sideSign;
      const notl = qtySigned * px;
      const up = (px - tr.avg_entry) * qtyAbs * sideSign;
      const refNotl = Math.abs(qtyAbs * tr.avg_entry) || 1;
      const endT = isPaper ? now : (acctObj.summary.updated_t || now);
      const realized = Number(tr.realized_pnl ?? tr.realized_usd ?? 0) || 0;
      const fees = Number(tr.fees ?? tr.fees_usd ?? 0) || 0;
      const funding = Number(tr.funding ?? tr.funding_usd ?? 0) || 0;
      const netPnl = up + realized - fees + funding;
      out.push({
        symbol: sym,
        side: tr.side,
        qty: qtyAbs,
        qty_signed: qtySigned,
        entry: tr.avg_entry,
        entry_price: tr.avg_entry,
        entry_t: tr.open_t,
        mark,
        live,
        price: px,
        notional: round4(notl),
        upnl: round4(up),
        upnl_pct: round4((up / refNotl) * 100),
        pnl_usd: round4(netPnl),
        realized_usd: round4(realized),
        _net_offset: round4(realized - fees + funding),
        weight_pct: eq ? round4((notl / eq) * 100) : 0,
        hold_h: round2((endT - tr.open_t) / 3600),
        n_fills: tr.n_fills,
        open_t: tr.open_t,
        trade_id: tr.id,
      });
    }
    out.sort((a, b) => Math.abs(b.notional) - Math.abs(a.notional));
    return { pos: out, eq };
  }

  function computePosSummary(pos, eq) {
    let nLong = 0, nShort = 0, nProfit = 0, nLoss = 0;
    let totalUpnl = 0, totalNet = 0, longUpnl = 0, shortUpnl = 0;
    let totalNotl = 0, longNotl = 0, shortNotl = 0, netNotl = 0;
    let best = null, worst = null;
    for (let i = 0; i < pos.length; i++) {
      const p = pos[i];
      const u = Number(p.upnl) || 0;
      const n = Number(p.pnl_usd) || 0;
      const notl = Number(p.notional) || 0;
      totalUpnl += u;
      totalNet += n;
      totalNotl += Math.abs(notl);
      netNotl += notl;
      if (p.side === 'LONG') { nLong++; longUpnl += u; longNotl += Math.abs(notl); }
      else { nShort++; shortUpnl += u; shortNotl += Math.abs(notl); }
      if (u > 0) nProfit++;
      else if (u < 0) nLoss++;
      if (!best || u > best.upnl) best = p;
      if (!worst || u < worst.upnl) worst = p;
    }
    const base = eq || 1;
    const pick = (p) => (p ? {
      symbol: p.symbol,
      side: p.side,
      upnl: p.upnl,
      upnl_pct: p.upnl_pct,
      trade_id: p.trade_id,
    } : null);
    return {
      count: pos.length,
      n: pos.length,
      n_long: nLong,
      n_short: nShort,
      n_profit: nProfit,
      n_loss: nLoss,
      total_upnl_usd: round4(totalUpnl),
      total_upnl_pct: eq ? round4((totalUpnl / base) * 100) : 0,
      total_net_pnl_usd: round4(totalNet),
      long_upnl_usd: round4(longUpnl),
      short_upnl_usd: round4(shortUpnl),
      total_notional: round4(totalNotl),
      long_notional: round4(longNotl),
      short_notional: round4(shortNotl),
      net_notional: round4(netNotl),
      gross_lev: eq ? round4(totalNotl / base) : 0,
      net_lev: eq ? round4(netNotl / base) : 0,
      equity: round4(eq),
      best: pick(best),
      worst: pick(worst),
    };
  }

  function liveAdjustedTrade(acctObj, tr, prices) {
    if (!tr || tr.status !== 'OPEN' || acctObj.summary.kind !== 'paper') return tr;
    const lp = prices[tr.symbol];
    if (!Number.isFinite(lp)) return tr;
    const qtyAbs = Math.abs(Number(tr.qty_open ?? tr.qty ?? 0));
    if (!Number.isFinite(qtyAbs) || qtyAbs <= 0) return tr;
    const sideSign = tr.side === 'LONG' ? 1 : -1;
    const up = (lp - tr.avg_entry) * qtyAbs * sideSign;
    const realized = Number(tr.realized_pnl ?? tr.realized_usd ?? 0) || 0;
    const fees = Number(tr.fees ?? tr.fees_usd ?? 0) || 0;
    const funding = Number(tr.funding ?? tr.funding_usd ?? 0) || 0;
    const net = up + realized - fees + funding;
    const notionalRef = Math.abs(Number(tr.max_notional ?? tr.entry_notional) || (qtyAbs * tr.avg_entry)) || 1;
    return {
      ...tr,
      last_price: lp,
      pnl_usd: round4(net),
      pnl_pct: round4((net / notionalRef) * 100),
      upnl: round4(up),
      unrealized_usd: round4(up),
    };
  }

  function round2(x) { return Math.round((Number(x) || 0) * 100) / 100; }
  function round4(x) { return Math.round((Number(x) || 0) * 10000) / 10000; }

  function pragueDateStr(tsSec) {
    const d = new Date(tsSec * 1000);
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Prague',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(d);
      const y = parts.find((p) => p.type === 'year').value;
      const m = parts.find((p) => p.type === 'month').value;
      const dd = parts.find((p) => p.type === 'day').value;
      return `${y}-${m}-${dd}`;
    } catch (_) {
      return d.toISOString().slice(0, 10);
    }
  }

  function mondayOfDate(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const wd = (dt.getUTCDay() + 6) % 7; // 0=Mon..6=Sun
    dt.setUTCDate(dt.getUTCDate() - wd);
    return dt.toISOString().slice(0, 10);
  }

  function getAdjustedDaysMap(acctObj, prices) {
    const rawDays = acctObj.days || {};
    const out = {};
    const keys = Object.keys(rawDays).sort();
    for (const k of keys) out[k] = { ...rawDays[k] };
    if (acctObj.summary.kind === 'paper' && keys.length) {
      const delta = liveDeltaUpnl(acctObj, prices);
      if (Math.abs(delta) > 1e-9) {
        const lastKey = keys[keys.length - 1];
        const d = out[lastKey];
        const newEq = (Number(d.equity) || 0) + delta;
        const newPnl = (Number(d.pnl_usd) || 0) + delta;
        const base = acctObj.summary.pct_base === 'initial'
          ? (Number(acctObj.summary.initial) || 1)
          : (Number(d.start_equity) || 1);
        d.equity = round4(newEq);
        d.pnl_usd = round4(newPnl);
        d.pnl_pct = round4((newPnl / base) * 100);
      }
    }
    return out;
  }

  // ---------- LOCK OVERLAY UI ----------
  function showLockOverlay(initialError = '') {
    const el = document.getElementById('apex-lock-overlay');
    const errEl = document.getElementById('apex-lock-error');
    const inp = document.getElementById('apex-lock-input');
    if (el) el.classList.remove('hidden');
    if (errEl) errEl.textContent = initialError || '';
    if (inp) setTimeout(() => inp.focus(), 50);
  }

  function hideLockOverlay() {
    const el = document.getElementById('apex-lock-overlay');
    if (el) el.classList.add('hidden');
  }

  function extractHashKey() {
    try {
      const h = window.location.hash || '';
      const m = h.match(/(?:^#|&)key=([^&]+)/);
      if (m && m[1]) {
        const k = decodeURIComponent(m[1]).trim();
        history.replaceState(null, '', window.location.pathname + window.location.search);
        return k;
      }
    } catch (_) {}
    return '';
  }

  async function ensureUnlocked() {
    if (store.unlocked && store.liveBundle) return true;
    if (store.unlockPromise) return store.unlockPromise;

    store.unlockPromise = new Promise(async (resolve) => {
      const hashKey = extractHashKey();
      let savedKey = '';
      try { savedKey = localStorage.getItem(LS_PASS_KEY) || ''; } catch (_) {}

      const autoKey = hashKey || savedKey;
      if (autoKey) {
        try {
          await loadLiveBundle(autoKey, true);
          store.passphrase = autoKey;
          store.unlocked = true;
          if (hashKey) {
            try { localStorage.setItem(LS_PASS_KEY, autoKey); } catch (_) {}
          }
          hideLockOverlay();
          refreshTickers(true, true).catch(() => {});
          resolve(true);
          return;
        } catch (_) {
          try { localStorage.removeItem(LS_PASS_KEY); } catch (__) {}
        }
      }

      showLockOverlay(autoKey ? 'Uložený klíč nesedí. Zadej nový přístupový klíč.' : '');

      const form = document.getElementById('apex-lock-form');
      const inp = document.getElementById('apex-lock-input');
      const rem = document.getElementById('apex-lock-remember');
      const btn = document.getElementById('apex-lock-btn');
      const errEl = document.getElementById('apex-lock-error');

      if (!form || !inp) {
        resolve(false);
        return;
      }

      const onSubmit = async (e) => {
        e.preventDefault();
        const pass = inp.value.trim();
        if (!pass) {
          if (errEl) errEl.textContent = 'Zadej přístupový klíč.';
          return;
        }
        if (btn) { btn.disabled = true; btn.textContent = 'Dešifruji…'; }
        if (errEl) errEl.textContent = '';
        try {
          await loadLiveBundle(pass, true);
          store.passphrase = pass;
          store.unlocked = true;
          if (!rem || rem.checked) {
            try { localStorage.setItem(LS_PASS_KEY, pass); } catch (_) {}
          }
          form.removeEventListener('submit', onSubmit);
          inp.value = '';
          hideLockOverlay();
          refreshTickers(true, true).catch(() => {});
          resolve(true);
        } catch (err) {
          if (errEl) errEl.textContent = err && err.message ? err.message : 'Chyba dešifrování.';
          if (btn) { btn.disabled = false; btn.textContent = 'Odemknout'; }
          inp.select();
        }
      };

      form.addEventListener('submit', onSubmit);
    });

    return store.unlockPromise;
  }

  function lockNow() {
    try { localStorage.removeItem(LS_PASS_KEY); } catch (_) {}
    window.location.reload();
  }

  // ---------- PUBLIC ApexApi (100% compatible with local server.py) ----------
  const Api = {
    isStaticCloud: true,
    ensureUnlocked,
    lockNow,

    async getAccounts() {
      await ensureUnlocked();
      const prices = getLivePriceMap();
      return (store.liveBundle.accounts || []).map((a) => {
        if (a.kind !== 'paper') return { ...a };
        const obj = store.liveBundle.paper && store.liveBundle.paper[a.id];
        if (!obj) return { ...a };
        const delta = liveDeltaUpnl(obj, prices);
        const eq = (Number(obj.summary.equity) || 0) + delta;
        const ini = Number(obj.summary.initial) || 1;
        return {
          ...a,
          equity: round4(eq),
          equity_live: round4(eq),
          ret_pct: round4(((eq / ini) - 1) * 100),
        };
      });
    },

    async getSummary(acct) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      const isPaper = obj.summary.kind === 'paper';
      if (isPaper && !Object.keys(store.tickers).length) {
        await refreshTickers(true, true).catch(() => {});
      }
      const prices = isPaper ? getLivePriceMap() : {};
      const delta = isPaper ? liveDeltaUpnl(obj, prices) : 0;
      const baseEq = Number(obj.summary.equity) || 0;
      const eqLive = baseEq + delta;
      const ini = Number(obj.summary.initial) || 1;
      const { pos, eq } = computePositionsList(obj, prices);
      const ps = computePosSummary(pos, eq);
      const s = {
        ...obj.summary,
        upnl_live: round4(delta),
        equity_live: round4(eqLive),
        ret_pct: isPaper ? round4(((eqLive / ini) - 1) * 100) : obj.summary.ret_pct,
        unrealized_pnl: isPaper ? round4((Number(obj.summary.unrealized_pnl) || 0) + delta) : obj.summary.unrealized_pnl,
        pos_summary: ps,
        open_summary: ps,
      };
      if (isPaper && pos.length) s.cur_gross_lev = ps.gross_lev;
      return s;
    },

    async getEquity(acct) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      const out = (obj.equity_series || []).slice();
      if (obj.summary.kind === 'paper' && out.length) {
        const prices = getLivePriceMap();
        const delta = liveDeltaUpnl(obj, prices);
        const last = out[out.length - 1];
        const eq = (Number(obj.summary.equity) || 0) + delta;
        const peak = Math.max(Number(obj.summary.peak || obj.peak || eq), eq);
        const now = Math.floor(Date.now() / 1000);
        let btcVal = last.btc;
        const btcPx = prices.BTCUSDT;
        const btcMark = obj.ledger_marks && obj.ledger_marks.BTCUSDT;
        if (Number.isFinite(btcPx) && Number.isFinite(btcMark) && btcMark > 0 && Number.isFinite(last.btc) && last.btc > 0) {
          btcVal = round4(last.btc * (btcPx / btcMark));
        }
        out.push({
          t: now,
          equity: round4(eq),
          dd_pct: peak > 0 ? round4(((eq / peak) - 1) * 100) : 0,
          gross_lev: last.gross_lev,
          net_exp: last.net_exp,
          btc: btcVal,
          live: true,
        });
      }
      return out;
    },

    async getTrades(acct, filters = {}) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      const prices = obj.summary.kind === 'paper' ? getLivePriceMap() : {};
      let trs = obj.trades || [];
      const sym = filters.symbol ? String(filters.symbol).toUpperCase() : '';
      const side = filters.side ? String(filters.side).toUpperCase() : '';
      const status = filters.status ? String(filters.status).toUpperCase() : '';
      const search = filters.search ? String(filters.search).toUpperCase() : '';
      const frm = filters.from ? Number(filters.from) : null;
      const to = filters.to ? Number(filters.to) : null;

      if (sym || side || status || search || frm || to) {
        trs = trs.filter((t) => {
          if (sym && t.symbol !== sym) return false;
          if (side && side !== 'ALL' && t.side !== side) return false;
          if (status && status !== 'ALL' && t.status !== status) return false;
          if (search && !t.symbol.includes(search) && !String(t.id).toUpperCase().includes(search)) return false;
          if (frm && (t.close_t || t.open_t) < frm) return false;
          if (to && t.open_t > to) return false;
          return true;
        });
      }

      const sort = filters.sort || 'open_t';
      const sorted = trs.map((t) => liveAdjustedTrade(obj, t, prices));
      if (sort === 'pnl') sorted.sort((a, b) => (b.pnl_usd || 0) - (a.pnl_usd || 0));
      else if (sort === 'close_t') sorted.sort((a, b) => (b.close_t || 1e13) - (a.close_t || 1e13));
      else sorted.sort((a, b) => (b.open_t - a.open_t) || (b.symbol < a.symbol ? -1 : 1));

      const lim = filters.limit ? Math.max(1, Number(filters.limit)) : (obj.summary.kind === 'backtest' && !sym ? 5000 : sorted.length);
      return sorted.slice(0, lim);
    },

    async getTradeDetail(acct, id) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      const tr = obj._byId && obj._byId[id];
      if (!tr) throw new Error(`Neznámý obchod ${id}`);
      const prices = obj.summary.kind === 'paper' ? getLivePriceMap() : {};
      const d = { ...liveAdjustedTrade(obj, tr, prices) };
      if (!Array.isArray(d.fills) && obj.summary.kind === 'backtest') {
        try {
          const fmap = await ensureBacktestFills(obj.id || acct);
          d.fills = fmap[id] || [];
        } catch (_) {
          d.fills = [];
        }
      }
      const same = (obj.trades || []).filter((t) => t.symbol === tr.symbol);
      const idx = same.findIndex((t) => t.id === tr.id);
      d.prev_same_symbol = idx > 0 ? same[idx - 1].id : null;
      d.next_same_symbol = idx >= 0 && idx + 1 < same.length ? same[idx + 1].id : null;
      return d;
    },

    async getPositions(acct) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      const prices = obj.summary.kind === 'paper' ? getLivePriceMap() : {};
      return computePositionsList(obj, prices).pos;
    },

    async getOrders(acct, symbol = '', limit = 500) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      const sym = symbol ? symbol.toUpperCase() : '';
      let rows = obj.orders || [];
      if (!rows.length && obj.summary.kind === 'backtest') {
        try {
          const fmap = await ensureBacktestFills(obj.id || acct);
          const synth = [];
          for (const tr of obj.trades || []) {
            if (sym && tr.symbol !== sym) continue;
            const fs = fmap[tr.id] || [];
            for (const f of fs) {
              synth.push({
                t: f.t,
                bar_t: f.t - 21600,
                symbol: tr.symbol,
                side: f.side,
                qty: f.qty,
                qty_delta: f.side === 'BUY' ? f.qty : -f.qty,
                price: f.price,
                mid: f.mid,
                notional: f.notional,
                fee: f.fee,
                slip_usd: f.slip_usd,
                reason: f.reason,
                action: f.action,
                trade_id: tr.id,
              });
            }
          }
          synth.sort((a, b) => (b.t - a.t) || (b.symbol < a.symbol ? -1 : 1));
          return synth.slice(0, limit || 500);
        } catch (_) {
          return [];
        }
      }
      if (sym) rows = rows.filter((r) => r.symbol === sym);
      return rows.slice(0, limit || 500);
    },

    async getRebalances(acct) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      const rows = (obj.rebalances || []).slice().reverse();
      return obj.summary.kind === 'paper' ? rows : rows.slice(0, 2000);
    },

    async getShield(acct) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      return (obj.shield || []).slice().reverse();
    },

    async getSymbols(acct) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      const tk = store.tickers;
      const prices = obj.summary.kind === 'paper' ? getLivePriceMap() : {};
      const agg = Object.create(null);
      for (const rawTr of obj.trades || []) {
        const t = liveAdjustedTrade(obj, rawTr, prices);
        let a = agg[t.symbol];
        if (!a) {
          a = {
            symbol: t.symbol,
            n_trades: 0,
            pnl_usd: 0,
            wins: 0,
            losses: 0,
            open_side: null,
            open_notional: 0,
            open_trade_id: null,
          };
          agg[t.symbol] = a;
        }
        a.n_trades += 1;
        a.pnl_usd += Number(t.pnl_usd) || 0;
        if (t.status !== 'OPEN') {
          if ((Number(t.pnl_usd) || 0) > 0) a.wins += 1;
          else a.losses += 1;
        } else {
          a.open_side = t.side;
          const px = (tk[t.symbol] && tk[t.symbol].p) || t.last_price || t.avg_entry;
          const qAbs = Math.abs(Number(t.qty_open ?? t.qty ?? 0)) || 0;
          a.open_notional = round4(qAbs * px);
          a.open_trade_id = t.id;
        }
      }
      const out = Object.values(agg).map((a) => {
        const x = tk[a.symbol] || {};
        return {
          ...a,
          pnl_usd: round4(a.pnl_usd),
          last: Number.isFinite(x.p) ? x.p : null,
          chg24_pct: Number.isFinite(x.chg24_pct) ? x.chg24_pct : null,
        };
      });
      out.sort((a, b) => Math.abs(b.pnl_usd) - Math.abs(a.pnl_usd));
      if (!agg.BTCUSDT) {
        const x = tk.BTCUSDT || {};
        out.push({
          symbol: 'BTCUSDT',
          n_trades: 0,
          pnl_usd: 0,
          wins: 0,
          losses: 0,
          open_side: null,
          open_notional: 0,
          open_trade_id: null,
          last: Number.isFinite(x.p) ? x.p : null,
          chg24_pct: Number.isFinite(x.chg24_pct) ? x.chg24_pct : null,
        });
      }
      return out;
    },

    async getCandles(symbol, tf = '6h', from = null, to = null, limit = 1000) {
      const sym = String(symbol || 'BTCUSDT').toUpperCase();
      const mapTf = {
        '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1h',
        '4h': '4h', '6h': '6h', '1d': '1d', '1D': '1d', '1w': '1w', '1W': '1w',
      };
      const interval = mapTf[tf] || '6h';
      const lim = Math.min(1500, Math.max(10, Number(limit) || 1000));
      const sp = new URLSearchParams({ symbol: sym, interval, limit: String(lim) });
      if (from != null && Number.isFinite(Number(from))) sp.set('startTime', String(Math.floor(Number(from) * 1000)));
      if (to != null && Number.isFinite(Number(to))) sp.set('endTime', String(Math.floor(Number(to) * 1000)));

      const res = await fetch(`${FAPI_BASE}/fapi/v1/klines?${sp.toString()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`Binance klines HTTP ${res.status}`);
      const rows = await res.json();
      if (!Array.isArray(rows)) return [];
      const out = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const time = Math.floor(Number(r[0]) / 1000);
        const open = Number(r[1]), high = Number(r[2]), low = Number(r[3]), close = Number(r[4]), volume = Number(r[5]);
        if (Number.isFinite(time) && Number.isFinite(close)) {
          out.push({ time, open, high, low, close, volume });
        }
      }
      return out;
    },

    async getCalendar(acct, month) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      const prices = obj.summary.kind === 'paper' ? getLivePriceMap() : {};
      const daysMap = getAdjustedDaysMap(obj, prices);
      const months = obj.months && obj.months.length
        ? obj.months.slice()
        : Array.from(new Set(Object.keys(daysMap).map((k) => k.slice(0, 7)))).sort();
      const selMonth = month || (months.length ? months[months.length - 1] : pragueDateStr(Math.floor(Date.now() / 1000)).slice(0, 7));
      const sel = Object.keys(daysMap).sort().filter((k) => k.startsWith(selMonth)).map((k) => daysMap[k]);

      const weeks = Object.create(null);
      for (const x of sel) {
        const ws = mondayOfDate(x.date);
        let w = weeks[ws];
        if (!w) {
          w = {
            week_start: ws,
            pnl_usd: 0,
            start_equity: x.start_equity,
            days: 0,
            wins: 0,
            losses: 0,
            n_trades: 0,
            opened: 0,
            closed: 0,
            n_fills: 0,
            fill_wins: 0,
            fill_losses: 0,
          };
          weeks[ws] = w;
        }
        w.pnl_usd += Number(x.pnl_usd) || 0;
        w.days += 1;
        w.n_trades += Number(x.n_trades) || 0;
        w.opened += Number(x.opened) || 0;
        w.closed += Number(x.closed) || 0;
        w.wins += Number(x.wins) || 0;
        w.losses += Number(x.losses) || 0;
        w.n_fills += Number(x.n_fills) || 0;
        w.fill_wins += Number(x.fill_wins) || 0;
        w.fill_losses += Number(x.fill_losses) || 0;
      }
      const pctBase = obj.summary.pct_base || 'start_equity';
      const ini = Number(obj.summary.initial) || 1;
      for (const w of Object.values(weeks)) {
        const b = pctBase === 'initial' ? ini : w.start_equity;
        w.pnl_pct = b ? round4((w.pnl_usd / b) * 100) : 0;
        w.pnl_usd = round4(w.pnl_usd);
      }

      const startEq = sel.length ? sel[0].start_equity : null;
      const endEq = sel.length ? sel[sel.length - 1].equity : null;
      const pnl = sel.reduce((acc, x) => acc + (Number(x.pnl_usd) || 0), 0);
      const green = sel.filter((x) => (Number(x.pnl_usd) || 0) > 0).length;
      const red = sel.filter((x) => (Number(x.pnl_usd) || 0) < 0).length;
      const mb = pctBase === 'initial' ? ini : startEq;
      const best = sel.length ? sel.reduce((a, b) => (b.pnl_usd > a.pnl_usd ? b : a), sel[0]).date : null;
      const worst = sel.length ? sel.reduce((a, b) => (b.pnl_usd < a.pnl_usd ? b : a), sel[0]).date : null;

      return {
        acct: obj.summary.acct || obj.id,
        month: selMonth,
        pnl_usd: round4(pnl),
        opened: sel.reduce((a, x) => a + (Number(x.opened) || 0), 0),
        closed: sel.reduce((a, x) => a + (Number(x.closed) || 0), 0),
        in_range: months.includes(selMonth),
        pnl_pct: mb ? round4((pnl / mb) * 100) : 0,
        pct_base: pctBase,
        start_equity: startEq,
        end_equity: endEq,
        green_days: green,
        red_days: red,
        best_day: best,
        worst_day: worst,
        days: sel,
        weeks: Object.keys(weeks).sort().map((k) => weeks[k]),
        months_available: months,
      };
    },

    async getCalendarYear(acct, year) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      const prices = obj.summary.kind === 'paper' ? getLivePriceMap() : {};
      const daysMap = getAdjustedDaysMap(obj, prices);
      const keys = Object.keys(daysMap).sort();
      const years = Array.from(new Set(keys.map((k) => k.slice(0, 4)))).sort();
      const selYear = year || (years.length ? years[years.length - 1] : String(new Date().getFullYear()));
      const months = Object.create(null);
      for (const k of keys) {
        if (!k.startsWith(selYear)) continue;
        const x = daysMap[k];
        const mk = k.slice(0, 7);
        let m = months[mk];
        if (!m) {
          m = {
            month: mk,
            pnl_usd: 0,
            start_equity: x.start_equity,
            win_days: 0,
            loss_days: 0,
            n_trades: 0,
            wins: 0,
            losses: 0,
            opened: 0,
            closed: 0,
          };
          months[mk] = m;
        }
        m.opened += Number(x.opened) || 0;
        m.closed += Number(x.closed) || 0;
        m.pnl_usd += Number(x.pnl_usd) || 0;
        if ((Number(x.pnl_usd) || 0) > 0) m.win_days += 1;
        if ((Number(x.pnl_usd) || 0) < 0) m.loss_days += 1;
        m.n_trades += Number(x.n_trades) || 0;
        m.wins += Number(x.wins) || 0;
        m.losses += Number(x.losses) || 0;
      }
      const pctBase = obj.summary.pct_base || 'start_equity';
      const ini = Number(obj.summary.initial) || 1;
      for (const m of Object.values(months)) {
        const b = pctBase === 'initial' ? ini : m.start_equity;
        m.pnl_pct = b ? round4((m.pnl_usd / b) * 100) : 0;
        m.pnl_usd = round4(m.pnl_usd);
      }
      const mKeys = Object.keys(months).sort();
      const tot = mKeys.reduce((a, k) => a + months[k].pnl_usd, 0);
      const first = pctBase === 'initial' ? ini : (mKeys.length ? months[mKeys[0]].start_equity : null);
      return {
        acct: obj.summary.acct || obj.id,
        year: selYear,
        years_available: years,
        pnl_usd: round4(tot),
        pnl_pct: first ? round4((tot / first) * 100) : 0,
        months: mKeys.map((k) => months[k]),
      };
    },

    async getDayDetail(acct, date) {
      await ensureUnlocked();
      const obj = await getAccountObj(acct);
      const prices = obj.summary.kind === 'paper' ? getLivePriceMap() : {};
      const daysMap = getAdjustedDaysMap(obj, prices);
      const x = daysMap[date] || { date, pnl_usd: 0, pnl_pct: 0 };

      const closed = [];
      const opened = [];
      const dayFills = [];
      let nAdds = 0, nReduces = 0, fillWins = 0, fillLosses = 0, fillRealized = 0;

      for (const rawTr of obj.trades || []) {
        const tr = liveAdjustedTrade(obj, rawTr, prices);
        if (tr.close_t && pragueDateStr(tr.close_t) === date) closed.push(tr);
        if (tr.open_t && pragueDateStr(tr.open_t) === date) opened.push(tr);
        if (Array.isArray(tr.fills)) {
          for (const f of tr.fills) {
            if (pragueDateStr(f.t) !== date) continue;
            const act = f.action || '';
            const rp = Number(f.realized_pnl) || 0;
            if (act === 'OPEN' || act === 'ADD') nAdds++;
            else if (act === 'REDUCE' || act === 'CLOSE') nReduces++;
            if (Math.abs(rp) > 1e-6) {
              fillRealized += rp;
              if (rp > 0) fillWins++;
              else fillLosses++;
            }
            dayFills.push({
              t: f.t,
              symbol: tr.symbol,
              trade_id: tr.id,
              side: f.side,
              action: act,
              qty: f.qty,
              price: f.price,
              notional: f.notional,
              fee: f.fee,
              realized_pnl: round4(rp),
              reason: f.reason || '',
            });
          }
        }
      }
      closed.sort((a, b) => (b.pnl_usd || 0) - (a.pnl_usd || 0));
      dayFills.sort((a, b) => b.t - a.t);

      const symMap = Object.create(null);
      for (const t of closed) symMap[t.symbol] = (symMap[t.symbol] || 0) + (Number(t.pnl_usd) || 0);
      const reb = (obj.rebalances || []).filter((r) => pragueDateStr(r.t) === date);
      const sh = (obj.shield || []).filter((s) => pragueDateStr(s.t) === date);
      const pts = (obj.equity_series || []).filter((p) => pragueDateStr(p.t) === date).map((p) => ({ t: p.t, equity: p.equity }));
      const preFills = obj.day_fills && Array.isArray(obj.day_fills[date]) ? obj.day_fills[date] : null;
      const finalFills = preFills || dayFills.slice(0, 200);

      return {
        ...x,
        closed: closed.slice(0, 500),
        opened: opened.slice(0, 500),
        day_fills: finalFills,
        n_fills: Number(x.n_fills) || finalFills.length,
        fill_wins: Number(x.fill_wins) || fillWins,
        fill_losses: Number(x.fill_losses) || fillLosses,
        fill_realized_usd: Number(x.fill_realized_usd) || round4(fillRealized),
        n_closed: closed.length,
        n_opened: opened.length,
        rebalances: reb,
        shield: sh,
        equity_points: pts,
        symbols: Object.entries(symMap)
          .sort((a, b) => b[1] - a[1])
          .map(([symbol, pnl_usd]) => ({ symbol, pnl_usd: round4(pnl_usd) })),
      };
    },

    async getDrawings(symbol) {
      try {
        const raw = localStorage.getItem(LS_DRAW_PREFIX + symbol);
        return raw ? JSON.parse(raw) : [];
      } catch (_) {
        return [];
      }
    },

    async saveDrawings(symbol, drawings) {
      try {
        localStorage.setItem(LS_DRAW_PREFIX + symbol, JSON.stringify(drawings));
      } catch (_) {}
    },

    async getPrefs() {
      try {
        const raw = localStorage.getItem(LS_PREFS_KEY);
        return raw ? JSON.parse(raw) : {};
      } catch (_) {
        return {};
      }
    },

    async savePrefs(patch) {
      try {
        const raw = localStorage.getItem(LS_PREFS_KEY);
        const merged = { ...(raw ? JSON.parse(raw) : {}), ...patch };
        localStorage.setItem(LS_PREFS_KEY, JSON.stringify(merged));
      } catch (_) {}
    },

    connectStream({ symbol, tf, acct, onTick, onKline, onAccount, onPaperUpdate, onStatus }) {
      let closed = false;
      let tickTimer = null;
      let metaTimer = null;
      let klineTickCount = 0;

      const pollPricesAndKline = async () => {
        if (closed) return;
        try {
          const tk = await refreshTickers(true);
          if (closed) return;
          if (onStatus) onStatus('live');
          const numPrices = {};
          for (const [s, x] of Object.entries(tk)) {
            if (x && Number.isFinite(x.p)) numPrices[s] = x.p;
          }
          if (onTick && Object.keys(tk).length) onTick(tk);

          if (onAccount && store.liveBundle && !isBacktestId(acct)) {
            const obj = await getAccountObj(acct);
            const delta = liveDeltaUpnl(obj, numPrices);
            const eqLive = (Number(obj.summary.equity) || 0) + delta;
            const ini = Number(obj.summary.initial) || 1;
            const { pos, eq } = computePositionsList(obj, numPrices);
            const ps = computePosSummary(pos, eq);
            onAccount({
              type: 'account',
              acct,
              equity_live: round4(eqLive),
              ret_pct: round4(((eqLive / ini) - 1) * 100),
              upnl_live: round4(delta),
              pos_summary: ps,
            });
          }

          if (onKline && symbol && tf && (klineTickCount % 2 === 0)) {
            const bars = await Api.getCandles(symbol, tf, null, null, 2);
            if (!closed && bars && bars.length) {
              onKline({ type: 'kline', symbol, tf, bar: bars[bars.length - 1] });
            }
          }
          klineTickCount++;
        } catch (_) {
          if (!closed && onStatus) onStatus('offline');
        }
        if (!closed) tickTimer = setTimeout(pollPricesAndKline, 2500);
      };

      const pollMeta = async () => {
        if (closed) return;
        try {
          const res = await fetch(`data/meta.json?t=${Date.now()}`, { cache: 'no-store' });
          if (res.ok) {
            const meta = await res.json();
            if (meta && Number.isFinite(meta.v) && meta.v > store.metaVersion && store.passphrase) {
              await loadLiveBundle(store.passphrase, true);
              if (!closed && onPaperUpdate) onPaperUpdate({ type: 'paper_update', v: meta.v });
            }
          }
        } catch (_) {}
        if (!closed) metaTimer = setTimeout(pollMeta, 60000);
      };

      pollPricesAndKline();
      metaTimer = setTimeout(pollMeta, 60000);

      return {
        close() {
          closed = true;
          clearTimeout(tickTimer);
          clearTimeout(metaTimer);
        },
      };
    },
  };

  window.ApexApi = Api;
})();
