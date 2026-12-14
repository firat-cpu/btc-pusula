// BTC Pusula — TL çiftleri grafik okuma motoru.
// Binance TR'nin TL çiftlerini (Binance ana defteri, "type 1") inceler:
// destek/direnç, trend, trend çizgileri, kırılımlar -> renk (yeşil/sarı/kırmızı) + plan.
// Her yeşil sinyalin sonucunu takip eder ve kurulum türlerinin başarı oranından öğrenir.

const H = 3600000;
const MIN_QV = 1e6;            // 24 saatlik TL hacmi bundan düşükse önerme
const HOLD = 72;               // sinyal sonucu için en fazla 72 saat bekle
const NOTE_COOL = 6 * H;       // aynı çift için bildirim arası
const FEE = 0.004;
const GOOD = 3;                // bildirim için en az olası kazanç (%)
const HIGH = 10;               // kuruşluk (1 TL altı) çiftleri göstermek için en az olası kazanç (%)
const MIN_RR = 1.5;            // olası kazanç / olası kayıp
const MIN_TL = 50;              // hedefte komisyon sonrası en az bu kadar TL kâr yoksa alma / haber verme
// akıl yürütme: 8 işaret -> öğrenen lojistik model (sinyalin hedefe ulaşma olasılığı)
const NF = 8;
const sigm = z => 1 / (1 + Math.exp(-z));
function mlP(ml, x) { if (!ml || !x) return null; let z = ml.b; for (let k = 0; k < NF; k++) z += ml.w[k] * (x[k] || 0); return sigm(z) }
function mlLearn(ml, x, y) { const g = y - mlP(ml, x), lr = Math.max(0.01, 0.08 / Math.sqrt(1 + ml.n / 300)); for (let k = 0; k < NF; k++) ml.w[k] += lr * (g * (x[k] || 0) - 0.001 * ml.w[k]); ml.b += lr * g; ml.n++ }
function btcTrendFn(Kb) {
  if (!Kb || Kb.length < 250) return () => 0;
  const K4 = to4h(Kb), c4 = K4.map(k => k.c), f20 = emaArr(c4, 20), f50 = emaArr(c4, 50), m = new Map();
  K4.forEach((k, j) => m.set(k.t, c4[j] > f50[j] && f20[j] > f50[j] ? 1 : c4[j] < f50[j] && f20[j] < f50[j] ? -1 : 0));
  return t => { const b = Math.floor(t / (4 * H)) * 4 * H - 4 * H; return m.has(b) ? m.get(b) : 0 };
}
// sanal kasa (TL piyasası)
const PF_START = 10000, PF_SLOT = 0.10, PF_MAX = 8, TFEE = 0.002, RE_BUY = 6 * H;
function pfValue(pf, px) { return pf.cash + pf.pos.reduce((a, p) => a + p.qty * (px[p.s] != null ? px[p.s] : p.last), 0) }             // alış + satış komisyonu (yaklaşık %0,2 + %0,2)

