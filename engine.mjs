// BTC Pusula bulut motoru: her saat GitHub Actions tarafından çalıştırılır.
// state.json okur, yeni saatleri işler, sanal işlem yapar, bildirim gönderir, state.json yazar.
import fs from 'node:fs';
import { runMarket } from './market.mjs';

const H = 3600000, SYM = 'BTCTRY', FILE = 'state.json';
const CFG = {
  cap: +(process.env.CAP || 10000),
  risk: process.env.RISK || 'd',
  ex: process.env.EX || 'midas',
  topic: process.env.NTFY_TOPIC || '',
  page: process.env.PAGE_URL || ''
};
const EX = [
  { id: 'midas', n: 'Midas Kripto', mk: .15, tk: .15 },
  { id: 'binance', n: 'Binance TR', mk: .10, tk: .20 },
  { id: 'okx', n: 'OKX TR', mk: .10, tk: .22 },
  { id: 'btcturk', n: 'BtcTurk', mk: .12, tk: .24 },
  { id: 'paribu', n: 'Paribu', mk: .12, tk: .28 },
  { id: 'garanti', n: 'Garanti BBVA Kripto', mk: .20, tk: .20 }
];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const trH = t => (new Date(t).getUTCHours() + 3) % 24;
const nf = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 0 });
const tl = v => nf.format(v) + ' TL';
const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------- veri kaynakları ---------- */
async function getJSON(url, ms = 15000) {
  const ac = new AbortController(), tm = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { signal: ac.signal, headers: { 'user-agent': 'btc-pusula' } });
    if (!r.ok) throw new Error(url.split('?')[0] + ' -> HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(tm) }
}
async function getText(url, ms = 15000) {
  const ac = new AbortController(), tm = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { signal: ac.signal, headers: { 'user-agent': 'btc-pusula' } });
    if (!r.ok) throw new Error(url.split('?')[0] + ' -> HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(tm) }
}
// Binance TR: "type 1" sembollerin piyasa verisi api.binance.me üzerinden gelir (Binance ana defteri).
const BN = [
  { h: 'https://api.binance.me', pre: ['/api/v3', '/api/v1'] },
  { h: 'https://data-api.binance.vision', pre: ['/api/v3'] },
  { h: 'https://api.binance.com', pre: ['/api/v3'] }
];
let bnOk = null;
async function bnGet(path) {
  const list = bnOk ? [bnOk, ...BN.flatMap(b => b.pre.map(pre => ({ h: b.h, pre })))] : BN.flatMap(b => b.pre.map(pre => ({ h: b.h, pre })));
  let err;
  for (const x of list) {
    try {
      let d = await getJSON(x.h + x.pre + path);
      if (d && !Array.isArray(d) && d.data !== undefined && (d.code === 0 || d.code === undefined || d.code === '0')) d = d.data;
      if (d && d.code && d.msg && !d.bids && !Array.isArray(d)) throw new Error('hata: ' + d.msg);
      bnOk = x; return d;
    } catch (e) { err = e }
  }
  throw err || new Error('binance yok');
}
let bnType = null;
const bnName = () => (bnOk && bnOk.h.includes('binance.me')) || bnType === 1 ? 'Binance TR' : (process.env.BN_LABEL || 'Binance TR');
async function checkBnType() {
  try {
    const d = await getJSON('https://www.binance.tr/open/v1/common/symbols');
    const list = (d && d.data && (d.data.list || d.data)) || [];
    const x = Array.isArray(list) ? list.find(z => z.symbol === 'BTC_TRY') : null;
    bnType = x ? +x.type : null;
    log('Binance TR BTC_TRY tipi:', bnType, x ? JSON.stringify(x).slice(0, 200) : 'bulunamadı');
  } catch (e) { log('Binance TR sembol listesi alınamadı:', e.message) }
}
const SOURCES = {
  async binance(start) {
    const out = []; let s = start;
    for (let pg = 0; pg < 5; pg++) {
      const d = await bnGet(`/klines?symbol=${SYM}&interval=1h&limit=1000&startTime=${s}`);
      if (!Array.isArray(d)) throw new Error('beklenmeyen yanıt');
      for (const k of d) out.push({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7] || 0, n: +k[8] || 0, tb: +k[9] || 0 });
      if (d.length < 1000) break;
      s = +d[d.length - 1][0] + H; if (s > Date.now()) break;
    }
    if (!out.length) throw new Error('binance boş');
    return out;
  },
  async btcturk(start) {
    const out = [];
    for (let s = start; s < Date.now(); s += 1000 * H) {
      const e = Math.min(Date.now(), s + 1000 * H);
      const d = await getJSON(`https://graph-api.btcturk.com/v1/klines/history?symbol=BTCTRY&resolution=60&from=${Math.floor(s / 1000)}&to=${Math.floor(e / 1000)}`);
      if (!d || !Array.isArray(d.t)) throw new Error('btcturk beklenmeyen yanıt');
      for (let i = 0; i < d.t.length; i++) out.push({ t: +d.t[i] * 1000, o: +d.o[i], h: +d.h[i], l: +d.l[i], c: +d.c[i], v: +(d.v ? d.v[i] : 0) || 0 });
    }
    const m = new Map(out.filter(k => k.t % H === 0 && k.c > 0).map(k => [k.t, k]));
    const a = [...m.values()].sort((x, y) => x.t - y.t);
    if (!a.length) throw new Error('btcturk boş');
    return a;
  },
  async coingecko(start) {
    const days = clamp(Math.ceil((Date.now() - start) / 864e5) + 1, 2, 90);
    const d = await getJSON(`https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=try&days=${days}`);
    const m = new Map();
    for (const [ts, p] of d.prices) { const t = Math.floor(ts / H) * H, b = m.get(t); if (!b) m.set(t, { t, o: p, h: p, l: p, c: p, v: 0 }); else { b.h = Math.max(b.h, p); b.l = Math.min(b.l, p); b.c = p } }
    const a = [...m.values()].sort((x, y) => x.t - y.t);
    for (let i = 1; i < a.length; i++) if (a[i].o === a[i].c) a[i].o = a[i - 1].c;
    return a.filter(x => x.t >= start);
  }
};
const SRC_NAMES = { binance: 'Binance TR', btcturk: 'BtcTurk', coingecko: 'CoinGecko' };
async function klines(start, prefer) {
  const order = [prefer, 'binance', 'btcturk', 'coingecko'].filter((v, i, a) => v && a.indexOf(v) === i);
  for (const id of order) {
    try { const r = await SOURCES[id](start); if (r.length) return { K: r.filter(k => k.t >= start), src: id } }
    catch (e) { log('kaynak hatası', id, e.message) }
  }
  throw new Error('Hiçbir veri kaynağına ulaşılamadı');
}

