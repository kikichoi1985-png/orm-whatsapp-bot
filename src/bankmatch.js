// 은행 statement 거래 ↔ 장부(Expenses/Food/Drink)·Labour Cost·Patty Cash 대조
// 원칙: 금액(여러 건이면 합계)이 정확히 일치 + 받는 사람(계좌/이름/인보이스 번호)이 같음 + 지급일이 가까움
export const PFX = { 'Expenses (SG&A)': 'EXP', Purchase_Food: 'PURF', Purchase_Drink: 'PURD' };
const FIXED_NAMES = new Set(['Cash Rebate', 'Charges', 'Credit Interest', 'UBER']);
const FIXED = [['CASH REBATE', 'Cash Rebate'], ['CHARGES', 'Charges'], ['CREDIT INTEREST', 'Credit Interest'], ['AIRWALLEX', 'K-Pay Merchant (Airwallex)'],
  ['UBER', 'UBER'], ['KEETA', 'Keeta'], ['TAOBAO', 'Taobao'], ['GOOGLE*WORKSPACE', 'Google'], ['GOOGLE*YOUTUBE', 'Google'], ['WHEN I WORK', 'When-I-Work (USD37.5)'],
  ['SMARTONE', 'Smartone'], ['HONGKONG ELECTRI', 'HK Electric'], ['H K ELECTRIC', 'HK Electric'], ['WELLCOME', 'Wellcome'], ['ATM WITHDRAWAL', 'Cash Withdrawal'],
  ["REV'L OF CHEQUE", 'Reversal of Cheque Deposit'], ['CHEQUE DEPOSIT', 'Cheque Deposit']];
const STOP = new Set(['POS', 'MDC', 'LIMITED', 'LTD', 'COMPANY', 'HONG', 'KONG', 'CHARGES', 'HC1', 'INV']);
const ALIAS = { 'CHOI JUNWOO': ['최준우', '최대표', 'CHOI JUNWOO', 'CHOI CHUNWOO', 'JUNWOO'] };

export const toks = (s) => new Set((String(s).toUpperCase().match(/[A-Z0-9]{3,}/g) || []).filter((w) => !STOP.has(w)));
const meet = (a, b) => { for (const x of a) if (b.has(x)) return true; return false; };
const eq = (a, b) => Math.abs(a - b) < 0.005;
const r2 = (n) => Math.round(n * 100) / 100;
const digits = (s) => String(s).replace(/\D/g, '');
const dnum = (iso) => (iso ? Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5 : NaN);
export const days = (a, b) => dnum(a) - dnum(b); // a - b
const ymd = (iso) => iso.replace(/-/g, '');
const yyyymm = (iso) => iso.slice(0, 7).replace('-', '');

/** 시트 값(날짜 일련번호, 20260415, '2026-04-15', Date) → 'YYYY-MM-DD' | null */
export function toISO(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'number') {
    if (v > 19000000 && v < 21000000) v = String(Math.trunc(v));
    else if (v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5).toISOString().slice(0, 10);
    else return null;
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})(\d{2})(\d{2})(\.0+)?$/) || s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}
export const toNum = (v) => {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').replace(/,/g, '').trim();
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
};

