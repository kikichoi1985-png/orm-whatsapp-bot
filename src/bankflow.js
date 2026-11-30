// 회계 담당이 HSBC statement PDF를 보내면: 읽기 → 시트에 없는 거래만 골라 → 장부와 대조 → Bank Statement 탭에 적기 → 확인할 줄만 답장
import { parseHsbcStatement, looksLikeStatementText } from './bankpdf.js';
import { prepare, toSheetValues } from './bankbook.js';
import { PFX } from './bankmatch.js';

export const BANK_TAB = 'Bank Statement';
const TABS = [BANK_TAB, ...Object.keys(PFX), 'Labour Cost', 'Patty Cash Record', 'Investment Summary'];
const money = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const md = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;

/** PDF 첫 장 글자만 보고 은행 statement인지 판단 */
export async function isBankStatement(buf) {
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
    let t = '';
    for (let p = 1; p <= Math.min(2, pdf.numPages); p++) t += ' ' + (await (await pdf.getPage(p)).getTextContent()).items.map((i) => i.str).join(' ');
    return looksLikeStatementText(t) && /Business Direct|Account Activities|B\/F BALANCE/i.test(t);
  } catch { return false; }
}

/** 메시지를 4,000자 이하 묶음으로 */
export function chunks(lines, max = 3800) {
  const out = []; let cur = '';
  for (const l of lines) { if ((cur + '\n' + l).length > max && cur) { out.push(cur); cur = l; } else cur = cur ? `${cur}\n${l}` : l; }
  if (cur) out.push(cur);
  return out;
}

/**
 * @param bufs PDF 버퍼 배열 (여러 달을 한 번에 보내도 됨)
 * @returns {messages: string[], written: number}
 */
export async function runBankStatements({ sheets, bufs, dryRun = false }) {
  const parsed = [];
  for (const b of bufs) parsed.push(await parseHsbcStatement(b));
  const bad = parsed.filter((p) => !p.ok);
  if (bad.length) {
    return { written: 0, messages: [`🏦 은행 statement를 정확히 읽지 못해서 시트에 적지 않았어요.\n${bad.map((p) => `- ${p.statementDate || '날짜 미상'}: ${p.problems.slice(0, 3).join(', ') || '거래를 찾지 못함'}`).join('\n')}\nPDF 원본(은행에서 내려받은 파일)인지 확인해 주세요.`] };
  }
  parsed.sort((a, b) => (a.tx[0]?.date || '').localeCompare(b.tx[0]?.date || ''));
  const tx = parsed.flatMap((p) => p.tx);
  const tabs = await sheets.readTabsRaw(TABS);
  if (!tabs[BANK_TAB]?.length) return { written: 0, messages: [`장부 시트에 '${BANK_TAB}' 탭이 없어요.`] };
  const { bank, plan, rows } = prepare({ tabs, tx });
  const head = [`🏦 은행 statement ${parsed.length}건 확인 (${parsed.map((p) => p.statementDate.slice(0, 7)).join(', ')}) — 은행 합계·건수와 일치`];
  const warn = plan.missingBefore.length
    ? [`⚠️ 시트 마지막 날짜(${md(bank.lastDate)}) 이전인데 시트에 없는 은행 거래 ${plan.missingBefore.length}건 — 새로 적지 않았어요. 금액이 다르게 적혔는지 확인해 주세요:`,
      ...plan.missingBefore.slice(0, 15).map((x) => `  ${md(x.date)} ${x.desc.split('|').pop().trim()} ${money(x.wd || x.dep)}${x.wd ? ' 출금' : ' 입금'}`)]
    : [];
  // statement가 시트 마지막 날짜 뒤부터 시작하면 그 사이 거래가 빠진다 → 이전 달 statement부터
  const from = parsed[0].openingDate;
  let lastSt = '';
  try { lastSt = String((await sheets.getConfig())?.BANK_STATEMENT_LAST || '').trim(); } catch { /* Config 없음 */ }
  const continues = lastSt && from && from <= lastSt; // 지난번 statement 바로 다음 달
  if (bank.lastDate && from && from > bank.lastDate && !continues) {
    return { written: 0, messages: [[...head, `시트는 ${md(bank.lastDate)}까지 적혀 있는데, 이 statement는 ${md(from)} 이후 거래부터 있어요. 그 사이 내역이 빠지지 않도록 이전 달 statement를 먼저(또는 함께) 보내 주세요. 시트는 바꾸지 않았어요.`].join('\n')] };
  }
  if (!rows.length) return { written: 0, messages: [[...head, `새로 적을 거래가 없어요. 시트에 이미 ${md(bank.lastDate)}까지 들어가 있어요.`, ...warn].join('\n')] };

  const startRow = bank.lastRow + 1; const startNo = bank.lastNo + 1;
  const values = toSheetValues(rows, startRow, startNo);
  const endRow = startRow + rows.length - 1;
  let sheetBal = null;
  if (!dryRun) {
    await sheets.insertBankRows(BANK_TAB, bank.lastRow, values);
    sheetBal = Number(await sheets.cellValue(`'${BANK_TAB}'!F${endRow}`));
    await sheets.setConfig('BANK_STATEMENT_LAST', parsed.at(-1).statementDate).catch(() => {});
  }
  const bankBal = parsed.at(-1).closing;
  const review = rows.map((r, i) => ({ ...r, row: startRow + i })).filter((r) => r.status === '확인 필요');
  const okN = rows.length - review.length;
  const summary = [
    ...head,
    `✅ ${BANK_TAB} 탭 ${startRow}~${endRow}행에 ${rows.length}줄 적었어요 (#${startNo}~#${startNo + rows.length - 1}, ${md(rows[0].date)}~${md(rows.at(-1).date)}).`,
    plan.already.length ? `   이미 시트에 있던 거래 ${plan.already.length}건은 건너뛰었어요.` : '',
    `- 확인 완료 ${okN}줄 / 확인 필요 ${review.length}줄 (K열에 "확인 필요" 표시)`,
    sheetBal !== null && Number.isFinite(sheetBal)
      ? (Math.abs(sheetBal - bankBal) < 0.005 ? `- 잔액: 시트와 은행 모두 ${money(bankBal)} ✔︎` : `- 잔액: 은행 ${money(bankBal)} / 시트 ${money(sheetBal)} → 차이 ${money(sheetBal - bankBal)} (이전 행에서부터 있던 차이일 수 있어요)`)
      : `- 은행 마지막 잔액 ${money(bankBal)}`,
    ...warn,
  ].filter(Boolean);
  const groups = new Map();
  for (const r of review) { const k = r.note || r.basis; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
  const lines = ['📋 확인 필요 목록 (행 · 날짜 · 은행 내역 · 금액)'];
  for (const [k, rs] of groups) {
    lines.push('', `▪︎ ${k} (${rs.length})`);
    for (const r of rs) lines.push(`${r.row}행 ${md(r.date)} ${r.raw.replace(/\s*\|\s*HC\d+.*$/, '').replace(/\(\d\d[A-Z]{3}\d\d\)/g, '').replace(/\s+/g, ' ').trim().slice(0, 40)} ${money(r.E || r.D)}${r.I ? ` → ${r.I}` : ''}`);
  }
  return { written: rows.length, messages: [summary.join('\n'), ...(review.length ? chunks(lines) : [])] };
}