/* ---------- göstergeler ve model ---------- */
function ind(K) {
  const n = K.length, c = K.map(k => k.c);
  const ema = p => { const a = new Array(n), q = 2 / (p + 1); let e = c[0]; for (let i = 0; i < n; i++) { e = i ? c[i] * q + e * (1 - q) : c[0]; a[i] = e } return a };
  const rsi = new Array(n).fill(50); let ag = 0, al = 0;
  for (let i = 1; i < n; i++) {
    const d = c[i] - c[i - 1], g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
    if (i <= 14) { ag += g / 14; al += l / 14 } else { ag = (ag * 13 + g) / 14; al = (al * 13 + l) / 14 }
    if (i >= 14) rsi[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return { c, e12: ema(12), e26: ema(26), e50: ema(50), rsi };
}
function feats(K, I, i) {
  const c = I.c, th = Math.tanh; let mu = 0; const lr = [];
  for (let j = i - 23; j <= i; j++) { const r = Math.log(c[j] / c[j - 1]); lr.push(r); mu += r / 24 }
  let s = 0; for (const r of lr) s += (r - mu) ** 2; s = Math.max(Math.sqrt(s / 24), 1e-4);
  const r = k => Math.log(c[i] / c[i - k]);
  let sm = 0; for (let j = i - 19; j <= i; j++) sm += c[j]; sm /= 20;
  let sd = 0; for (let j = i - 19; j <= i; j++) sd += (c[j] - sm) ** 2; sd = Math.sqrt(sd / 20) || 1;
  let vs = 0; for (let j = i - 24; j < i; j++) vs += K[j].v; const va = vs / 24;
  const vf = va > 0 && K[i].v > 0 ? th(Math.log(K[i].v / va)) * Math.sign(K[i].c - K[i].o) : 0;
  let hi = -Infinity, lo = Infinity; for (let j = i - 23; j <= i; j++) { hi = Math.max(hi, K[j].h); lo = Math.min(lo, K[j].l) }
  const ang = 2 * Math.PI * trH(K[i].t + H) / 24;
  // TL piyasası: alıcı baskısı (taker alım payı) ve işlem sayısı patlaması
  const bp1 = K[i].v > 0 && K[i].tb > 0 ? th(3 * (2 * K[i].tb / K[i].v - 1)) : 0;
  let tv = 0, tt = 0, nn = 0; for (let j = i - 23; j <= i; j++) { tv += K[j].v; tt += K[j].tb || 0; nn += K[j].n || 0 }
  const bp24 = tv > 0 && tt > 0 ? th(6 * (2 * tt / tv - 1)) : 0;
  const ns = nn > 0 && K[i].n > 0 ? th(Math.log(K[i].n / (nn / 24))) : 0;
  return [th(r(1) / s), th(r(4) / (s * 2)), th(r(24) / (s * 4.9)), th(r(72) / (s * 8.5)),
    th(((I.e12[i] - I.e26[i]) / c[i]) / (s * 2)), th(((c[i] - I.e50[i]) / c[i]) / (s * 5)),
    (I.rsi[i] - 50) / 50, clamp((c[i] - sm) / (2 * sd), -1, 1), vf,
    hi > lo ? ((c[i] - lo) / (hi - lo)) * 2 - 1 : 0, bp1, bp24, ns, Math.sin(ang) * .5, Math.cos(ang) * .5];
}
const sig = z => 1 / (1 + Math.exp(-z));
function predict(m, x) { let z = m.b; for (let k = 0; k < x.length; k++) z += m.w[k] * x[k]; return sig(z) }
function learn(m, x, y, sc = 1) {
  const g = y - predict(m, x), lr = sc * Math.max(.008, .04 / Math.sqrt(1 + m.n / 400));
  for (let k = 0; k < x.length; k++) m.w[k] += lr * (g * x[k] - .004 / sc * m.w[k]);
  m.b += lr * .2 * g; m.n++;
}

/* ---------- sanal kasa ---------- */
let S;
const maxA = () => ({ t: .25, d: .5, c: 1 })[S.set.risk] || .5;
const exOf = id => EX.find(e => e.id === id) || EX[0];
const newPort = (cap, t, p) => ({ cap, t0: t, p0: p, tl: cap, btc: 0, fees: 0, n: 0, tr: [] });
function accOf(arr, n) { const a = arr.slice(-n); if (!a.length) return null; let h = 0; for (const q of a) if ((q[1] >= .5) === (q[2] === 1)) h++; return h / a.length }
const acc = n => accOf(S.preds, n), acc24 = n => accOf(S.preds24, n);
const BUY = .55, SELL = .47, GATE = .52;
const gateOk = () => { const a = acc24(500); return S.preds24.length >= 200 && a != null && a >= GATE };
function tgtOf(p, cur) { const m = maxA(); if (p >= BUY && gateOk()) return Math.max(cur, clamp((p - BUY) / .07, .3, 1) * m); if (p <= SELL) return 0; return cur }
const COOL = 30 * 60000; // iki işlem arası en az 30 dk
function decide(P, p, price, t) {
  const val = P.tl + P.btc * price; if (val <= 0) return;
  if (P.tr.length && t - P.tr[P.tr.length - 1][0] < COOL) return;
  const cur = P.btc * price / val, tg = tgtOf(p, cur), f = exOf(S.set.ex).tk / 100;
  if (tg === 0 && P.btc * price > 1) { const b = P.btc, g = b * price, fe = g * f; P.btc = 0; P.tl += g - fe; P.fees += fe; P.tr.push([t, 0, price, g, +p.toFixed(4)]) }
  else if (tg - cur >= .3 * maxA()) { const a = Math.min((tg - cur) * val, P.tl); if (a < 10) return; const fe = a * f; P.tl -= a; P.btc += (a - fe) / price; P.fees += fe; P.tr.push([t, 1, price, a, +p.toFixed(4)]) }
  else return;
  P.n++; if (P.tr.length > 200) P.tr.shift();
}
function fresh() {
  const nm = () => ({ w: new Array(15).fill(0), b: 0, n: 0 });
  return { v: 3, m: nm(), m24: nm(), pend: null, q24: [], last: 0, preds: [], preds24: [], curve: [], tot: 0, hit: 0, tot24: 0, hit24: 0,
    hr: { n: new Array(24).fill(0), s: new Array(24).fill(0), u: new Array(24).fill(0) },
    live: null, bt: null, bts: null, lastRes: null, set: { cap: CFG.cap, risk: CFG.risk, ex: CFG.ex } };
}
function proc(K) {
  if (K.length < 81) return 0;
  const I = ind(K), now = Date.now(); let n = 0;
  for (let i = 80; i < K.length; i++) {
    const k = K[i];
    if (k.t <= S.last) continue;
    if (k.t + H > now - 5000) break;
    const hr = trH(k.t), ret = k.c / k.o - 1; S.hr.n[hr]++; S.hr.s[hr] += ret; if (ret > 0) S.hr.u[hr]++;
    const pv = K[i - 1];
    if (S.pend && S.pend.t === pv.t && k.c !== pv.c) {
      const y = k.c > pv.c ? 1 : 0, hit = (S.pend.p >= .5) === (y === 1), r = (k.c / pv.c - 1) * 100;
      S.tot++; if (hit) S.hit++;
      S.preds.push([k.t, +S.pend.p.toFixed(4), y, +r.toFixed(3)]); if (S.preds.length > 800) S.preds.shift();
      learn(S.m, S.pend.x, y, .5);
      if (S.tot % 12 === 0 && S.preds.length >= 60) { S.curve.push([k.t, +acc(200).toFixed(4), S.preds24.length >= 60 ? +acc24(500).toFixed(4) : null]); if (S.curve.length > 500) S.curve.shift() }
      S.lastRes = { t: k.t, p: S.pend.p, y, r, hit };
    }
    while (S.q24.length && S.q24[0].t <= k.t - 24 * H) {
      const e = S.q24.shift();
      if (e.t === k.t - 24 * H && k.c !== e.c) {
        const y = k.c > e.c ? 1 : 0; S.tot24++; if ((e.p >= .5) === (y === 1)) S.hit24++;
        S.preds24.push([k.t, e.p, y, +((k.c / e.c - 1) * 100).toFixed(3)]); if (S.preds24.length > 800) S.preds24.shift();
        learn(S.m24, e.x, y, .12);
      }
    }
    const x = feats(K, I, i), p = predict(S.m, x), p24 = predict(S.m24, x);
    S.pend = { t: k.t, p, p24, x: x.map(v => +v.toFixed(5)), c: k.c };
    S.q24.push({ t: k.t, p: +p24.toFixed(4), x: x.map(v => +v.toFixed(5)), c: k.c });
    let P = S.live;
    if (!P && S.tot24 >= 300) { if (!S.bt) S.bt = newPort(S.set.cap, k.t + H, k.c); P = S.bt }
    if (P) decide(P, p24, k.c, k.t + H);
    S.last = k.t; n++;
  }
  return n;
}

/* ---------- bildirim ---------- */
async function notify(title, message, tags) {
  if (!CFG.topic) return;
  try {
    const r = await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ topic: CFG.topic, title, message, tags, click: CFG.page || undefined }) });
    log('bildirim', title, r.status);
  } catch (e) { log('bildirim hatası', e.message) }
}
function readyNow() {
  const L = S.live, last = S.chart && S.chart.length ? S.chart[S.chart.length - 1][1] : L.p0;
  const val = L.tl + L.btc * last, days = (Date.now() - L.t0) / 864e5;
  return S.tot24 >= 500 && (acc24(500) || 0) >= .53 && days >= 14 && (val / L.cap - 1) > (last / L.p0 - 1);
}

