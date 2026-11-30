// Bank Statement 탭 읽기/쓰기 계획 — 시트 값(2차원 배열)만 다루는 순수 함수
import { PFX, toISO, toNum, days, reconcile } from './bankmatch.js';

const isSample = (a) => /^sample/i.test(String(a ?? '').trim());
const str = (v) => String(v ?? '').trim();

export function parseLedgerTab(tab, rows) {
  const out = [];
  for (let i = 5; i < rows.length; i++) {
    const r = rows[i] || []; const a = str(r[0]);
    if (isSample(a)) break;
    if (!a.startsWith('#')) continue;
    const hkd = toNum(r[8]) ?? toNum(r[7]);
    if (hkd === null) continue;
    out.push({ tab, no: a.slice(1), rn: str(r[2]), inv: toISO(r[3]), vendor: str(r[4]), desc: str(r[6]), hkd: Math.round(hkd * 100) / 100, pay: toISO(r[9]), acct: str(r[10]), rem: str(r[11]) });
  }
  return out;
}
export function parseLabour(rows) {
  const out = [];
  for (let i = 3; i < rows.length; i++) {
    const r = rows[i] || []; const a = str(r[0]);
    if (!a.startsWith('#')) continue;
    const mth = toISO(r[1]); const hkd = toNum(r[8]);
    if (!mth || hkd === null) continue;
    out.push({ no: a, mth, name: str(r[2]), pos: str(r[3]), hkd: Math.round(hkd * 100) / 100, acct: str(r[9]), pay: toISO(r[10]) });
  }
  return out;
}
export function parsePatty(rows) {
  const out = [];
  for (let i = 4; i < rows.length; i++) {
    const r = rows[i] || [];
    const date = toISO(r[1]); const hkd = toNum(r[4]) ?? toNum(r[3]);
    if (!date || hkd === null) continue;
    out.push({ row: i + 1, no: str(r[0]), date, desc: str(r[2]), hkd });
  }
  return out;
}
/**
 * Investment Summary 탭 '회차별 지급 내역' → 투자자별 지급 1건씩
 * 투자자 명의는 위쪽 '투자자별 현황' 표(투자자 코드 → 명의)에서 가져온다.
 */
export function parseInvestment(rows) {
  const names = {}; const out = [];
  let i = 0;
  for (; i < rows.length; i++) {
    const r = rows[i] || [];
    if (str(r[0]) === '투자자' && /명의/.test(str(r[1]))) {
      for (let j = i + 1; j < rows.length && str(rows[j]?.[0]) && str(rows[j][0]) !== '합계'; j++) names[str(rows[j][0])] = str(rows[j][1]);
    }
    if (str(r[0]) === '회차' && /입금일/.test(str(r[2]))) break;
  }
  if (i >= rows.length) return out;
  const head = rows[i].map(str);
  const cols = [];
  head.forEach((h, c) => {
    if (c < 3 || !h || /합계|비고/.test(h)) return;
    const code = h.split(/\s+/)[0];
    cols.push({ c, code, kind: /원금/.test(h) ? '원금 반환' : '배당', label: h });
  });
  for (let k = i + 1; k < rows.length; k++) {
    const r = rows[k] || []; const a = str(r[0]);
    if (!a || a === '합계' || !/차$/.test(a)) break;
    const date = toISO(r[2]);
    const month = date ? date.slice(0, 7) : (str(r[2]).match(/(\d{4})-(\d{2})/) || [])[0] || null;
    for (const col of cols) {
      const hkd = toNum(r[col.c]);
      if (!hkd) continue;
      out.push({ round: a, roundNo: parseInt(a, 10), idx: [...new Set(cols.map((x) => x.code))].indexOf(col.code), ym: str(r[1]).replace(/\.0+$/, ''), date, month, code: col.code, name: names[col.code] || col.code, kind: col.kind, hkd: Math.round(hkd * 100) / 100 });
    }
  }
  return out;
}