const nfCache = {};
export function fmtP(p) {
  if (p == null || !isFinite(p)) return '—';
  const d = p >= 1000 ? 0 : p >= 100 ? 2 : p >= 10 ? 3 : p >= .1 ? 4 : p >= .01 ? 5 : 8;
  const k = d;
  nfCache[k] = nfCache[k] || new Intl.NumberFormat('tr-TR', { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d });
  return nfCache[k].format(p);
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---------- göstergeler ---------- */
function emaArr(a, p) { const out = new Array(a.length), k = 2 / (p + 1); let e = a[0]; for (let i = 0; i < a.length; i++) { e = i ? a[i] * k + e * (1 - k) : a[0]; out[i] = e } return out }
function atrArr(K, p = 14) {
  const out = new Array(K.length); let a = 0;
  for (let i = 0; i < K.length; i++) {
    const tr = i ? Math.max(K[i].h - K[i].l, Math.abs(K[i].h - K[i - 1].c), Math.abs(K[i].l - K[i - 1].c)) : K[i].h - K[i].l;
    a = i < p ? (a * i + tr) / (i + 1) : (a * (p - 1) + tr) / p; out[i] = a;
  }
  return out;
}
function rsiArr(c, p = 14) {
  const out = new Array(c.length).fill(50); let ag = 0, al = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
    if (i <= p) { ag += g / p; al += l / p } else { ag = (ag * (p - 1) + g) / p; al = (al * (p - 1) + l) / p }
    if (i >= p) out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
  }
  return out;
}
function pivots(K, k, from) {
  const hi = [], lo = [];
  for (let i = Math.max(k, from); i < K.length - k; i++) {
    let isH = true, isL = true;
    for (let j = i - k; j <= i + k; j++) { if (j === i) continue; if (K[j].h > K[i].h) isH = false; if (K[j].l < K[i].l) isL = false }
    if (isH) hi.push({ i, p: K[i].h }); if (isL) lo.push({ i, p: K[i].l });
  }
  return { hi, lo };
}
function clusters(pts, tol) {
  const s = [...pts].sort((a, b) => a.p - b.p), out = [];
  for (const x of s) {
    const c = out[out.length - 1];
    if (c && x.p - c.max <= tol) { c.sum += x.p; c.n++; c.max = x.p; c.last = Math.max(c.last, x.i); c.p = c.sum / c.n }
    else out.push({ p: x.p, sum: x.p, n: 1, max: x.p, last: x.i });
  }
  return out;
}
function to4h(K) {
  const m = new Map();
  for (const k of K) { const t = Math.floor(k.t / (4 * H)) * 4 * H, b = m.get(t); if (!b) m.set(t, { t, o: k.o, h: k.h, l: k.l, c: k.c }); else { b.h = Math.max(b.h, k.h); b.l = Math.min(b.l, k.l); b.c = k.c } }
  return [...m.values()];
}
function lineAt(L, i) { return L.p1 + (L.p2 - L.p1) * (i - L.i1) / (L.i2 - L.i1) }