function baseName(d) {
  const U = d.toUpperCase();
  for (const [k, v] of FIXED) if (U.includes(k)) return v;
  const parts = d.split('|').map((p) => p.trim());
  if (parts[0].startsWith('CR TO')) return `Transfer to ${parts[0].slice(6).trim()} (${(parts[1] || '').replace(/\(\d\d[A-Z]{3}\d\d\)/, '').trim()})`;
  let name = parts[0].startsWith('POS MDC') || parts[0].startsWith('MDC ') ? (parts[1] || parts[0]) : parts[0];
  name = name.replace(/\s*HC\d+.*$/, '');
  return name.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function* combos(arr, n, start = 0, acc = []) {
  if (acc.length === n) { yield acc; return; }
  for (let i = start; i < arr.length; i++) yield* combos(arr, n, i + 1, [...acc, arr[i]]);
}
function subsetSum(pool, amt, max = 6, key = 'hkd') {
  for (let n = 1; n <= Math.min(pool.length, max); n++) {
    if (pool.length > 18 && n > 4) break; // 조합 폭발 방지
    for (const c of combos(pool, n)) if (eq(c.reduce((s, x) => s + x[key], 0), amt)) return c;
  }
  return null;
}
const refOf = (year, l) => `${year} ${PFX[l.tab]} (${l.no})`;
const refsOf = (year, ls) => (new Set(ls.map((l) => l.tab)).size === 1
  ? `${year} ${PFX[ls[0].tab]} ${ls.map((l) => `(${l.no})`).join(' ')}` : ls.map((l) => refOf(year, l)).join(', '));

// ---- 투자 지급 (Investment Summary 회차별 지급 내역) ----
const invNear = (p, d, n) => (p.date ? Math.abs(days(p.date, d)) <= n : !!p.month && d.slice(0, 7) === p.month);
function invWho(p, U) {
  const head = U.split('|')[0];
  if (meet(new Set([...toks(p.name), ...toks(p.code)]), toks(head))) return 'name';
  if (p.kind === '배당' && /DIVIDEND/.test(U)) return 'memo';
  if (p.kind === '원금 반환' && /CAPITAL|RETURN|REPAY|PRINCIPAL/.test(U)) return 'memo';
  return '';
}
function invFill(r, ps, raw) {
  const p = ps[0]; const yymm = p.ym.slice(2);
  const who = invWho(p, raw.toUpperCase()) === 'name' ? r.C : p.name;
  const label = (q) => (q.kind === '배당' ? `${q.ym.slice(2)} Dividend` : `${q.ym.slice(2)} Capital Return (${q.round})`);
  const ref = (q) => (q.kind === '배당' ? `#P&L (${String((q.roundNo + 5) * 10 + q.idx).padStart(3, '0')})` : `Investment ${q.round} ${q.code} 원금 (${q.idx})`);
  Object.assign(r, { C: `${who} - ${ps.map(label).join(' + ')}`, G: ps.map(label).join(' + '), H: ps.map(ref).join(', '), I: ps.map(ref).join(', ') });
  void yymm;
}

/**
 * @param tx       새로 적을 은행 거래 [{date,desc,dep,wd}]
 * @param ledger   [{tab,no(숫자만),rn,inv,vendor,desc,hkd,pay,acct,rem}]
 * @param labour   [{no:'#312',name,mth,pos,hkd,pay,acct}]
 * @param patty    [{row,no,date,desc,hkd}]
 * @param usedRefs Bank Statement I열에 이미 있는 참조 {ledger:Set('EXP|123'), labour:Set('#12')}
 * @returns rows [{date,C,D,E,G,H,I,J,status,basis,note,raw}]
 */
export function reconcile({ tx, ledger, labour, patty, invest = [], usedRefs = { ledger: new Set(), labour: new Set(), invest: new Set() }, pattyFrom = null }) {
  invest = invest.map((p) => ({ ...p, used: !!usedRefs.invest?.has(`${p.roundNo}|${p.idx}|${p.kind}`) }));
  ledger = ledger.map((l) => ({ ...l, used: usedRefs.ledger.has(`${PFX[l.tab]}|${l.no}`) }));
  labour = labour.map((l) => ({ ...l, used: usedRefs.labour.has(l.no) }));
  const first = tx[0]?.date || '9999-12-31';
  patty = patty.map((p) => ({ ...p, used: !!p.no || (pattyFrom ? p.date < pattyFrom : days(p.date, first) < -7) }));

  const rows = [];
  for (const x of tx) {
    const d = x.date; const amt = x.wd || x.dep; const desc = x.desc; const U = desc.toUpperCase();
    const r = { date: d, C: baseName(desc), D: x.dep || '', E: x.wd || '', G: '', H: '', I: '', J: (U.includes('POS MDC') || U.startsWith('MDC ')) ? 'POS MDC' : '', how: '', raw: desc };
    rows.push(r);
    if (FIXED_NAMES.has(r.C)) continue;
    if (r.C === 'K-Pay Merchant (Airwallex)') { Object.assign(r, { G: 'Sales Transfer', H: `SR_${ymd(d)}`, how: 'rule' }); continue; }
    if (!x.wd) continue;
    const year = d.slice(0, 4);

    // 0) 은행 메모의 인보이스 번호 ↔ Receipt No. 끝자리
    const memo = (desc.includes('|') ? desc.split('|').slice(1).join(' ') : '').replace(/\(\d\d[A-Z]{3}\d\d\)|HC\d+|\d\d[A-Z]{3}\b/g, '');
    const groups = memo.match(/\d{3,}/g) || [];
    if (groups.length && !U.includes('ATM')) {
      const hit = ledger.filter((l) => !l.used && l.inv && days(d, l.inv) >= -5 && days(d, l.inv) <= 120 && groups.some((g) => digits(l.rn).endsWith(g)));
      const byv = new Map();
      for (const l of hit) { if (!byv.has(l.vendor)) byv.set(l.vendor, []); byv.get(l.vendor).push(l); }
      let full = [...byv.keys()].filter((v) => groups.every((g) => byv.get(v).some((l) => digits(l.rn).endsWith(g))));
      if (full.length > 1) full = full.filter((v) => subsetSum(byv.get(v), amt));
      const pool = full.length === 1 ? byv.get(full[0]) : (byv.size === 1 ? hit : []);
      if (pool.length) {
        let sub = subsetSum(pool, amt);
        const exact = !!sub;
        if (!sub && groups.length >= 2 && groups.every((g) => pool.filter((l) => digits(l.rn).endsWith(g)).length === 1)) sub = pool;
        if (sub) {
          sub.forEach((l) => { l.used = true; });
          Object.assign(r, { C: sub[0].vendor || r.C, G: sub[0].desc, H: sub.map((l) => l.rn).join(' / '), I: refsOf(year, sub),
            how: exact ? 'invoice-ref' : 'invoice-diff', diff: r2(amt - sub.reduce((s, l) => s + l.hkd, 0)) });
          continue;
        }
      }
    }
    // 1) 장부 1건: 금액 + (지급일 ±4일 또는 업체명 + 인보이스 날짜)
    if (!U.includes('ATM WITHDRAWAL')) {
      const near = (l) => l.pay && Math.abs(days(l.pay, d)) <= 4;
      const vend = (l) => meet(toks(l.vendor), toks(desc)) && l.inv && days(d, l.inv) >= -90 && days(d, l.inv) <= 5;
      const score = (l) => (near(l) ? 10 : 0) + (l.inv && days(d, l.inv) >= -90 && days(d, l.inv) <= 5 ? 3 : 0) + (meet(toks(l.vendor), toks(desc)) ? 5 : 0);
      const cands = ledger.filter((l) => !l.used && eq(l.hkd, amt) && (near(l) || vend(l)));
      if (cands.length) {
        const best = cands.reduce((a, b) => (score(b) > score(a) ? b : a));
        best.used = true;
        const yr = best.inv && +best.inv.slice(0, 4) >= 2024 && best.inv.slice(0, 4) <= year ? best.inv.slice(0, 4) : year;
        Object.assign(r, { C: best.vendor || r.C, G: best.desc, H: best.rn || '(NIL)', I: refOf(yr, best), how: near(best) ? 'ledger' : 'ledger-weak' });
        continue;
      }
      // 같은 업체 2건 합계 (지급일 미확인)
      const vs = ledger.filter((l) => !l.used && meet(toks(l.vendor), toks(desc)) && l.inv && days(d, l.inv) >= -90 && days(d, l.inv) <= 5);
      let pair = null;
      for (let i = 0; i < vs.length && !pair; i++) for (let j = i + 1; j < vs.length; j++) if (vs[i].vendor === vs[j].vendor && eq(vs[i].hkd + vs[j].hkd, amt)) { pair = [vs[i], vs[j]]; break; }
      if (pair) {
        pair.forEach((l) => { l.used = true; });
        Object.assign(r, { C: pair[0].vendor || r.C, G: pair[0].desc, H: pair.map((l) => l.rn).join(' / '), I: refsOf(year, pair), how: 'pair-weak' });
        continue;
      }
    }
    // 1-b) 투자 지급 1건: 금액 + 받는 사람(명의) 또는 은행 메모(DIVIDEND) + 입금일 ±5일(일자 미기재면 같은 달)
    const iv = invest.filter((p) => !p.used && eq(p.hkd, amt) && invNear(p, d, 5) && invWho(p, U))
      .sort((a, b) => (invWho(b, U) === 'name') - (invWho(a, U) === 'name'));
    if (iv.length) { iv[0].used = true; invFill(r, [iv[0]], desc); r.how = 'invest'; continue; }
    // 2) Patty Cash: 금액(±7일), 또는 Patty + 장부 1건 합계(사람 이름)
    const pc = patty.filter((p) => !p.used && Math.abs(days(p.date, d)) <= 7);
    const ex = pc.filter((p) => eq(p.hkd, amt)).sort((a, b) => ((meet(toks(b.desc), toks(desc)) || U.includes('PETTY')) - (meet(toks(a.desc), toks(desc)) || U.includes('PETTY'))) || Math.abs(days(a.date, d)) - Math.abs(days(b.date, d)));
    if (ex.length) {
      const p = ex[0]; p.used = true;
      const who = (p.desc + ' for').match(/(?:to|by)\s+(.+?)\s+for/i);
      Object.assign(r, { C: `${who ? who[1].trim() : r.C} for patty cash transfer pay back`, G: p.desc, H: '(NIL)', I: `Patty Cash (${ymd(p.date)})`, how: 'patty' });
      continue;
    }
    let pl = false;
    for (const p of pc.filter((p) => meet(toks(p.desc), toks(desc)))) {
      const rest = r2(amt - p.hkd);
      const l = ledger.find((l) => !l.used && eq(l.hkd, rest) && l.inv && days(d, l.inv) >= -90 && days(d, l.inv) <= 5);
      if (l) {
        p.used = l.used = true;
        Object.assign(r, { C: `${r.C} (patty cash + claim)`, G: `${p.desc} (${p.hkd}) + ${l.desc} (${l.hkd})`, H: l.rn || '(NIL)', I: `Patty Cash (${ymd(p.date)}) + ${refOf(year, l)}`, how: 'patty+ledger' });
        pl = true; break;
      }
    }
    if (pl) continue;
    // 3) Labour Cost 1건: 금액 + (이름 또는 계좌) / ATM이면 Cash 지급 + 지급일 ±3일
    const acct = digits((U.match(/CR TO ([\d-]+)/) || [])[1] || '');
    const lscore = (l) => {
      const nm = meet(toks(l.name.split('/')[0]), toks(desc));
      const ac = acct && digits(l.acct).includes(acct);
      const near = l.pay && Math.abs(days(l.pay, d)) <= 3;
      return nm || ac ? 3 : (U.includes('ATM') && /cash/i.test(l.acct) && near ? 2 : 0);
    };
    const lc = labour.filter((l) => !l.used && eq(l.hkd, amt) && l.mth && days(d, l.mth) >= 0 && days(d, l.mth) <= 60 && lscore(l) > 0)
      .sort((a, b) => lscore(b) - lscore(a) || Math.abs(days(a.pay || a.mth, d)) - Math.abs(days(b.pay || b.mth, d)));
    if (lc.length) {
      const l = lc[0]; l.used = true;
      Object.assign(r, { C: U.includes('WITHDRAWAL') ? `Cash Withdrawal for ${l.name}` : l.name,
        G: `${yyyymm(l.mth)} ${/Director/i.test(l.pos) ? 'Director Fee' : 'Payroll'}`, H: '(NIL)', I: `Labour Cost ${l.no}`, how: 'labour' });
    }
  }

  // ---- 2차: 여러 건 합계 ----
  const open = () => rows.map((r, k) => k).filter((k) => !rows[k].how && !FIXED_NAMES.has(rows[k].C) && rows[k].E);
  const acctVendor = new Map(); const acctNames = new Map();
  for (const r of rows) {
    const a = r.raw.match(/CR TO ([\d-]+)/);
    if (a && /^(ledger|invoice-ref)/.test(r.how)) { const k = digits(a[1]); if (!acctVendor.has(k)) acctVendor.set(k, new Set()); acctVendor.get(k).add(r.C.toUpperCase()); }
  }
  for (const l of labour) {
    for (const m of digits(l.acct).match(/\d{9,}/g) || []) {
      if (!acctNames.has(m)) acctNames.set(m, new Set());
      for (const w of l.name.match(/\(([A-Za-z]+)\)/g) || []) acctNames.get(m).add(w.replace(/[()]/g, '').toUpperCase());
      for (const w of toks(l.name.split('/')[0])) acctNames.get(m).add(w);
    }
  }
  const whoOf = (raw) => { const U = raw.toUpperCase(); return [U, digits((U.match(/CR TO ([\d-]+)/) || [])[1] || '')]; };
  // (a) Labour 분할 지급: 계좌란 "...($800); Cash ..." → 계좌 송금 + 나머지 ATM
  for (const l of labour) {
    const m = l.acct.match(/\(\$([\d,.]+)\)/);
    if (l.used || !m || !/cash/i.test(l.acct) || !l.pay) continue;
    const part = toNum(m[1]); const acc = digits((l.acct.match(/\d{3}-\d{6}-\d{3}/) || [''])[0]);
    const bank = open().find((k) => whoOf(rows[k].raw)[1] === acc && eq(rows[k].E, part) && Math.abs(days(rows[k].date, l.pay)) <= 3);
    if (bank === undefined) continue;
    const rest = r2(l.hkd - part);
    const atm = open().find((k) => k !== bank && rows[k].raw.includes('ATM') && eq(rows[k].E, rest) && days(rows[k].date, l.pay) >= 0 && days(rows[k].date, l.pay) <= 3);
    l.used = true;
    for (const [k, a, kind] of [[bank, part, '계좌 송금'], [atm, rest, '현금']]) {
      if (k === undefined) continue;
      Object.assign(rows[k], { G: `${l.name.slice(0, 60)} — ${l.pos} (총 ${l.hkd} 중 ${kind} ${a})`, H: '(NIL)', I: `Labour Cost ${l.no}`, how: 'labour-split' });
      if (kind === '현금') rows[k].C = `Cash Withdrawal for ${l.name.slice(0, 40)}`;
    }
  }
  // (b) 현금 지급(Labour 'Cash') = 지급일 0~3일 뒤 같은 날 ATM 합계
  for (const l of labour) {
    if (l.used || !l.pay || !/^cash/i.test(l.acct.trim())) continue;
    const byDay = new Map();
    for (const k of open()) if (rows[k].raw.includes('ATM') && days(rows[k].date, l.pay) >= 0 && days(rows[k].date, l.pay) <= 3) { const dd = rows[k].date; if (!byDay.has(dd)) byDay.set(dd, []); byDay.get(dd).push(k); }
    for (const dd of [...byDay.keys()].sort()) {
      const ks = byDay.get(dd).map((k) => ({ k, hkd: rows[k].E }));
      const f = subsetSum(ks, l.hkd);
      if (!f) continue;
      l.used = true;
      for (const { k } of f) Object.assign(rows[k], { C: `Cash Withdrawal for ${l.name.slice(0, 40)}`, G: `${l.pos} (총 ${l.hkd}, ATM ${f.length}건 합산)`, H: '(NIL)', I: `Labour Cost ${l.no}`, how: 'atm-group' });
      break;
    }
  }
  // (c) 같은 받는 사람 여러 건 → 은행 1줄 (각 지급일 ±7일)
  const ledgerOk = (l, U, a, d) => {
    if (l.used || !l.pay || Math.abs(days(l.pay, d)) > 7) return false;
    const V = l.vendor.toUpperCase();
    if (a) return (acctVendor.get(a)?.has(V)) || meet(toks(V), acctNames.get(a) || new Set());
    for (const [k, al] of Object.entries(ALIAS)) if (U.includes(k)) return al.some((x) => `${l.rem} ${l.acct}`.toUpperCase().includes(x.toUpperCase()));
    return meet(toks(V), toks(U.split('|')[0]));
  };
  const labOk = (l, U, a, d) => {
    if (l.used || !l.pay || Math.abs(days(l.pay, d)) > 7) return false;
    if (a) return digits(l.acct).includes(a);
    return meet(toks(l.name.split('/')[0]), toks(U.split('|')[0])) && !/cash/i.test(l.acct);
  };
  for (const k of open()) {
    const r = rows[k]; const [U, a] = whoOf(r.raw); const d = r.date; const year = d.slice(0, 4);
    if (U.includes('ATM')) continue;
    const f1 = subsetSum(ledger.filter((l) => ledgerOk(l, U, a, d)), r.E);
    if (f1) {
      f1.forEach((l) => { l.used = true; });
      Object.assign(r, { C: f1[0].vendor || r.C, G: f1.length === 1 ? f1[0].desc : `${f1[0].desc} 외 ${f1.length - 1}건`, H: f1.map((l) => l.rn).join(' / '), I: refsOf(year, f1), how: 'same-recipient', n: f1.length });
      continue;
    }
    // 같은 사람에게 급여 + 배당 등을 한 번에 보낸 경우: Labour + 투자 지급 섞어서 합계
    const mix = [...labour.filter((l) => labOk(l, U, a, d)).map((l) => ({ t: 'L', o: l, hkd: l.hkd })),
      ...invest.filter((p) => !p.used && invNear(p, d, 7) && invWho(p, U) === 'name').map((p) => ({ t: 'P', o: p, hkd: p.hkd }))];
    const fm = mix.some((x) => x.t === 'P') ? subsetSum(mix, r.E) : null;
    if (fm && fm.some((x) => x.t === 'P')) {
      fm.forEach((x) => { x.o.used = true; });
      const ls = fm.filter((x) => x.t === 'L').map((x) => x.o); const ps = fm.filter((x) => x.t === 'P').map((x) => x.o);
      invFill(r, ps, r.raw);
      if (ls.length) Object.assign(r, { G: `${r.G} + ${ls.map((l) => `${l.pos} ${l.hkd}`).join(' + ')}`, I: `${r.I}, Labour Cost ${ls.map((l) => l.no).join(', ')}`, H: `${r.H}, (NIL)` });
      r.how = 'same-recipient'; r.n = fm.length;
      continue;
    }
    const f2 = subsetSum(labour.filter((l) => labOk(l, U, a, d)), r.E);
    if (f2) {
      f2.forEach((l) => { l.used = true; });
      Object.assign(r, { C: f2[0].name, G: f2.map((l) => `${l.pos} ${l.hkd}`).join(' + '), H: '(NIL)', I: `Labour Cost ${f2.map((l) => l.no).join(', ')}`, how: 'same-recipient', n: f2.length });
    }
  }

  // ---- 상태 ----
  const atmDay = new Map();
  for (const r of rows) if (r.raw.includes('ATM')) { if (!atmDay.has(r.date)) atmDay.set(r.date, []); atmDay.get(r.date).push(r); }
  for (const r of rows) Object.assign(r, classify(r, atmDay));
  return { rows, leftover: { ledger: ledger.filter((l) => !l.used), labour: labour.filter((l) => !l.used), patty: patty.filter((p) => !p.used), invest: invest.filter((p) => !p.used) } };
}

function classify(r, atmDay) {
  const ok = (basis) => ({ status: '확인 완료', basis, note: '' });
  const chk = (basis, note) => ({ status: '확인 필요', basis, note });
  switch (r.how) {
    case '': return FIXED_NAMES.has(r.C) ? ok('은행 고정 항목') : chk('못 찾음', '장부·Labour·Patty·투자 지급에서 못 찾음');
    case 'rule': return ok('매출 입금 (Airwallex)');
    case 'invoice-ref': return ok('인보이스 번호 + 금액');
    case 'invoice-diff': return chk('인보이스 번호', `금액 차이 ${r.diff} (크레딧 노트?)`);
    case 'ledger': return ok('금액 + 지급일');
    case 'ledger-weak': return chk('금액 + 업체명', '장부 지급일이 은행 날짜와 다름');
    case 'pair-weak': return chk('같은 업체 2건 합계', '장부 지급일이 은행 날짜와 다름');
    case 'patty': return ok('Patty Cash 금액 + 날짜');
    case 'patty+ledger': return chk('Patty Cash + 장부 합계', '두 건 합산');
    case 'labour': return ok('Labour 금액 + 이름/계좌');
    case 'invest': return ok('투자 지급 금액 + 명의 + 입금일');
    case 'labour-split': return ok('Labour 분할 지급');
    case 'atm-group': return (atmDay.get(r.date) || []).every((x) => x.how === 'atm-group' && x.I === r.I)
      ? ok('현금 지급 = 그날 ATM 합계') : chk('현금 지급 = 그날 ATM 일부', '같은 날 다른 ATM도 있음');
    case 'same-recipient': return ok(`같은 받는 곳 ${r.n}건 합계 + 지급일`);
    default: return chk(r.how, '');
  }
}
