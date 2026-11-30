// HSBC Business Direct 월별 statement(PDF) → 거래 목록
// 열 위치(x, PDF pt)로 날짜·내역·입금·출금·잔액을 나눈다. 잔액 흐름으로 검증한다.
const MON = Object.fromEntries('Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').map((m, i) => [m, i + 1]));
const NUM = /^\d{1,3}(,\d{3})*\.\d{2}$/;
const num = (s) => Number(String(s).replace(/,/g, ''));
const pad = (n) => String(n).padStart(2, '0');

async function loadPdf(buf) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: 0 }).promise;
}

/** 페이지의 글자 조각 → [{text,x0,x1,top}] (공백으로 단어 분리) */
async function words(page) {
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const out = [];
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    const x = it.transform[4]; const top = vp.height - it.transform[5];
    const w = it.width; const per = it.str.length ? w / it.str.length : 0;
    let pos = 0;
    for (const part of it.str.split(/(\s+)/)) {
      if (part.trim()) out.push({ text: part, x0: x + pos * per, x1: x + (pos + part.length) * per, top });
      pos += part.length;
    }
  }
  return out;
}

export function looksLikeStatementText(t) {
  return /HSBC/i.test(t) && /(Statement|B\/F BALANCE)/i.test(t) && /Withdrawal/i.test(t);
}

/**
 * @returns {{account, statementDate, opening, closing, tx:[{date,desc,dep,wd,bal}], totals, ok, problems:[]}}
 */
export async function parseHsbcStatement(buf) {
  const pdf = await loadPdf(buf);
  const first = await pdf.getPage(1);
  const firstText = (await first.getTextContent()).items.map((i) => i.str).join(' ');
  const sd = firstText.match(/(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d\d)/);
  const MONL = { January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, August: 8, September: 9, October: 10, November: 11, December: 12 };
  const stYear = sd ? Number(sd[3]) : new Date().getFullYear();
  const stMonth = sd ? MONL[sd[2]] : 12;
  const account = (firstText.match(/Number\s*:\s*([\d-]{10,})/) || [])[1] || '';
  const yearOf = (m) => (m > stMonth ? stYear - 1 : stYear);

  const totalsPos = {};
  const tx = []; let date = null; let desc = []; let opening = null; let openingDate = null;
  for (let p = 2; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const ws = await words(page);
    // 표 머리글: 같은 줄에 Deposit·Withdrawal·Balance가 있는 줄
    const hdr = ws.filter((w) => w.text === 'Withdrawal' && ws.some((v) => v.text === 'Balance' && Math.abs(v.top - w.top) < 2));
    if (!hdr.length) continue;
    const ytop = Math.min(...hdr.map((w) => w.top)) + 8;
    // 마지막 장 합계 줄 (라벨 오른쪽 숫자)
    for (const w of ws) {
      if (!/^(Deposits:|Withdrawals:|Amount:)$/.test(w.text)) continue;
      const prev = ws.filter((v) => Math.abs(v.top - w.top) < 2 && v.x0 < w.x0).sort((a, b) => b.x0 - a.x0)[0]?.text || '';
      const lab = w.text === 'Amount:' ? `${prev} Amount:` : `No. of ${w.text}`;
      const nxt = ws.filter((v) => Math.abs(v.top - w.top) < 2 && v.x0 > w.x0 && /^[\d,]+(\.\d\d)?$/.test(v.text)).sort((a, b) => a.x0 - b.x0)[0];
      if (!nxt) continue;
      const v = num(nxt.text);
      if (/No\. of Deposits:/.test(lab)) totalsPos.nDep = v; else if (/No\. of Withdrawals:/.test(lab)) totalsPos.nWd = v;
      else if (/Deposit Amount:/.test(lab)) totalsPos.dep = v; else if (/Withdrawal Amount:/.test(lab)) totalsPos.wd = v;
    }
    const stop = Math.min(...ws.filter((w) => /^(Total|TotalNo\.of|The)/.test(w.text) && w.top > ytop).map((w) => w.top), 1e9);
    const lines = new Map();
    for (const w of ws.filter((w) => w.top > ytop && w.top < stop - 1)) {
      const k = Math.round(w.top / 2);
      if (!lines.has(k)) lines.set(k, []);
      lines.get(k).push(w);
    }
    for (const k of [...lines.keys()].sort((a, b) => a - b)) {
      const L = lines.get(k).sort((a, b) => a.x0 - b.x0);
      const d = L.filter((w) => w.x0 < 95).map((w) => w.text);
      if (d.length >= 2 && MON[d[1]] && /^\d{1,2}$/.test(d[0])) date = `${yearOf(MON[d[1]])}-${pad(MON[d[1]])}-${pad(d[0])}`;
      const text = L.filter((w) => w.x0 >= 95 && w.x0 < 330 && !/[一-鿿]/.test(w.text)).map((w) => w.text);
      const amts = L.filter((w) => NUM.test(w.text) && w.x0 > 330);
      if (text.length) desc.push(text.join(' '));
      let dep = null; let wd = null; let bal = null;
      for (const a of amts) {
        const v = num(a.text);
        if (a.x1 < 400) dep = v; else if (a.x1 < 480) wd = v; else bal = v;
      }
      if (dep !== null || wd !== null) { tx.push({ date, desc: desc.slice(-2).join(' | '), dep, wd, bal }); desc = []; }
      else if (bal !== null) { if (desc.length && /B\/F/.test(desc.at(-1)) && opening === null) { opening = bal; openingDate = date; } desc = []; }
    }
  }
  // 검증: 잔액 흐름 + 은행이 적어 준 합계
  const problems = [];
  let b = opening ?? 0;
  for (const x of tx) {
    b = Math.round((b + (x.dep || 0) - (x.wd || 0)) * 100) / 100;
    if (x.bal !== null && Math.abs(b - x.bal) > 0.005) { problems.push(`잔액 불일치 ${x.date} ${x.desc}`); b = x.bal; }
  }
  const totals = { nDep: totalsPos.nDep ?? null, nWd: totalsPos.nWd ?? null, dep: totalsPos.dep ?? null, wd: totalsPos.wd ?? null };
  const sum = (k) => Math.round(tx.reduce((s, x) => s + (x[k] || 0), 0) * 100) / 100;
  if (totals.nDep !== null && totals.nDep !== tx.filter((x) => x.dep).length) problems.push(`입금 건수 ${tx.filter((x) => x.dep).length} ≠ 은행 ${totals.nDep}`);
  if (totals.nWd !== null && totals.nWd !== tx.filter((x) => x.wd).length) problems.push(`출금 건수 ${tx.filter((x) => x.wd).length} ≠ 은행 ${totals.nWd}`);
  if (totals.dep !== null && Math.abs(totals.dep - sum('dep')) > 0.005) problems.push(`입금 합계 ${sum('dep')} ≠ 은행 ${totals.dep}`);
  if (totals.wd !== null && Math.abs(totals.wd - sum('wd')) > 0.005) problems.push(`출금 합계 ${sum('wd')} ≠ 은행 ${totals.wd}`);
  if (opening === null) problems.push('시작 잔액(B/F BALANCE)을 찾지 못함');
  return { account, openingDate, statementDate: sd ? `${stYear}-${pad(stMonth)}-${pad(sd[1])}` : '', opening, closing: b, tx, totals, ok: !problems.length && tx.length > 0, problems };
}