/* ---------- tek çift analizi ---------- */
// K: kapanmış 1 saatlik mumlar (eski -> yeni). cur: güncel fiyat. qv: 24 saatlik TL hacmi.
export function analyze(K, cur, qv, stats, ctx) {
  const n = K.length; if (n < 120) return null;
  const i = n - 1, c = K.map(k => k.c), A = atrArr(K), a = Math.max(A[i], cur * 0.0015), R = rsiArr(c), rsi = R[i];
  const e20 = emaArr(c, 20), e50 = emaArr(c, 50);
  const K4 = to4h(K), c4 = K4.map(k => k.c), f20 = emaArr(c4, 20), f50 = emaArr(c4, 50), j = K4.length - 1;
  const trend = c4[j] > f50[j] && f20[j] > f50[j] && f20[j] >= f20[Math.max(0, j - 3)] ? 'up'
    : c4[j] < f50[j] && f20[j] < f50[j] ? 'down' : 'side';
  const from = Math.max(0, n - 300), pv = pivots(K, 3, from);
  const tol = Math.max(0.5 * a, cur * 0.003);
  const cl = clusters([...pv.hi, ...pv.lo], tol).filter(x => x.n >= 2 || x.last >= n - 48);
  const below = cl.filter(x => x.p < cur * 0.999).sort((x, y) => y.p - x.p);
  const above = cl.filter(x => x.p > cur * 1.001).sort((x, y) => x.p - y.p);
  let lo300 = Infinity, hi300 = -Infinity; for (let k = from; k < n; k++) { lo300 = Math.min(lo300, K[k].l); hi300 = Math.max(hi300, K[k].h) }
  const S1 = below[0] ? below[0].p : Math.min(lo300, cur - 2 * a), S2 = below[1] ? below[1].p : S1 - 2 * a;
  const newHigh = !above.length;
  const R1 = above[0] ? above[0].p : Math.max(hi300, cur + 2 * a), R2 = above[1] ? above[1].p : R1 + 2 * a;
  // trend çizgileri
  const L = pv.lo.filter(x => x.i >= n - 150), Hh = pv.hi.filter(x => x.i >= n - 150);
  let sup = null, res = null;
  for (let k = L.length - 1; k > 0 && !sup; k--) { const p2 = L[k], p1 = L[k - 1]; if (p2.p > p1.p && p2.i - p1.i >= 6) sup = { i1: p1.i, p1: p1.p, i2: p2.i, p2: p2.p } }
  for (let k = Hh.length - 1; k > 0 && !res; k--) { const p2 = Hh[k], p1 = Hh[k - 1]; if (p2.p < p1.p && p2.i - p1.i >= 6) res = { i1: p1.i, p1: p1.p, i2: p2.i, p2: p2.p } }
  if (sup) { for (let k = sup.i2 + 1; k <= i; k++) if (c[k] < lineAt(sup, k) - 0.3 * a) { sup = null; break } }
  const resNow = res ? lineAt(res, i) : null, supNow = sup ? lineAt(sup, i) : null;
  // hacim ve alıcı baskısı
  let v3 = 0, v48 = 0, tb3 = 0; for (let k = i - 2; k <= i; k++) { v3 += K[k].v; tb3 += K[k].tb || 0 } for (let k = i - 47; k <= i; k++) v48 += K[k].v;
  const volR = v48 > 0 ? (v3 / 3) / (v48 / 48) : 1, bp3 = v3 > 0 && tb3 > 0 ? tb3 / v3 : null;
  const strong = cl.filter(x => x.n >= 2);
  const P = fmtP;
  let r;
  // 1) destek kırıldı mı?
  const broke = strong.find(x => Math.max(c[i - 3], c[i - 2], c[i - 1]) > x.p && cur < x.p - 0.2 * a && x.p > cur && x.p - cur < 3 * a);
  // 2) direnç kırıldı mı? (son 3 saatte)
  const brk = strong.filter(x => Math.max(c[i - 4], c[i - 3]) < x.p && cur > x.p + 0.2 * a && x.p < cur).sort((x, y) => y.p - x.p)[0];
  const tlBrk = res && resNow && c[i - 1] < lineAt(res, i - 1) && cur > resNow + 0.2 * a;
  if (qv < MIN_QV) {
    r = { col: 'r', setup: 'hacim', lbl: 'Hacim çok düşük', why: `Son 24 saatte sadece ${qv >= 1e5 ? P(qv / 1e6) + ' milyon' : Math.round(qv / 1e3) + ' bin'} TL işlem gördü. Alıp satması zor olabilir; uzak durmak daha güvenli.` };
  } else if (broke) {
    r = { col: 'r', setup: 'dusus', lbl: `Düşüşte · ${P(S1)} bekleniyor`, why: `${P(broke.p)} desteği kırıldı. Fiyatın ${P(S1)} desteğinde tutunmasını bekliyorum. Tutunursa alınabilir.`, buy: S1, brk: broke.p };
  } else if (brk || tlBrk) {
    const lvl = brk ? brk.p : resNow, run = cur - lvl;
    if (run < 1.2 * a && volR >= 1.2) {
      const tgt = R1 > cur + a ? R1 : cur + 2.5 * a, stop = lvl - 0.8 * a;
      r = { col: 'g', setup: brk ? 'kirilim' : 'trend_kirilim', lbl: 'Alınabilir · kırılım', why: `Grafiği okudum: ${brk ? P(lvl) + ' direnci' : 'düşen trend çizgisi'} hacimle kırıldı. Alım yapılabilir. ${P(tgt)} seviyesine çıkarsa satabilirsin.`, buy: cur, tgt, stop };
    } else if (run >= 1.2 * a) {
      r = { col: 'y', setup: 'geri_test', lbl: `${P(lvl)} olursa al`, why: `${P(lvl)} kırıldı ama fiyat hızlı kaçtı. Kovalama. ${P(lvl)} seviyesine geri gelirse alınabilir.`, buy: lvl, tgt: R1, stop: lvl - a };
    } else {
      r = { col: 'y', setup: 'zayif_kirilim', lbl: `${P(lvl)} üstünde kalırsa al`, why: `${P(lvl)} geçildi ama hacim zayıf. Bir saat daha ${P(lvl)} üstünde kalırsa alınabilir.`, brk: lvl, tgt: R1, stop: lvl - a };
    }
  } else if (trend !== 'down' && cur >= S1 && cur <= S1 + 0.6 * a && rsi < 50) {
    const stop = S1 - 0.8 * a, rr = (R1 - cur) / (cur - stop);
    if (rr >= 1.5) r = { col: 'g', setup: 'destek', lbl: 'Alınabilir · destekte', why: `Grafiği okudum: fiyat ${P(S1)} desteğinde ve tutunuyor. Alım yapılabilir. ${P(R1)} seviyesine çıkarsa satabilirsin.`, buy: cur, tgt: R1, stop };
    else r = { col: 'y', setup: 'destek_yakin', lbl: `${P(R1)} üstüne çıkarsa al`, why: `Destekte ama yukarıda yer dar: ${P(R1)} direnci çok yakın. ${P(R1)} kırılırsa alınabilir.`, brk: R1, tgt: R2, stop: S1 - 0.8 * a };
  } else if (rsi > 70 || (R1 - cur < 0.4 * a && !newHigh)) {
    r = { col: 'r', setup: 'pahali', lbl: `Pahalı · ${P(S1)} olursa al`, why: rsi > 70 ? `Kısa sürede çok yükseldi, pahalı bölgede. ${P(S1)} seviyesine çekilmesini bekliyorum.` : `Fiyat ${P(R1)} direncinin hemen altında. ${P(S1)} seviyesine çekilirse ya da ${P(R1)} kırılırsa alınabilir.`, buy: S1, brk: R1 };
  } else if (trend === 'down') {
    const b = resNow && resNow > cur && resNow < R1 ? resNow : R1;
    r = { col: 'r', setup: 'dusus', lbl: `Düşüşte · ${P(S1)} bekleniyor`, why: `Düşüş trendinde. ${P(S1)} desteğinde tutunmasını ya da ${P(b)} üstüne çıkmasını bekliyorum.`, buy: S1, brk: b };
  } else if (cur - S1 <= 1.5 * a) {
    r = { col: 'y', setup: 'yaklasiyor', lbl: `${P(S1)} olursa al`, why: `Fiyat ${P(S1)} desteğine yaklaşıyor. Oraya gelip tutunursa alınabilir. Gelmezse bekle.`, buy: S1, brk: R1 };
  } else {
    r = { col: 'y', setup: trend === 'up' ? 'yukselis' : 'yatay', lbl: `${P(S1)} olursa al`, why: trend === 'up' ? `Yükseliş trendinde ama ortada bir yerde. ${P(S1)} seviyesine düşerse ya da ${P(R1)} direncini kırarsa alınabilir.` : `Yatay gidiyor. Alt sınır ${P(S1)}, üst sınır ${P(R1)}. ${P(S1)} seviyesine gelirse ya da ${P(R1)} kırılırsa alınabilir.`, buy: S1, brk: R1 };
  }
  if (r.tgt == null && r.col !== 'r') r.tgt = R1 > cur ? R1 : R2;
  if (r.stop == null && r.buy != null) r.stop = Math.min(r.buy, S1) - 0.8 * a;
  r.raw = r.col;
  // akıl yürütme işaretleri (her biri -1 ile +1 arası)
  const fx = [
    trend === 'up' ? 1 : trend === 'down' ? -1 : 0,
    e20[i] > e50[i] ? 1 : -1,
    clamp(1 - (cur - S1) / (2 * a), -1, 1),
    clamp(((R1 - cur) / Math.max(cur - (S1 - 0.8 * a), 0.3 * a) - 1.5) / 1.5, -1, 1),
    rsi < 30 ? 1 : rsi > 70 ? -1 : clamp((50 - rsi) / 40, -1, 1),
    clamp(Math.log(Math.max(volR, 1e-3)) / Math.log(3), -1, 1),
    bp3 != null ? clamp((bp3 - 0.5) * 6, -1, 1) : 0,
    ctx && ctx.btc != null ? ctx.btc : 0
  ].map(v => +v.toFixed(2));
  // karar: öğrenen model hazırsa beklenen getiriye, değilse kurulumun geçmiş kârına bak
  const st = stats && stats[r.setup];
  const conf = ctx && ctx.ml && ctx.ml.n >= 200 ? mlP(ctx.ml, fx) : null;
  let ev = null;
  if (r.col === 'g' && r.tgt > cur && r.stop < cur) {
    const gp = (r.tgt / cur - 1) * 100, rp = (1 - r.stop / cur) * 100;
    if (conf != null) ev = conf * gp - (1 - conf) * rp - FEE * 100;
    const bad = conf != null ? ev <= 0 : (st && st.n >= 20 && st.ret / st.n - FEE <= 0);
    if (bad) {
      r.col = 'y'; r.lbl = 'Temkinli · ' + r.lbl.replace('Alınabilir · ', '');
      r.why += conf != null ? ` Ama akıl yürütmem bu sefer ikna olmadı: hedefe ulaşma ihtimali %${Math.round(conf * 100)}, komisyon düşünce beklenen getiri eksi.` : ` Ama bu tür sinyal geçmişte komisyon düşünce kâr ettirmedi, o yüzden temkinliyim.`;
    } else if (conf != null) r.why += ` Akıl yürütmem de onaylıyor: hedefe ulaşma ihtimali %${Math.round(conf * 100)}.`;
  }
  return {
    fx, conf: conf != null ? +conf.toFixed(3) : null, ev: ev != null ? +ev.toFixed(2) : null,
    ...r, trend, rsi: +rsi.toFixed(1), atr: a, volR: +volR.toFixed(2), bp3: bp3 != null ? +bp3.toFixed(3) : null,
    lv: { s1: S1, s2: S2, r1: R1, r2: R2 },
    tl: { sup: sup ? [K[sup.i1].t, sup.p1, K[sup.i2].t, sup.p2] : null, res: res ? [K[res.i1].t, res.p1, K[res.i2].t, res.p2] : null }
  };
}