/** Bank Statement 탭: 데이터 행, 이미 쓴 참조, 마지막 행/번호/날짜, Balance 행 */
export function parseBank(rows) {
  const data = []; const used = { ledger: new Set(), labour: new Set(), invest: new Set() };
  let balanceRow = 0;
  for (let i = 6; i < rows.length; i++) {
    const r = rows[i] || [];
    if (isSample(r[0])) break;
    if (/^balance$/i.test(str(r[1])) && !balanceRow) { balanceRow = i + 1; continue; }
    if (!/^#\d+$/.test(str(r[0]))) continue;
    const dep = toNum(r[3]); const wd = toNum(r[4]);
    data.push({ row: i + 1, no: Number(str(r[0]).slice(1)), date: toISO(r[1]), dep, wd });
    const ref = str(r[8]);
    for (const m of ref.matchAll(/(EXP|PURF|PURD)((?:\s*\(\d+\))+)/g)) for (const n of m[2].matchAll(/\((\d+)\)/g)) used.ledger.add(`${m[1]}|${n[1]}`);
    if (/Labour/i.test(ref)) for (const n of ref.matchAll(/#(\d+)/g)) used.labour.add(`#${n[1]}`);
    // 배당: 기존 관행 '#P&L (회차+5)(투자자 순번)' 예) 6차 JUN → #P&L (111)
    for (const m of ref.matchAll(/P&L \((\d{2,3})\)/g)) { const n = Number(m[1]); used.invest.add(`${Math.floor(n / 10) - 5}|${n % 10}|배당`); }
    for (const m of ref.matchAll(/Investment (\d+)차 [A-Z]+ 원금 \((\d)\)/g)) used.invest.add(`${m[1]}|${m[2]}|원금 반환`);
  }
  const last = data.at(-1) || { row: 6, no: 0, date: null };
  return { data, used, lastRow: last.row, lastNo: Math.max(0, ...data.map((d) => d.no)), lastDate: data.map((d) => d.date).filter(Boolean).sort().at(-1) || null, balanceRow };
}

/**
 * statement 거래 중 시트에 아직 없는 것만 고른다.
 *  - 시트 마지막 날짜 이후 거래가 기본 대상
 *  - 단, 시트 끝 무렵(마지막 날짜 3일 이내)에 이미 적힌 같은 금액 행이 남아 있으면 이미 기록된 것으로 본다 (은행 날짜가 하루 늦게 찍히는 경우)
 *  - 마지막 날짜 이전인데 시트에 없는 거래는 '이전 날짜 누락'으로만 알린다
 */
export function planNew(tx, bank) {
  const { lastDate } = bank;
  if (!lastDate) return { fresh: tx, already: [], missingBefore: [] };
  const from = tx[0]?.date;
  const pool = bank.data.filter((d) => d.date && d.date >= from).map((d) => ({ ...d, taken: false }));
  const same = (x, d) => (x.dep ? d.dep && Math.abs(d.dep - x.dep) < 0.005 : d.wd && Math.abs(d.wd - x.wd) < 0.005);
  const already = []; const missingBefore = []; const fresh = [];
  for (const x of tx.filter((t) => t.date <= lastDate)) {
    const hit = pool.find((d) => !d.taken && same(x, d) && Math.abs(days(d.date, x.date)) <= 3);
    if (hit) { hit.taken = true; already.push(x); } else missingBefore.push(x);
  }
  for (const x of tx.filter((t) => t.date > lastDate)) {
    const hit = pool.find((d) => !d.taken && same(x, d) && days(lastDate, d.date) <= 3 && days(x.date, d.date) >= 0 && days(x.date, d.date) <= 3);
    if (hit) { hit.taken = true; already.push(x); } else fresh.push(x);
  }
  return { fresh, already, missingBefore };
}

/** 대조 결과 → 시트에 쓸 A~K 값 (USER_ENTERED) */
export function toSheetValues(rows, startRow, startNo) {
  const safe = (s) => (/^[=+@]/.test(String(s)) ? `'${s}` : s);
  return rows.map((r, i) => {
    const R = startRow + i;
    return [`#${startNo + i}`, r.date, safe(r.C), r.D === '' ? '' : r.D, r.E === '' ? '' : r.E, `=D${R}+F${R - 1}-E${R}`,
      safe(r.G || ''), safe(r.H || ''), safe(r.I || ''), r.J || '', r.status === '확인 필요' ? `확인 필요: ${r.note || r.basis}` : ''];
  });
}

/** 탭 값들 → 대조 결과까지 한 번에 */
export function prepare({ tabs, tx }) {
  const bank = parseBank(tabs['Bank Statement']);
  const plan = planNew(tx, bank);
  const ledger = Object.keys(PFX).flatMap((t) => parseLedgerTab(t, tabs[t] || []));
  const res = reconcile({ tx: plan.fresh, ledger, labour: parseLabour(tabs['Labour Cost'] || []), patty: parsePatty(tabs['Patty Cash Record'] || []),
    invest: parseInvestment(tabs['Investment Summary'] || []), usedRefs: bank.used });
  return { bank, plan, ...res };
}
