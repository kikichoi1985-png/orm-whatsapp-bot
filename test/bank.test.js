import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, toISO } from '../src/bankmatch.js';
import { planNew, parseBank, toSheetValues } from '../src/bankbook.js';
import { chunks } from '../src/bankflow.js';

const L = (o) => ({ tab: 'Purchase_Drink', no: '1', rn: '', inv: '2026-05-01', vendor: 'Jebsen', desc: 'Beer Kegs', hkd: 0, pay: null, acct: '', rem: '', ...o });

test('날짜 변환: 일련번호·yyyymmdd·문자열, 잘못된 날짜는 null', () => {
  assert.equal(toISO(46157), '2026-05-15');
  assert.equal(toISO(20260415), '2026-04-15');
  assert.equal(toISO('2026-04-15'), '2026-04-15');
  assert.equal(toISO('2026-10-41'), null);
});

test('장부 1건: 금액 + 지급일', () => {
  const { rows } = reconcile({ tx: [{ date: '2026-05-28', desc: 'CR TO 801-303330-001 | 20260430STAT(28MAY26)', wd: 8400 }],
    ledger: [L({ tab: 'Expenses (SG&A)', no: '20260231', vendor: 'Champion Group', desc: 'Rental', hkd: 8400, pay: '2026-05-28', rn: 'Basic_20260231' })], labour: [], patty: [] });
  assert.equal(rows[0].I, '2026 EXP (20260231)');
  assert.equal(rows[0].status, '확인 완료');
});

test('인보이스 번호 끝자리로 여러 건 합계, 금액이 다르면 확인 필요', () => {
  const ledger = [L({ no: '195', rn: '#40677630', hkd: 627 }), L({ no: '196', rn: '#40677789', hkd: 585 }), L({ no: '197', rn: '#40680142', hkd: 585 }),
    L({ no: '181', rn: '#40648564', hkd: 1250 }), L({ no: '182', rn: '#40652076', hkd: 2023 }), L({ no: '183', rn: '#40654482', hkd: 773 })];
  const { rows } = reconcile({ ledger, labour: [], patty: [], tx: [
    { date: '2026-05-18', desc: 'CR TO 511-862914-001 | 564 076 482 (17MAY26)', wd: 3996 },
    { date: '2026-05-26', desc: 'CR TO 511-862914-001 | INV40680142 (26MAY26)', wd: 585 },
    { date: '2026-05-26', desc: 'CR TO 511-862914-001 | 77630 77789 (23MAY26)', wd: 1212 }] });
  assert.equal(rows[0].I, '2026 PURD (181) (182) (183)');
  assert.equal(rows[0].status, '확인 필요');
  assert.equal(rows[1].I, '2026 PURD (197)');
  assert.equal(rows[2].I, '2026 PURD (195) (196)');
  assert.equal(rows[2].status, '확인 완료');
});

test('같은 사람 여러 건 합계 (Labour 계좌 일치), 이름 없이 날짜만 맞으면 매칭 안 함', () => {
  const labour = [
    { no: '#342', name: 'Junwoo, Choi (Jun)', mth: '2026-05-01', pos: 'Director Fee', hkd: 46000, pay: '2026-06-13', acct: 'SCBK / CHOI JUNWOO / 56286671091' },
    { no: '#343', name: 'Junwoo, Choi (Jun)', mth: '2026-05-01', pos: 'Bonus', hkd: 10000, pay: '2026-06-13', acct: 'SCBK / CHOI JUNWOO / 56286671091' },
    { no: '#400', name: 'Someone Else', mth: '2026-05-01', pos: 'PART TIME', hkd: 20400, pay: '2026-06-13', acct: 'Cash' }];
  const { rows } = reconcile({ ledger: [], patty: [], labour, tx: [
    { date: '2026-06-13', desc: 'CHOI JUNWOO | HC12661323784368 13JUN', wd: 56000 },
    { date: '2026-06-13', desc: 'KAVE GROUP LIMITED | HC12661323787292 13JUN', wd: 20400 }] });
  assert.equal(rows[0].I, 'Labour Cost #342, #343');
  assert.equal(rows[1].I, '');
  assert.equal(rows[1].status, '확인 필요');
});

test('현금 지급 = 그날 ATM 전부 합계', () => {
  const labour = [{ no: '#312', name: 'ALL STAFF BONUS', mth: '2026-05-05', pos: 'SPECIAL BONUS', hkd: 9500, pay: '2026-05-15', acct: 'Cash' }];
  const tx = [8000, 400, 400, 400, 300].map((wd) => ({ date: '2026-05-16', desc: 'ATM WITHDRAWAL (15MAY26)', wd }));
  const { rows } = reconcile({ ledger: [], patty: [], labour, tx });
  assert.ok(rows.every((r) => r.I === 'Labour Cost #312' && r.status === '확인 완료'));
});