/* ---------- sinyal sonucu ---------- */
function outcome(K, k0, entry, tgt, stop) {
  for (let k = k0 + 1; k < Math.min(K.length, k0 + 1 + HOLD); k++) {
    if (K[k].l <= stop) return { w: 0, ret: stop / entry - 1, done: true };
    if (K[k].h >= tgt) return { w: 1, ret: tgt / entry - 1, done: true };
  }
  if (K.length - 1 >= k0 + HOLD) { const ex = K[k0 + HOLD].c; return { w: ex > entry ? 1 : 0, ret: ex / entry - 1, done: true } }
  return { done: false };
}
function addStat(stats, setup, o) {
  const s = stats[setup] = stats[setup] || { n: 0, w: 0, ret: 0 };
  s.n++; s.w += o.w; s.ret += o.ret;
}
// Geçmiş test: her çiftin son mumlarında yeşil sinyalleri bulup sonuçlarını sayar.
function backtest(K, stats, pstats, samples, btcAt) {
  let prevG = false;
  for (let i = 220; i < K.length - 1; i += 2) {
    const sub = K.slice(Math.max(0, i - 330), i + 1);
    const r = analyze(sub, K[i].c, 1e12, null, { btc: btcAt(K[i].t) });
    const g = r && r.col === 'g';
    if (g && !prevG && r.tgt > K[i].c && r.stop < K[i].c) {
      const o = outcome(K, i, K[i].c, r.tgt, r.stop);
      if (o.done) { addStat(stats, r.setup, o); addStat(pstats, r.setup, o); samples.push({ x: r.fx, y: o.w }) }
    }
    prevG = g;
  }
}