/* ---------- TL piyasası analizi (Binance TR öncelikli, BtcTurk karşılaştırma) ---------- */
const BUCKETS = [[0, 1e4, 'Küçük (10 bin TL altı)'], [1e4, 1e5, 'Orta (10-100 bin TL)'], [1e5, 5e5, 'Büyük (100-500 bin TL)'], [5e5, Infinity, 'Balina (500 bin TL üstü)']];
function bookStats(bids, asks) {
  const B = bids.map(x => [+x[0], +x[1]]).filter(x => x[0] > 0), A = asks.map(x => [+x[0], +x[1]]).filter(x => x[0] > 0);
  if (!B.length || !A.length) return null;
  const mid = (B[0][0] + A[0][0]) / 2, spread = (A[0][0] - B[0][0]) / mid * 100;
  const within = (L, pct, side) => L.filter(x => side > 0 ? x[0] >= mid * (1 - pct / 100) : x[0] <= mid * (1 + pct / 100)).reduce((a, x) => a + x[0] * x[1], 0);
  const b1 = within(B, 1, 1), a1 = within(A, 1, -1), b05 = within(B, .5, 1), a05 = within(A, .5, -1);
  const wall = L => { let m = null; for (const x of L) if (Math.abs(x[0] / mid - 1) <= .02 && (!m || x[0] * x[1] > m[0] * m[1])) m = x; return m ? { p: m[0], tl: m[0] * m[1], d: (m[0] / mid - 1) * 100 } : null };
  return { mid, bid: B[0][0], ask: A[0][0], spread, b1, a1, b05, a05, imb: (b1 + a1) > 0 ? (b1 - a1) / (b1 + a1) : 0, bw: wall(B), aw: wall(A) };
}
async function bnAgg(T, end = T + H - 1) {
  const out = []; let fromId = null, pages = 0;
  for (; pages < 25; pages++) {
    const q = fromId == null ? `/aggTrades?symbol=${SYM}&startTime=${T}&endTime=${end}&limit=1000` : `/aggTrades?symbol=${SYM}&fromId=${fromId}&limit=1000`;
    const d = await bnGet(q); if (!Array.isArray(d) || !d.length) break;
    let done = false;
    for (const a of d) { if (+a.T > end) { done = true; break } out.push({ tl: +a.p * +a.q, buy: !a.m }) }
    if (done || d.length < 1000) break;
    fromId = +d[d.length - 1].a + 1;
  }
  return { list: out, full: pages < 25 };
}
function flow(list) {
  const b = BUCKETS.map(([lo, hi, n]) => ({ n, bTL: 0, sTL: 0, bN: 0, sN: 0 }));
  let bTL = 0, sTL = 0;
  for (const x of list) {
    const k = BUCKETS.findIndex(([lo, hi]) => x.tl >= lo && x.tl < hi), r = b[k];
    if (x.buy) { r.bTL += x.tl; r.bN++; bTL += x.tl } else { r.sTL += x.tl; r.sN++; sTL += x.tl }
  }
  return { buckets: b, bTL, sTL, n: list.length, bp: (bTL + sTL) > 0 ? bTL / (bTL + sTL) : null };
}
async function tlMarket(K) {
  await checkBnType();
  if (bnType == null && S.tl && S.tl.bnType != null) bnType = S.tl.bnType;
  const M = { at: Date.now(), errs: [], bnType, host: bnOk && bnOk.h };
  const done = K.filter(k => k.t + H <= Date.now() - 5000);
  const last = done[done.length - 1];
  const sum = (a, f) => a.reduce((x, k) => x + f(k), 0);
  const win = h => done.slice(-h);
  // 1) mumlardan: alıcı baskısı, hacim, işlem sayısı
  if (last && last.n > 0) {
    const d24 = win(24), d7 = win(168), prev7 = d7.slice(0, -24);
    const avgQ7 = prev7.length ? sum(prev7, k => k.q) / prev7.length : null;
    const avgN24 = sum(d24, k => k.n) / d24.length;
    M.bn = {
      name: bnName(), t: last.t,
      bp1: last.v > 0 ? last.tb / last.v : null, bp24: sum(d24, k => k.v) > 0 ? sum(d24, k => k.tb) / sum(d24, k => k.v) : null,
      q1: last.q, q24: sum(d24, k => k.q), qx: avgQ7 ? last.q / avgQ7 : null,
      n1: last.n, n24: sum(d24, k => k.n), nx: avgN24 ? last.n / avgN24 : null, avg1: last.n ? last.q / last.n : null,
      bpHist: win(24).map(k => [k.t, k.v > 0 ? +(k.tb / k.v).toFixed(4) : null, Math.round(k.q)])
    };
  } else M.errs.push('Binance mum verisi detay içermiyor');
  // 2) son saatin işlemleri: büyüklüğe göre alım-satım
  if (last) {
    const prev = S.tl && S.tl.bn && S.tl.bn.t === last.t && S.tl.bn.flow ? S.tl.bn : null;
    if (prev) { M.bn = M.bn || { name: bnName(), t: last.t }; M.bn.flow = prev.flow; M.bn.flowFull = prev.flowFull }
    else try { const a = await bnAgg(last.t); if (a.list.length) { M.bn = M.bn || { name: bnName(), t: last.t }; M.bn.flow = flow(a.list); M.bn.flowFull = a.full } }
    catch (e) { M.errs.push('Binance işlem listesi: ' + e.message) }
  }
  try {
    const now = Date.now(), a = await bnAgg(now - 10 * 60000, now);
    if (a.list.length) { M.bn = M.bn || { name: bnName() }; M.bn.flow10 = flow(a.list); M.bn.flow10Full = a.full }
  } catch (e) { M.errs.push('Binance son 10 dk: ' + e.message) }
  // 3) emir defteri
  try { const d = await bnGet(`/depth?symbol=${SYM}&limit=500`); if (d && d.bids) { M.bn = M.bn || { name: bnName() }; M.bn.book = bookStats(d.bids, d.asks) } }
  catch (e) { M.errs.push('Binance emir defteri: ' + e.message) }
  // 4) Türk primi: BTC/TL ile (BTC/USDT x Merkez Bankası dolar kuru) farkı
  try {
    const [bu, ut] = await Promise.all([bnGet('/ticker/price?symbol=BTCUSDT'), bnGet('/ticker/price?symbol=USDTTRY')]);
    const x = await getText('https://www.tcmb.gov.tr/kurlar/today.xml');
    const m = x.match(/CurrencyCode="USD"[\s\S]*?<ForexSelling>([\d.]+)<\/ForexSelling>/);
    const usd = m ? +m[1] : null, btcTry = M.bn && M.bn.book ? M.bn.book.mid : last && last.c;
    if (usd && +bu.price > 0 && btcTry) M.prem = { usd, usdt: +ut.price, btcUsd: +bu.price, btc: (btcTry / (+bu.price * usd) - 1) * 100, usdtP: (+ut.price / usd - 1) * 100 };
  } catch (e) { M.errs.push('Türk primi: ' + e.message) }
  // 5) BtcTurk karşılaştırması
  try {
    const tk = (await getJSON('https://api.btcturk.com/api/v2/ticker?pairSymbol=BTCTRY')).data;
    const t = Array.isArray(tk) ? tk[0] : tk;
    M.bt = { last: +t.last, bid: +t.bid, ask: +t.ask, vol24: +t.volume, q24: +t.volume * (+t.average || +t.last), chg: +t.dailyPercent };
  } catch (e) { M.errs.push('BtcTurk fiyat: ' + e.message) }
  try {
    const ob = (await getJSON('https://api.btcturk.com/api/v2/orderbook?pairSymbol=BTCTRY&limit=100')).data;
    if (ob && ob.bids) { M.bt = M.bt || {}; M.bt.book = bookStats(ob.bids, ob.asks) }
  } catch (e) { M.errs.push('BtcTurk emir defteri: ' + e.message) }
  // geçmiş
  const old = (S.tl && S.tl.hist) || [];
  if (M.bn && M.bn.t && !old.some(h => h.t === M.bn.t)) {
    const f = M.bn.flow, wh = f ? f.buckets[3] : null;
    old.push({ t: M.bn.t, bp: M.bn.bp1 != null ? +M.bn.bp1.toFixed(4) : null, q: Math.round(M.bn.q1 || 0), wb: wh ? Math.round(wh.bTL) : null, ws: wh ? Math.round(wh.sTL) : null, imb: M.bn.book ? +M.bn.book.imb.toFixed(3) : null, prem: M.prem ? +M.prem.btc.toFixed(3) : null });
  }
  M.hist = old.slice(-168);
  if (M.errs.length) log('TL analizi uyarıları:', M.errs.join(' | '));
  log('TL analizi:', JSON.stringify({ bp1: M.bn && M.bn.bp1, flowN: M.bn && M.bn.flow && M.bn.flow.n, f10: M.bn && M.bn.flow10 && [M.bn.flow10.n, +(M.bn.flow10.bp || 0).toFixed(3)], book: !!(M.bn && M.bn.book), prem: M.prem && M.prem.btc, bt: !!M.bt, bn: bnName() }));
  return M;
}