test('Patty Cash: 금액 + 날짜 ±7일', () => {
  const { rows } = reconcile({ ledger: [], labour: [], tx: [{ date: '2026-05-27', desc: 'CR TO 835-349473-833 | PETTYCAS0525(27MAY26)', wd: 2000 }],
    patty: [{ row: 40, no: '', date: '2026-05-25', desc: 'Transfer to Ted Ko for Patty cash input', hkd: 2000 }] });
  assert.equal(rows[0].I, 'Patty Cash (20260525)');
  assert.equal(rows[0].C, 'Ted Ko for patty cash transfer pay back');
});

test('고정 항목과 Airwallex', () => {
  const { rows } = reconcile({ ledger: [], labour: [], patty: [], tx: [
    { date: '2026-05-26', desc: 'CHARGES | HC1 23MAY', wd: 5 },
    { date: '2026-05-26', desc: 'AIRWALLEX (HONG KONG | HC12652662993487 26MAY', dep: 547830.81 }] });
  assert.equal(rows[0].status, '확인 완료');
  assert.equal(rows[1].H, 'SR_20260526');
});

test('시트에 이미 있는 거래는 건너뛰고, 은행 날짜가 하루 늦은 것도 같은 거래로 본다', () => {
  const sheetRows = [[], [], [], [], [], ['No.'],
    ['#1', 46155, 'UBER', '', 133.28], ['#2', 46156, 'Keeta', '', 484], ['#3', 46156, 'Kave', '', 100669.6], [], ['#', 'Balance']];
  const bank = parseBank(sheetRows);
  assert.equal(bank.lastRow, 9); assert.equal(bank.lastNo, 3); assert.equal(bank.lastDate, '2026-05-14'); assert.equal(bank.balanceRow, 11);
  const tx = [{ date: '2026-05-13', desc: 'UBER', wd: 133.28 }, { date: '2026-05-14', desc: 'KAVE', wd: 100669.6 },
    { date: '2026-05-15', desc: 'KEETA', wd: 484 }, { date: '2026-05-15', desc: 'UBER', wd: 219.33 }];
  const p = planNew(tx, bank);
  assert.deepEqual(p.fresh.map((x) => x.wd), [219.33]);
  assert.equal(p.already.length, 3);
  const v = toSheetValues([{ date: '2026-05-15', C: 'UBER', D: '', E: 219.33, status: '확인 완료' }], 10, 4);
  assert.deepEqual(v[0].slice(0, 6), ['#4', '2026-05-15', 'UBER', '', 219.33, '=D10+F9-E10']);
});

test('긴 목록은 4,000자 이하로 나눈다', () => {
  const parts = chunks(Array.from({ length: 200 }, (_, i) => `${i}행 ${'x'.repeat(40)}`));
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 3800));
});

test('투자 지급(Investment Summary): 배당은 명의·은행 메모로, 급여와 한 번에 보낸 것도 합계로', async () => {
  const { parseInvestment } = await import('../src/bankbook.js');
  const rows = [['투자자', '명의'], ['KAVE', 'Ko Sungchan / Yim Sunjung'], ['JUN', 'Choi Junwoo'], ['SJ', 'Gerizim International Ltd'], ['합계'], [],
    ['회차', '기준월', '입금일', 'KAVE', 'JUN', 'SJ 배당', 'SJ 원금 반환', '회차 합계'],
    ['7차', 202604, 46160, 51000, 49500, 15000, 0, 115500], ['8차', 202605, '2026-06 (일자 미기재)', 20400, 19800, 6000, 0, 46200], ['합계']];
  const invest = parseInvestment(rows);
  assert.equal(invest.length, 6);
  const labour = [{ no: '#303', name: 'Junwoo, Choi (Jun)', mth: '2026-04-01', pos: 'Director Fee', hkd: 42000, pay: '2026-05-18', acct: 'SCBK / CHOI JUNWOO / 56286671091' }];
  const { rows: out } = reconcile({ ledger: [], patty: [], labour, invest, tx: [
    { date: '2026-05-18', desc: 'CHOI JUNWOO | HC1 18MAY', wd: 91500 },
    { date: '2026-05-18', desc: 'KAVE GROUP LIMITED | HC2 18MAY', wd: 51000 },
    { date: '2026-05-18', desc: 'CR TO 033-091562-838 | 2604DIVIDEND(18MAY26)', wd: 15000 },
    { date: '2026-06-13', desc: 'CHOI JUNWOO | HC3 13JUN', wd: 19800 }] });
  assert.equal(out[0].I, '#P&L (121), Labour Cost #303');
  assert.equal(out[1].I, '#P&L (120)');
  assert.equal(out[2].C, 'Gerizim International Ltd - 2604 Dividend');
  assert.equal(out[3].I, '#P&L (131)');
  assert.ok(out.every((r) => r.status === '확인 완료'));
});