/* ---------- ana iş ---------- */
export async function runMarket({ bnGet, prev, notify, log, bnName }) {
  const now = Date.now();
  const M = { v: 1, at: now, src: bnName(), pairs: [], stats: (prev && prev.stats) || {}, pst: (prev && prev.pst) || {}, open: (prev && prev.open) || [], hist: (prev && prev.hist) || [], noted: (prev && prev.noted) || {}, bt: prev && prev.bt };
  const tick = await bnGet('/ticker/24hr');
  const T = (Array.isArray(tick) ? tick : []).filter(x => /TRY$/.test(x.symbol) && +x.lastPrice > 0 && +x.count > 0)
    .map(x => ({ s: x.symbol, b: x.symbol.slice(0, -3), p: +x.lastPrice, ch: +x.priceChangePercent, qv: +x.quoteVolume }))
    .sort((a, b) => b.qv - a.qv);
  log('TL çiftleri:', T.length);
  M.ml = prev && prev.ml;
  const firstBT = !M.bt || !M.ml;
  if (firstBT) { M.stats = {}; M.pst = {}; M.ml = { w: new Array(NF).fill(0), b: 0, n: 0 } }
  const limit = firstBT ? 1000 : 400;
  const prevRaw = (prev && prev.rawG) || {};
  const prevCol = {}; if (prev && prev.pairs) for (const p of prev.pairs) prevCol[p.s] = p.col;
  M.rawG = {};
  const px = {}; for (const x of T) px[x.s] = x.p;
  M.pf = (prev && prev.pf) || { start: PF_START, cash: PF_START, t0: now, pos: [], closed: [], fees: 0, seq: 0, lastClose: {} };
  const Kmap = {};
  // mumları 8'erli gruplar halinde çek
  for (let k = 0; k < T.length; k += 8) {
    await Promise.all(T.slice(k, k + 8).map(async x => {
      try {
        const d = await bnGet(`/klines?symbol=${x.s}&interval=1h&limit=${limit}`);
        if (Array.isArray(d)) Kmap[x.s] = d.map(q => ({ t: +q[0], o: +q[1], h: +q[2], l: +q[3], c: +q[4], v: +q[5], tb: +q[9] || 0 })).filter(q => q.t + H <= now - 5000);
      } catch (e) { }
    }));
  }
  const btcAt = btcTrendFn(Kmap.BTCTRY);
  // ilk çalıştırmada geçmiş test + akıl yürütme modelinin eğitimi
  if (firstBT) {
    const t0 = Date.now(); let cnt = 0; const samples = [];
    for (const x of T) { const K = Kmap[x.s]; if (!K || K.length < 300 || x.qv < MIN_QV) continue; M.pst[x.s] = M.pst[x.s] || {}; backtest(K, M.stats, M.pst[x.s], samples, btcAt); cnt++ }
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let ep = 0; ep < 3; ep++) { for (let k = samples.length - 1; k > 0; k--) { const j = Math.floor(rnd() * (k + 1)); [samples[k], samples[j]] = [samples[j], samples[k]] } for (const q of samples) mlLearn(M.ml, q.x, q.y) }
    M.ml.n = samples.length;
    M.bt = { at: now, pairs: cnt, secs: +((Date.now() - t0) / 1000).toFixed(1), samples: samples.length };
    log('geçmiş test:', JSON.stringify(M.bt), JSON.stringify(M.stats), 'model:', JSON.stringify(M.ml.w.map(v => +v.toFixed(3))), M.ml.b.toFixed(3));
  }
  // açık sinyallerin sonucunu kontrol et
  const still = [];
  for (const o of M.open) {
    const K = Kmap[o.s]; if (!K) { if (now - o.t < HOLD * H * 2) still.push(o); continue }
    const k0 = K.findIndex(q => q.t >= o.t - H); if (k0 < 0) continue;
    const res = outcome(K, k0, o.entry, o.tgt, o.stop);
    if (res.done) { addStat(M.stats, o.setup, res); M.pst[o.s] = M.pst[o.s] || {}; addStat(M.pst[o.s], o.setup, res); if (o.fx) mlLearn(M.ml, o.fx, res.w); M.hist.push({ s: o.s, setup: o.setup, t: o.t, w: res.w, ret: +(res.ret * 100).toFixed(2) }) }
    else still.push(o);
  }
  M.open = still; M.hist = M.hist.slice(-200);
  // her çifti analiz et
  const notes = [], cands = []; let hidden = 0;
  for (const x of T) {
    const K = Kmap[x.s];
    const r = K && K.length >= 120 ? analyze(K.slice(-400), x.p, x.qv, M.stats, { btc: btcAt(now), ml: M.ml }) : null;
    const row = { s: x.s, b: x.b, p: x.p, ch: +x.ch.toFixed(2), qv: Math.round(x.qv) };
    if (!r) { M.pairs.push({ ...row, col: 'n', lbl: 'Veri yetersiz', why: 'Bu çift için yeterli grafik verisi yok.' }); continue }
    const entry = r.col === 'g' ? x.p : (r.buy != null ? r.buy : r.brk);
    const gain = r.tgt != null && entry ? (r.tgt / entry - 1) * 100 : null;
    const risk = r.stop != null && entry ? (1 - r.stop / entry) * 100 : null;
    const rrr = gain != null && risk > 0 ? gain / risk : null;
    // öğrenme için her ham yeşil sinyali takip et (temkinliye çekilenler dahil)
    if (r.raw === 'g') {
      M.rawG[x.s] = 1;
      if (!prevRaw[x.s] && r.tgt > x.p && r.stop < x.p && !M.open.some(o => o.s === x.s)) M.open.push({ s: x.s, setup: r.setup, t: now, entry: x.p, tgt: r.tgt, stop: r.stop, fx: r.fx });
    }
    const ref = pfValue(M.pf, px) * PF_SLOT;
    const pTL = r.tgt != null && entry ? ref * ((1 - TFEE) * (1 - TFEE) * (r.tgt / entry) - 1) : null;
    const good = r.col === 'g' && gain != null && gain >= GOOD && rrr != null && rrr >= MIN_RR && (x.p >= 1 || gain >= HIGH) && r.tgt > x.p && r.stop < x.p && pTL >= MIN_TL;
    if (good && x.qv >= 5e6) cands.push({ x, r, gain, risk });
    // kuruşluk çiftler: sadece olası kazanç yüksekse göster
    if (x.p < 1 && !((r.col === 'g' || r.col === 'y') && gain != null && gain >= HIGH)) { hidden++; continue }
    if (r.setup === 'hacim') { M.pairs.push({ ...row, col: 'r', setup: 'hacim', lbl: r.lbl, why: r.why }); continue }
    row.gain = gain != null ? +gain.toFixed(2) : null; row.risk = risk != null ? +risk.toFixed(2) : null; row.rr = rrr != null ? +rrr.toFixed(2) : null;
    row.pTL = pTL != null ? Math.round(pTL) : null; row.ref = Math.round(ref); row.fx = r.fx; row.conf = r.conf; row.ev = r.ev;
    const ps = M.pst[x.s] && M.pst[x.s][r.setup], gs = M.stats[r.setup];
    const rr = (v) => v == null ? null : +(+v).toPrecision(7);
    M.pairs.push({ ...row, col: r.col, setup: r.setup, lbl: r.lbl, why: r.why, trend: r.trend, rsi: r.rsi, volR: r.volR, bp3: r.bp3,
      buy: rr(r.buy), brk: rr(r.brk), tgt: rr(r.tgt), stop: rr(r.stop),
      lv: { s1: rr(r.lv.s1), s2: rr(r.lv.s2), r1: rr(r.lv.r1), r2: rr(r.lv.r2) }, tl: r.tl,
      st: gs ? { n: gs.n, w: gs.w, avg: +(gs.ret / gs.n * 100).toFixed(2) } : null, pst: ps ? { n: ps.n, w: ps.w, avg: +(ps.ret / ps.n * 100).toFixed(2) } : null });
  }
  // ---- sanal kasa: önce satışlar (hedef / zarar kes / süre), sonra yeni alımlar
  const pf = M.pf, keep = [];
  for (const p of pf.pos) {
    const K = Kmap[p.s] || [], cur = px[p.s], startT = Math.floor(p.tBuy / H) * H + H;
    let ex = null;
    for (const k of K) {
      if (k.t < startT) continue;
      if (k.l <= p.stop) { ex = { price: p.stop, why: 'zarar', t: Math.min(now, k.t + H) }; break }
      if (k.h >= p.tgt) { ex = { price: p.tgt, why: 'hedef', t: Math.min(now, k.t + H) }; break }
    }
    if (!ex && cur != null) { if (cur <= p.stop) ex = { price: cur, why: 'zarar', t: now }; else if (cur >= p.tgt) ex = { price: cur, why: 'hedef', t: now } }
    if (!ex && now - p.tBuy >= HOLD * H && cur != null) ex = { price: cur, why: 'sure', t: now };
    if (!ex) { if (cur != null) p.last = cur; keep.push(p); continue }
    const gross = p.qty * ex.price, fee = gross * TFEE, pl = gross - fee - p.tl;
    pf.cash += gross - fee; pf.fees += fee; pf.lastClose[p.s] = now;
    pf.closed.push({ id: p.id, s: p.s, b: p.b, setup: p.setup, tBuy: p.tBuy, pBuy: p.pBuy, tl: +p.tl.toFixed(2), tgt: p.tgt, stop: p.stop, tSell: ex.t, pSell: ex.price, why: ex.why, pl: +pl.toFixed(2), plPct: +(pl / p.tl * 100).toFixed(2) });
    log('sanal satış:', p.b, ex.why, pl.toFixed(2), 'TL');
  }
  pf.pos = keep; pf.closed = pf.closed.slice(-300);
  for (const k of Object.keys(pf.lastClose)) if (now - pf.lastClose[k] > 2 * RE_BUY) delete pf.lastClose[k];
  const bought = {};
  cands.sort((a, b) => b.gain - a.gain);
  for (const { x, r, gain } of cands) {
    if (pf.pos.length >= PF_MAX) break;
    if (pf.pos.some(p => p.s === x.s) || (pf.lastClose[x.s] && now - pf.lastClose[x.s] < RE_BUY)) continue;
    const amt = Math.min(pf.cash, pfValue(pf, px) * PF_SLOT); if (amt < 100) break;
    if (amt * ((1 - TFEE) * (1 - TFEE) * (r.tgt / x.p) - 1) < MIN_TL) continue;
    const fee = amt * TFEE;
    pf.cash -= amt; pf.fees += fee;
    pf.pos.push({ id: ++pf.seq, s: x.s, b: x.b, setup: r.setup, tBuy: now, pBuy: x.p, tl: amt, qty: (amt - fee) / x.p, tgt: r.tgt, stop: r.stop, gain: +gain.toFixed(2), last: x.p });
    bought[x.s] = amt;
    log('sanal alım:', x.b, amt.toFixed(2), 'TL @', x.p);
    if (!M.noted[x.s] || now - M.noted[x.s] > NOTE_COOL) notes.push({ x, r, gain, risk: (1 - r.stop / x.p) * 100 });
  }
  // alınamayan (kasa dolu) ama yeni yeşile dönen iyi fırsatlar için de haber ver
  for (const c of cands) if (!bought[c.x.s] && prevCol[c.x.s] !== 'g' && (!M.noted[c.x.s] || now - M.noted[c.x.s] > NOTE_COOL) && !notes.some(n => n.x.s === c.x.s)) notes.push({ x: c.x, r: c.r, gain: c.gain, risk: c.risk });
  const val = pfValue(pf, px), cl = pf.closed, wins = cl.filter(c => c.pl > 0).length;
  pf.sum = { val: +val.toFixed(2), pl: +(val - pf.start).toFixed(2), plPct: +((val / pf.start - 1) * 100).toFixed(2), n: cl.length, w: wins, open: pf.pos.length };
  let sn = 0, sw = 0, sr = 0; for (const v of Object.values(M.stats)) { sn += v.n; sw += v.w; sr += v.ret }
  M.sig = { n: sn, w: sw, avg: sn ? +(sr / sn * 100).toFixed(2) : null };
  M.mlInfo = { n: M.ml.n, w: M.ml.w.map(v => +v.toFixed(3)), b: +M.ml.b.toFixed(3) };
  M.minTL = MIN_TL;
  for (const k of Object.keys(M.noted)) if (now - M.noted[k] > 7 * 24 * H) delete M.noted[k];
  // bildirimler (en çok 3)
  notes.sort((a, b) => b.gain - a.gain);
  for (const { x, r, gain, risk } of notes.slice(0, 3)) {
    M.noted[x.s] = now;
    await notify(`${x.b}/TRY: olası kazanç +%${gain.toFixed(1).replace('.', ',')}`, `Fiyat: ${fmtP(x.p)} TL\n${r.why}\nSatış hedefi: ${fmtP(r.tgt)} (+%${gain.toFixed(1).replace('.', ',')})\nZarar kes: ${fmtP(r.stop)} (−%${risk.toFixed(1).replace('.', ',')})` + (bought[x.s] ? `\nPusula sanal olarak ${Math.round(bought[x.s])} TL'lik aldı.` : '') + `\nYatırım tavsiyesi değildir.`, ['green_circle']);
  }
  M.hidden = hidden;
  const cnt = { g: 0, y: 0, r: 0 }; for (const p of M.pairs) if (cnt[p.col] != null) cnt[p.col]++;
  log('renkler:', JSON.stringify(cnt), 'açık sinyal:', M.open.length, 'sanal kasa:', JSON.stringify(pf.sum));
  return M;
}