/* ---------- 10 dakikalık ara kontrol ---------- */
// Açık (bitmemiş) saatlik mumu, geçen süreye göre hacmi ölçekleyerek kullanır.
// Öğrenme yalnızca kapanmış saatlerden yapılır; bu kontrol sadece güncel tahmin ve karar içindir.
function nowSnap(K) {
  const open = K[K.length - 1];
  if (!open || open.t + H <= Date.now() - 5000 || open.t !== S.last + H) return null;
  const el = Math.max(5, (Date.now() - open.t) / 60000), f = 60 / el;
  const Kx = K.slice(0, -1).concat([{ ...open, v: open.v * f, q: (open.q || 0) * f, n: (open.n || 0) * f, tb: (open.tb || 0) * f }]);
  if (Kx.length < 81) return null;
  const I = ind(Kx), i = Kx.length - 1, x = feats(Kx, I, i);
  return { t: Date.now(), ct: open.t, p: predict(S.m, x), p24: predict(S.m24, x), x: x.map(v => +v.toFixed(5)), c: open.c, mins: Math.round(el) };
}

/* ---------- ana akış ---------- */
async function main() {
  try { S = JSON.parse(fs.readFileSync(FILE, 'utf8')) } catch { S = null }
  let firstRun = false, Kall = [], before = 0, wasReady = false;
  if (!S || S.v !== 3) {
    firstRun = true; S = fresh();
    const { K, src } = await klines(Date.now() - 3000 * H); Kall = K;
    log('ilk eğitim', K.length, 'saat, kaynak', src);
    proc(K); S.src = src;
    const lc = K.filter(k => k.t <= S.last).pop();
    if (!lc) throw new Error('yetersiz veri');
    if (S.bt) { const b = S.bt, v = b.tl + b.btc * lc.c; S.bts = { days: (S.last + H - b.t0) / 864e5, ret: (v / b.cap - 1) * 100, hold: (lc.c / b.p0 - 1) * 100, n: b.n, fees: b.fees, acc: acc24(800) } }
    S.live = newPort(S.set.cap, S.last + H, lc.c);
    S.chart = K.filter(k => k.t <= S.last).slice(-80).map(k => [k.t, k.c, k.o]);
  } else {
    S.set.risk = CFG.risk; S.set.ex = CFG.ex;
    const { K, src } = await klines(Math.max(S.last - 170 * H, Date.now() - 3000 * H), S.src); Kall = K;
    if (K.length && K[0].t > S.last) S.pend = null;
    before = S.live.n; wasReady = !!S.ready;
    const n = proc(K); S.src = src;
    const m = new Map((S.chart || []).map(q => [q[0], q]));
    for (const k of K) if (k.t <= S.last) m.set(k.t, [k.t, k.c, k.o]);
    S.chart = [...m.values()].sort((a, b) => a[0] - b[0]).slice(-80);
    log('işlenen yeni saat:', n, 'kaynak', src);
  }
  // 10 dakikalık ara kontrol: güncel tahmin + gerekirse sanal işlem
  const snap = nowSnap(Kall); S.now = snap;
  if (snap && S.live) { decide(S.live, snap.p24, snap.c, snap.t); log('ara kontrol:', snap.mins, 'dk, p1', snap.p.toFixed(3), 'p24', snap.p24.toFixed(3)) }
  if (!firstRun) {
    const newTr = S.live.tr.slice(Math.max(0, S.live.tr.length - (S.live.n - before)));
    for (const q of process.env.BTC_NOTIFY === '1' ? newTr.slice(-3) : []) {
      const buy = q[1] === 1, conf = buy ? q[4] : 1 - q[4];
      await notify(`BTC Pusula: ${buy ? 'AL' : 'SAT'} (sanal)`,
        `${buy ? 'Sanal alım' : 'Sanal satış'}: ${tl(q[3])}\nFiyat: ${tl(q[2])}\n24 saatlik ${buy ? 'yükseliş' : 'düşüş'} ihtimali: %${Math.round(conf * 100)}\nGerçek para değil, deneme.`,
        [buy ? 'chart_with_upwards_trend' : 'chart_with_downwards_trend']);
    }
    S.ready = readyNow();
    if (S.ready && !wasReady) await notify('BTC Pusula: hazır görünüyor', 'Gerçek paraya hazırlık şartlarının hepsi sağlandı. Yine de küçük miktarla başla.', ['white_check_mark']);
  }
  try { S.tl = await tlMarket(Kall) } catch (e) { log('TL analizi hatası:', e.message) }
  // tüm TL çiftleri: grafik okuma, renk ve plan
  try {
    let prevM = null; try { prevM = JSON.parse(fs.readFileSync('market.json', 'utf8')) } catch { }
    const MK = await runMarket({ bnGet, prev: prevM, notify, log, bnName });
    fs.writeFileSync('market.json', JSON.stringify(MK));
    log('market.json', (fs.statSync('market.json').size / 1024).toFixed(1) + ' KB', MK.pairs.length, 'çift');
  } catch (e) { log('TL çiftleri analizi hatası:', e.message) }
  // Claude analistinin yeni AL önerileri için bildirim
  try {
    const CJ = JSON.parse(fs.readFileSync('claude.json', 'utf8'));
    S.cnoted = S.cnoted || {};
    for (const x of (CJ.picks || [])) {
      if (!/^AL/.test(String(x.verdict || ''))) continue;
      const k = CJ.at + '|' + x.s; if (S.cnoted[k]) continue; S.cnoted[k] = Date.now();
      await notify(`Claude: ${String(x.s).replace(/TRY$/, '')}/TRY için AL diyor`, `${x.note || ''}\nYatırım tavsiyesi değildir.`, ['robot']);
    }
    for (const k of Object.keys(S.cnoted)) if (Date.now() - S.cnoted[k] > 3 * 864e5) delete S.cnoted[k];
  } catch { }
  if (S.bt) S.bt.tr = S.bt.tr.slice(-60);
  S.updated = Date.now(); S.srcName = S.src === 'binance' ? bnName() : (SRC_NAMES[S.src] || S.src); S.topic = CFG.topic;
  fs.writeFileSync(FILE, JSON.stringify(S));
  log('kaydedildi', (fs.statSync(FILE).size / 1024).toFixed(1) + ' KB', 'tahmin1', S.tot, 'tahmin24', S.tot24, 'işlem', S.live.n);
  if (firstRun) await notify('BTC Pusula bulutta çalışıyor', 'Kurulum tamam. Her 10 dakikada piyasayı kontrol edecek, her saat öğrenecek. Olası kazancı yüksek bir fırsat çıkınca buraya bildirim gelecek.', ['rocket']);
}
main().catch(e => { console.error('HATA:', e.message); process.exit(1) });
