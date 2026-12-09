// 가짜 WhatsApp / Claude / Sheets / 환율로 실제 대화 흐름을 끝까지 시뮬레이션
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createBot, isCancelText, isAckText } from '../src/flow.js';
import { parseWebhook, verifySignature } from '../src/whatsapp.js';
import { CATEGORIES } from '../src/rules.js';

const STAFF = '85291110000';   // 한상훈 매니져님 (직원)
const ACCT = '85292220000';    // 고성찬 (회계)

function harness(extractImpl, { approvers = true, fxImpl, failWindow = false, ledgerSeed = {}, batchMs = 0, drive = null, forward = false, autoPay = true } = {}) {
  const sent = [];
  const tabs = Object.fromEntries(Object.values(CATEGORIES).map((t) => [t, [['No.'], ...(ledgerSeed[t] || [])]]));
  const log = [];
  let windowClosed = failWindow;
  const wa = {
    sendText: async (to, body) => sent.push({ to, kind: 'text', body }),
    sendButtons: async (to, body, buttons) => {
      if (windowClosed && to === ACCT) { const e = new Error('Re-engagement message'); e.code = 131047; throw e; }
      sent.push({ to, kind: 'buttons', body, buttons });
    },
    sendList: async (to, body, _b, rows) => sent.push({ to, kind: 'list', body, rows }),
    sendTemplate: async (to, name) => sent.push({ to, kind: 'template', name }),
    markRead: () => {},
    downloadMedia: async (id) => ({ base64: 'AAAA', mimeType: String(id).startsWith('pdf') ? 'application/pdf' : 'image/jpeg' }),
  };
  if (forward) {
    let up = 0;
    Object.assign(wa, {
      uploadMedia: async (f, filename) => { sent.push({ kind: 'upload', filename }); return `up${++up}`; },
      sendImage: async (to, id, caption) => sent.push({ to, kind: 'image', id, caption }),
      sendDocument: async (to, id, filename, caption) => sent.push({ to, kind: 'document', id, filename, caption }),
    });
  }
  const rowsOf = (tab) => tabs[tab].map((r, i) => ({ r, i })).filter(({ r }) => String(r[0]).startsWith('#')).map(({ r, i }) => ({
    tab, rowNumber: i + 1, no: r[0], file: r[1], receiptNo: r[2], date: r[3], vendor: r[4], currency: r[5], details: r[6], amount: r[7], hkd: r[8], payDate: r[9], account: r[10], ref: r[11] || '',
  }));
  const sheets = {
    getStaff: async () => [
      { phone: STAFF, name: '한상훈 매니져님', role: '직원' },
      ...(approvers ? [{ phone: ACCT, name: '고성찬 이사', role: '회계' }] : [{ phone: ACCT, name: '고성찬 이사', role: '직원' }]),
    ],
    getVendors: async () => [{ name: 'Classic Fine Foods', aliases: ['CFF'], type: 'Food' }],
    getConfig: async () => ({ FILE_LABEL: '오름 {year} 매입 인보이스 모음', REF_PREPAID: '{name} 선지불, 추후 입금 해야함', REF_PAID: '{name} 대표 선지불, 추후 입금완료' }),
    listLedger: async () => Object.keys(tabs).flatMap(rowsOf),
    findSavedBySource: async (mid) => { const r = log.filter((x) => x.원메시지ID === mid && x.상태 === '저장').at(-1); return r ? { tab: r.시트, no: r['No.'], id: r.처리ID } : null; },
    updatePattyRemark: async (no, remark) => { const r = (tabs['Patty Cash Record'] || []).find((x) => x[0] === no); if (!r) return null; r[5] = remark; return r; },
    listPatty: async () => (tabs['Patty Cash Record'] || []).slice(1).map((r, i) => ({ rowNumber: i + 2, no: r[0], date: r[1], desc: r[2], amount: r[4], remark: r[5] })),
    columnA: async (tab) => (tabs[tab] ||= [['No.']]).map((r) => r[0]),
    insertLedgerRow: async (tab, values) => { (tabs[tab] ||= [['No.']]).push([...values]); return tabs[tab].length; },
    updateLedgerRow: async (tab, rowNumber, vals) => { tabs[tab][rowNumber - 1] = [tabs[tab][rowNumber - 1][0], ...vals]; },
    updateRef: async (tab, rowNumber, ref) => { tabs[tab][rowNumber - 1][11] = ref; },
    updatePaid: async (tab, rowNumber, { paidDate, account, ref }) => { const r = tabs[tab][rowNumber - 1]; r[9] = paidDate; if (account) r[10] = account; r[11] = ref; },
    appendLog: async (o) => { log.push(o); },
  };
  const fx = { cnyToHkd: fxImpl || (async () => ({ rate: 1.10238, source: '네이버 매매기준율 테스트' })) };
  const calls = [];
  // 기존 시나리오는 결제 수단 질문 없이 진행 (결제 수단을 따로 다루는 테스트는 autoPay:false)
  const withPay = (o) => (o && typeof o === 'object' && o.payment_method === undefined ? { ...o, payment_method: 'FPS 이체', ...(Array.isArray(o.receipts) ? { receipts: o.receipts.map((r) => ({ payment_method: 'FPS 이체', ...r })) } : {}) } : o);
  const extract = async (args) => { calls.push(args); const o = await extractImpl(args, calls.length); return autoPay ? withPay(o) : o; };
  const bot = createBot({ wa, extract, sheets, fx, drive, approvalTemplate: 'approval_ping', log: { warn() {}, error() {} }, batchMs });
  let n = 0;
  const send = (m, from = STAFF) => bot.handle({ id: 'm' + (++n), from, name: 'wa-profile', type: 'text', ...m });
  const lastTo = (to, kind) => sent.filter((s) => s.to === to && (!kind || s.kind === kind)).at(-1);
  return { bot, sent, tabs, log, calls, send, lastTo, openWindow: () => { windowClosed = false; } };
}

const CFF = {
  readable: true, doc_type: 'invoice', date: '2026-10-20', vendor: 'CLASSIC FINE FOODS (HK) LTD', receipt_no: 'INV-208431', currency: 'HKD', total: 1075,
  items: [
    { name: 'Unsalted Butter 1kg', qty: '2', amount: 336, category: 'Food' },
    { name: 'Whipping Cream', qty: '3', amount: 255, category: 'Food' },
    { name: 'San Pellegrino', qty: '24', amount: 186, category: 'Drink' },
  ],
};
const IMG = { type: 'image', mediaId: 'media1', mimeType: 'image/jpeg' };

test('직원 영수증(선지불) → 회계 승인 → 장부 저장 → 입금완료 보고 → 회계 확인 → REF 갱신', async () => {
  const h = harness(() => CFF, { ledgerSeed: { Purchase_Food: [['#292', 'x', 'OLD-1', 20260921, 'Wah Kee', 'HKD', 'Food', 100, 100, '', '', '']] } });
  await h.send({ ...IMG, text: '선지불 급하게 샀어요' });

  const card = h.lastTo(ACCT, 'buttons');
  assert.match(card.body, /승인 요청\*/);
  assert.match(card.body, /올린 사람: 한상훈 매니져님/);
  assert.match(card.body, /시트: Purchase_Food/);
  assert.match(card.body, /한상훈 매니져님 선지불, 추후 입금 해야함/);
  assert.match(h.lastTo(STAFF).body, /회계 담당 승인 후 장부에 저장/);
  assert.equal(h.tabs.Purchase_Food.length, 2, '승인 전에는 저장하지 않음 (D06)');

  // 직원은 승인 못 함
  await h.send({ type: 'interactive', replyId: card.buttons[0].id });
  assert.match(h.lastTo(STAFF).body, /회계 담당만/);

  await h.send({ type: 'interactive', replyId: card.buttons[0].id }, ACCT);
  const row = h.tabs.Purchase_Food.at(-1);
  assert.equal(row[0], '#293', 'D07 기존 마지막 번호 다음');
  assert.equal(row[1], `오름 ${new Date().getFullYear()} 매입 인보이스 모음`);
  assert.deepEqual(row.slice(2, 9), ['#INV-208431', 20261020, 'CLASSIC FINE FOODS (HK) LTD', 'HKD', 'Unsalted Butter 1kg x2, Whipping Cream x3, San Pellegrino x24', 1075, 1075]);
  assert.equal(row[11], '한상훈 매니져님 선지불, 추후 입금 해야함');
  assert.match(h.lastTo(STAFF).body, /회계 승인 완료 — Purchase_Food #293/);
  assert.equal(h.log.at(-1).상태, '저장');
  assert.equal(h.log.at(-1).승인자, '고성찬 이사');

  await h.send({ text: '#293 입금완료', timestamp: Date.UTC(2026, 9, 27, 17, 30) }); // 홍콩 10/28 01:30
  const pc = h.lastTo(ACCT, 'buttons');
  assert.match(pc.body, /입금완료 확인/);
  assert.equal(row[11], '한상훈 매니져님 선지불, 추후 입금 해야함', '회계 확인 전에는 그대로');
  await h.send({ type: 'interactive', replyId: pc.buttons[0].id }, ACCT);
  assert.equal(h.tabs.Purchase_Food.at(-1)[11], '한상훈 매니져님 대표 선지불, 추후 입금완료');
  assert.equal(h.tabs.Purchase_Food.at(-1)[9], 20261028, '지급일 = 입금완료 메시지의 홍콩 날짜');
  assert.match(pc.body, /지급일: 2026-10-28/);
  assert.match(h.lastTo(STAFF).body, /반영됐어요/);
});

test('번호 없는 경비 영수증 → Basic_ 번호, Expenses 연도 번호', async () => {
  const h = harness(() => ({ readable: true, doc_type: 'receipt', date: '2026-10-22', vendor: 'monolab', receipt_no: '', currency: 'HKD', total: 105, items: [{ name: 'Latte', qty: '3', amount: 105, category: 'Other' }] }),
    { ledgerSeed: { 'Expenses (SG&A)': [['#20260403']] } });
  await h.send({ ...IMG });
  const card = h.lastTo(ACCT, 'buttons');
  assert.match(card.body, /Basic_번호/);
  await h.send({ type: 'interactive', replyId: card.buttons[0].id }, ACCT);
  const year = new Date(Date.now() + 8 * 3600e3).getUTCFullYear();
  const row = h.tabs['Expenses (SG&A)'].at(-1);
  const expected = year === 2026 ? '#20260404' : `#${year}0001`;
  assert.equal(row[0], expected);
  assert.equal(row[2], `Basic_${expected.slice(1)}`);
  assert.equal(row[11], '');
});

test('판독 불가 → 올린 사람에게 질문 → 답변 반영 → 승인 요청', async () => {
  const h = harness((args, n) => n === 1
    ? { readable: false, question: '총액이 흐려요. 얼마였나요?', items: [] }
    : { ...CFF, total: Number(args.answers[0].replace(/\D/g, '')) });
  await h.send({ ...IMG, mimeType: 'image/png' });
  assert.match(h.lastTo(STAFF).body, /총액이 흐려요/);
  assert.equal(h.lastTo(ACCT), undefined, '질문 단계에서는 회계에 보내지 않음');
  await h.send({ text: '1200' });
  assert.deepEqual(h.calls[1].answers, ['1200']);
  assert.match(h.lastTo(ACCT, 'buttons').body, /HKD 1,200.00/);
});

test('CNY: 네이버 환율 실패 → 승인 막힘 → 회계가 HKD 직접 입력 → 옛 카드 무효 → 새 카드로 저장', async () => {
  const h = harness(() => ({ readable: true, doc_type: 'receipt', date: '2026-06-07', vendor: 'Railway12306', receipt_no: 'E123', currency: 'CNY', total: 664.35, items: [{ name: 'HK-Guangzhou train', qty: '3', amount: 664.35, category: 'Other' }] }),
    { fxImpl: async () => { throw new Error('down'); } });
  await h.send({ ...IMG });
  const v1 = h.lastTo(ACCT, 'buttons');
  assert.match(v1.body, /네이버 환율 조회 실패/);
  await h.send({ type: 'interactive', replyId: v1.buttons[0].id }, ACCT);
  assert.match(h.lastTo(ACCT, 'text').body, /HKD 금액을 정할 수 없어요/);

  await h.send({ text: 'HKD 732.37' }, ACCT);
  const v2 = h.lastTo(ACCT, 'buttons');
  assert.match(v2.body, /\(수정 1\)/);
  assert.match(v2.body, /CNY 664.35 → HKD 732.37/);
  await h.send({ type: 'interactive', replyId: v1.buttons[0].id }, ACCT);
  assert.match(h.lastTo(ACCT).body, /새 카드/);
  await h.send({ type: 'interactive', replyId: v2.buttons[0].id }, ACCT);
  const row = h.tabs['Expenses (SG&A)'].at(-1);
  assert.deepEqual([row[5], row[7], row[8]], ['CNY', 664.35, 732.37]);
  assert.match(h.log.at(-1).AI대비수정, /HKD/);
});

test('CNY: 네이버 환율로 자동 환산', async () => {
  const h = harness(() => ({ readable: true, date: '2026-06-07', vendor: 'Railway12306', receipt_no: 'E1', currency: 'CNY', total: 664.35, items: [{ name: 't', amount: 664.35, category: 'Other' }] }));
  await h.send({ ...IMG });
  assert.match(h.lastTo(ACCT, 'buttons').body, /CNY 664.35 → HKD 732.37[\s\S]*네이버 매매기준율/);
});

test('D08 같은 증빙 재업로드 → 중복 표시 / D09 수정본 → 기존 행 수정', async () => {
  const seed = { Purchase_Food: [['#10', 'f', 'INV-208431', 20261020, 'Classic Fine Foods', 'HKD', 'old', 1075, 1075, '', '', 'R']] };
  const dup = harness(() => CFF, { ledgerSeed: seed });
  await dup.send({ ...IMG });
  const c = dup.lastTo(ACCT, 'buttons');
  assert.match(c.body, /이미 장부에 있는 증빙/);
  assert.equal(c.buttons[0].title, '그래도 저장');

  const rev = harness(() => ({ ...CFF, total: 990 }), { ledgerSeed: JSON.parse(JSON.stringify(seed)) });
  await rev.send({ ...IMG });
  const c2 = rev.lastTo(ACCT, 'buttons');
  assert.equal(c2.buttons[0].title, '기존 행 수정');
  await rev.send({ type: 'interactive', replyId: c2.buttons[0].id }, ACCT);
  assert.equal(rev.tabs.Purchase_Food.length, 2, '새 행을 만들지 않음');
  assert.equal(rev.tabs.Purchase_Food[1][0], '#10');
  assert.equal(rev.tabs.Purchase_Food[1][7], 990);
  assert.equal(rev.tabs.Purchase_Food[1][11], 'R', '기존 REF 유지');
  assert.equal(rev.log.at(-1).상태, '기존 행 수정');
});

test('D09 Credit Note → 원본 행 금액 차감', async () => {
  const seed = { Purchase_Food: [['#10', 'f', '401379001', 20260714, 'Classic Fine Foods', 'HKD', 'Butter x2', 1075, 1075, '', '', '']] };
  const h = harness(() => ({ readable: true, doc_type: 'credit_note', related_no: '401379001', date: '2026-07-16', vendor: 'Classic Fine Foods', receipt_no: 'CN-77', currency: 'HKD', total: 168, items: [{ name: 'Butter', qty: '1', amount: 168, category: 'Food' }] }),
    { ledgerSeed: seed });
  await h.send({ ...IMG });
  const c = h.lastTo(ACCT, 'buttons');
  assert.match(c.body, /Credit Note → 승인하면 원본 Purchase_Food #10/);
  await h.send({ type: 'interactive', replyId: c.buttons[0].id }, ACCT);
  const r = h.tabs.Purchase_Food[1];
  assert.deepEqual([r[0], r[7], r[8]], ['#10', 907, 907]);
  assert.match(r[6], /Credit Note CN-77 -168.00/);
});

test('분류 변경 목록 → 반려', async () => {
  const h = harness(() => CFF);
  await h.send({ ...IMG });
  const c = h.lastTo(ACCT, 'buttons');
  await h.send({ type: 'interactive', replyId: c.buttons[1].id }, ACCT);
  const list = h.lastTo(ACCT, 'list');
  await h.send({ type: 'interactive', replyId: list.rows.find((r) => r.title === 'Expenses (SG&A)').id }, ACCT);
  const c2 = h.lastTo(ACCT, 'buttons');
  assert.match(c2.body, /시트: Expenses \(SG&A\)/);
  await h.send({ type: 'interactive', replyId: c2.buttons[2].id }, ACCT);
  assert.match(h.lastTo(STAFF).body, /반려했어요/);
  assert.equal(h.tabs['Expenses (SG&A)'].length, 1);
  assert.equal(h.log.at(-1).상태, '반려');
});

test('24시간 창이 닫힌 승인자 → 템플릿 알림 → 승인자가 말을 걸면 대기 카드 전달', async () => {
  const h = harness(() => CFF, { failWindow: true });
  await h.send({ ...IMG });
  assert.equal(h.lastTo(ACCT).kind, 'template');
  assert.match(h.lastTo(STAFF).body, /회계 담당에게 바로 알리지 못했어요/);
  h.openWindow();
  await h.send({ text: '안녕' }, ACCT);
  assert.match(h.lastTo(ACCT, 'buttons').body, /승인 요청\*/);
});

test('승인자가 없으면 올린 사람이 직접 승인', async () => {
  const h = harness(() => CFF, { approvers: false });
  await h.send({ ...IMG });
  const c = h.lastTo(STAFF, 'buttons');
  assert.ok(c);
  await h.send({ type: 'interactive', replyId: c.buttons[0].id });
  assert.equal(h.tabs.Purchase_Food.at(-1)[0], '#1');
});

test('거래 증빙이 아님 → 확인 → "등록"이면 진행', async () => {
  const h = harness((args) => (args.answers.length ? CFF : { readable: true, doc_type: 'other', notes: 'CFF 가격표', items: [] }));
  await h.send({ ...IMG });
  assert.match(h.lastTo(STAFF).body, /거래 증빙.*아닌 것 같아요/);
  assert.equal(h.lastTo(ACCT), undefined);
  await h.send({ text: '등록' });
  assert.match(h.lastTo(ACCT, 'buttons').body, /승인 요청\*/);
});

test('송금 확인 화면 → 기존 장부 행 안내 → "번호 입금완료" 또는 "등록"', async () => {
  const seed = { 'Expenses (SG&A)': [['#20260368', 'f', '#20260824', 20260824, 'HK Electric', 'HKD', 'Electricity Bill', 23116, 23116, '', '', '']] };
  const h = harness((args) => (args.answers.length
    ? { readable: true, doc_type: 'receipt', date: '2026-08-29', vendor: 'HK Electric', currency: 'HKD', total: 23116, items: [{ name: '전기요금', category: 'Other', amount: 23116 }] }
    : { readable: true, doc_type: 'payment_slip', date: '2026-08-29', vendor: 'HONGKONG ELECTRIC', total: 23116, items: [] }), { ledgerSeed: seed });
  await h.send({ ...IMG });
  assert.match(h.lastTo(STAFF).body, /이미 같은 금액 건이 있어요: Expenses \(SG&A\) #20260368/);
  assert.equal(h.lastTo(ACCT), undefined);
  await h.send({ text: '등록' });
  const c = h.lastTo(ACCT, 'buttons');
  assert.match(c.body, /날짜·금액 기록이 이미 있어요|이미 장부에/, '등록해도 중복 경고가 붙음');
});

test('G01 법카 직원식사 → 경비, 구매 목적 표시·기록 / 번호 없는 Food는 PURF 번호', async () => {
  const h = harness((args) => (args.message.includes('staff meal')
    ? { readable: true, doc_type: 'receipt', date: '2026-07-09', vendor: 'McDonald’s Hong Kong', receipt_no: '', currency: 'HKD', total: 174, purpose: 'Staff meal', items: [{ name: 'Big Mac meal', qty: '4', amount: 174, category: 'Meal' }] }
    : { readable: true, doc_type: 'receipt', date: '2026-09-21', vendor: 'Market Place', receipt_no: '', currency: 'HKD', total: 311.5, items: [{ name: 'Parmigiano 200g', qty: '1', amount: 78, category: 'Food' }, { name: 'Gorgonzola 250g', qty: '1', amount: 83, category: 'Food' }, { name: 'Philadelphia cream cheese', qty: '5', amount: 149.5, category: 'Food' }, { name: '비닐봉투', qty: '1', amount: 1, category: 'Other' }] }),
  { ledgerSeed: { Purchase_Food: [['#292']] } });
  await h.send({ ...IMG, text: '9/7 - mcdonalds staff meal / 법카결제완료' });
  const c = h.lastTo(ACCT, 'buttons');
  assert.match(c.body, /시트: Expenses \(SG&A\)/);
  assert.match(c.body, /목적: Staff meal/);
  await h.send({ type: 'interactive', replyId: c.buttons[0].id }, ACCT);
  assert.equal(h.log.at(-1)['구매 목적'], 'Staff meal');

  await h.send({ ...IMG, mediaId: 'm2', text: '' });
  const c2 = h.lastTo(ACCT, 'buttons');
  assert.match(c2.body, /시트: Purchase_Food/);
  await h.send({ type: 'interactive', replyId: c2.buttons[0].id }, ACCT);
  const row = h.tabs.Purchase_Food.at(-1);
  const y = new Date(Date.now() + 8 * 3600e3).getUTCFullYear();
  assert.deepEqual([row[0], row[2]], ['#293', `${y} PURF (293)`]);
});

test('G10 Statement → 이미 장부에 있는 인보이스면 새 매입으로 넣지 않음', async () => {
  const seed = { Purchase_Drink: [['#202', 'f', 'INV #HKSO2311039', 20260512, 'Prime Cellar HK', 'HKD', 'International Wine Sourcing', 2802, 2802, '', '', '']] };
  const h = harness(() => ({ readable: true, doc_type: 'statement', date: '2026-06-30', vendor: 'Prime Cellar (H.K.) Limited', related_no: 'HKSO2311039', total: 2802, items: [] }), { ledgerSeed: seed });
  await h.send({ ...IMG, mimeType: 'application/pdf' });
  assert.match(h.lastTo(STAFF).body, /statement의 인보이스는 이미 장부에 있어요: Purchase_Drink #202/);
  assert.equal(h.lastTo(ACCT), undefined);
  assert.equal(h.tabs.Purchase_Drink.length, 2);
});

test('월말 statement만 오는 거래처 → 장부에 없는 내용이면 일반 증빙처럼 1행 기장', async () => {
  const h = harness(() => ({ readable: true, doc_type: 'statement', date: '2026-07-31', vendor: 'Classic Fine Foods', receipt_no: 'O10220_Statement 31 JUL 2026', related_no: '', total: 2052, currency: 'HKD', items: [{ name: 'Food Ingredient', category: 'Food' }] }));
  await h.send({ ...IMG, mimeType: 'application/pdf' });
  const card = h.lastTo(ACCT, 'buttons');
  assert.ok(card, '회계 승인 카드가 감');
  await h.send({ type: 'interactive', replyId: card.buttons[0].id }, ACCT);
  const row = h.tabs.Purchase_Food.at(-1);
  assert.equal(row[2], '#O10220_Statement 31 JUL 2026');
  assert.equal(row[7], 2052);
});

test('사진 한 장에 영수증 2장 → 2건으로 나눠 승인·저장 (1장 = 1행), 정정 시 해당 장만 다시 읽음', async () => {
  const r1 = { date: '2026-07-08', vendor: 'Starbucks', receipt_no: '0101294013', currency: 'HKD', total: 42, items: [{ name: 'H.Amer', qty: '1', amount: 42, category: 'Meal' }] };
  const r2 = { date: '2026-07-08', vendor: 'Starbucks', receipt_no: '0201679864', currency: 'HKD', total: 85, items: [{ name: 'I.Amer', qty: '1', amount: 42, category: 'Meal' }, { name: 'BerrGYog', qty: '1', amount: 43, category: 'Meal' }] };
  const h = harness((args, n) => (n === 1 ? { readable: true, doc_type: 'receipt', ...r1, receipts: [r1, r2] } : { readable: true, doc_type: 'receipt', ...r2, date: '2026-07-09' }));
  await h.send({ ...IMG });
  assert.match(h.sent.filter((s) => s.to === STAFF).map((s) => s.body).join('\n'), /2건으로 나눠 접수/);
  const cards = h.sent.filter((s) => s.to === ACCT && s.kind === 'buttons');
  assert.equal(cards.length, 2);
  assert.match(cards[0].body, /0101294013/); assert.match(cards[0].body, /HKD 42\.00/);
  assert.match(cards[1].body, /0201679864/); assert.match(cards[1].body, /HKD 85\.00/);
  assert.equal(h.calls.length, 1, '두 번째 장은 다시 읽지 않음');
  // 두 번째 장 정정 → 그 장만 다시 읽도록 힌트 전달
  await h.send({ text: '날짜 2026-07-09' }, ACCT);
  assert.equal(h.calls.at(-1).part.index, 2);
  assert.equal(h.calls.at(-1).part.receiptNo, '0201679864');
  const latestCards = h.sent.filter((s) => s.to === ACCT && s.kind === 'buttons');
  await h.send({ type: 'interactive', replyId: cards[0].buttons[0].id }, ACCT);
  await h.send({ type: 'interactive', replyId: latestCards.at(-1).buttons[0].id }, ACCT);
  const rows = h.tabs['Expenses (SG&A)'].slice(-2);
  assert.deepEqual(rows.map((r) => [r[2], r[7]]), [['#0101294013', 42], ['#0201679864', 85]]);
  assert.equal(rows[0][6], 'H.Amer x1');
});

test('연달아 보낸 사진 2장(장바구니 + 카드 결제 문자) → 한 번에 함께 읽어 1건 접수', async () => {
  const h = harness(() => ({ readable: true, doc_type: 'receipt', date: '2026-07-23', vendor: 'TAOBAO', receipt_no: '', currency: 'HKD', total: 1155.29,
    items: [{ name: '珂邻一次性手套丁腈 L', qty: '16', category: 'Other' }, { name: '珂邻一次性手套丁腈 M', qty: '4', category: 'Other' }],
    mismatch: '주문 화면 CNY 887.04 ↔ 카드 결제 HKD 1,155.29' }), { batchMs: 30 });
  await h.send({ ...IMG, mediaId: 'cart' });
  await h.send({ ...IMG, mediaId: 'sms' });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(h.calls.length, 1, 'AI 판독은 한 번');
  assert.equal(h.calls[0].media.length, 2, '두 사진을 함께 보냄');
  assert.match(h.sent.filter((s) => s.to === STAFF).map((s) => s.body).join('\n'), /사진 2장을 받았어요/);
  const card = h.lastTo(ACCT, 'buttons');
  assert.match(card.body, /HKD 1,155\.29/);
  assert.match(card.body, /증빙끼리 금액이 달라요/);
});

test('앨범 전송 시 먼저 오는 unsupported 메시지는 안내하지 않고 사진만 함께 읽음', async () => {
  const h = harness(() => CFF, { batchMs: 30 });
  await h.send({ type: 'unsupported' });
  await h.send({ ...IMG, mediaId: 'a' });
  await h.send({ ...IMG, mediaId: 'b' });
  await new Promise((r) => setTimeout(r, 200));
  assert.doesNotMatch(h.sent.filter((s) => s.to === STAFF).map((s) => s.body).join('\n'), /글자 메시지만/);
  assert.equal(h.calls.length, 1);
});

test('날짜만 안 보이면 오늘·어제·그제 버튼 제안 → 고르면 그 날짜로 다시 읽음', async () => {
  const base = { vendor: 'Lung Fung Mall', currency: 'HKD', total: 145, items: [{ name: 'CW 脆米菓 130G', qty: '3', amount: 51, category: 'Food' }] };
  const h = harness((args) => (args.answers.some((a) => /날짜/.test(a))
    ? { readable: true, doc_type: 'receipt', date: args.answers.at(-1).replace('날짜 ', ''), ...base }
    : { readable: false, missing: ['date'], question: '구매 날짜가 보이지 않아요. 언제 사셨나요?', ...base }));
  await h.send({ ...IMG });
  const q = h.lastTo(STAFF, 'list');
  assert.equal(q.rows.length, 8);
  assert.match(q.rows[0].title, /^오늘 \d\d\/\d\d$/);
  assert.equal(q.rows.at(-1).title, '취소');
  assert.match(q.rows.at(-1).id, /^cancel:/);
  assert.doesNotMatch(q.body, /용도/);
  await h.send({ type: 'interactive', replyId: q.rows[1].id });
  const card = h.lastTo(ACCT, 'buttons');
  const yday = new Date(Date.now() + 8 * 3600e3 - 864e5).toISOString().slice(0, 10);
  assert.match(card.body, new RegExp(`날짜: ${yday}`));
});

test('메시지 간소화: 직원 접수는 짧게, 결정 코드·AI 메모는 보이지 않음', async () => {
  const h = harness(() => ({ ...CFF, notes: '긴 AI 메모' }));
  await h.send({ ...IMG });
  const staff = h.lastTo(STAFF).body;
  const card = h.lastTo(ACCT, 'buttons').body;
  assert.ok(staff.split("\n").length <= 8);
  for (const b of [staff, card]) { assert.doesNotMatch(b, /\[D\d+/); assert.doesNotMatch(b, /긴 AI 메모|메모:/); }
});

test('질문·증빙 아님 안내에 [취소]·[등록] 버튼, 오타 섞인 취소도 인식', async () => {
  const { isCancelText } = await import('../src/flow.js');
  for (const t of ['취소', '취소 ', '취쇼', '취소요', '취소해 줘', 'Cancel', '그만']) assert.ok(isCancelText(t), t);
  for (const t of ['취소된 건 아니고 날짜 10/20', '총액 1200']) assert.ok(!isCancelText(t), t);
  const h = harness(() => ({ readable: false, question: '무엇을 사셨나요?', items: [] }));
  await h.send({ ...IMG });
  const q = h.lastTo(STAFF, 'buttons');
  assert.equal(q.buttons[0].title, '취소');
  await h.send({ type: 'interactive', replyId: q.buttons[0].id });
  assert.match(h.lastTo(STAFF).body, /취소했어요/);
  const h2 = harness(() => ({ readable: true, doc_type: 'other', items: [], notes: '광고' }));
  await h2.send({ ...IMG });
  assert.deepEqual(h2.lastTo(STAFF, 'buttons').buttons.map((b) => b.title), ['등록', '취소']);
  await h2.send({ text: '취쇼' });
  assert.match(h2.lastTo(STAFF).body, /취소했어요/);
});

test('은행 현금 인출 통지서 여러 장 → Patty Cash Record에 장마다 1행, 리마크는 올린 사람 글', async () => {
  const w = (time, amt, hw = '') => ({ doc_type: 'cash_withdrawal', date: '2026-07-31', vendor: 'HSBC', currency: 'HKD', total: amt, items: [{ name: 'Cash withdrawal', category: 'Other' }], handwritten: hw });
  const slips = [w('23:10', 20000), w('23:09', 400, '400 지우고 1500, Carlos, 2026 07 Bonus')];
  const h = harness(() => ({ readable: true, ...slips[0], receipts: slips }));
  await h.send({ ...IMG, text: '7월 보너스 현금' });
  const cards = h.sent.filter((s) => s.to === ACCT && s.kind === 'buttons');
  assert.equal(cards.length, 2);
  assert.match(cards[0].body, /Patty Cash Record/);
  assert.match(cards[0].body, /캐쉬인: HKD 20,000\.00/);
  assert.match(cards[0].body, /리마크: 7월 보너스 현금/);
  assert.match(cards[1].body, /손글씨 메모/);
  // 두 번째 장: 손글씨대로 금액 정정 + 리마크 변경 (다시 읽지 않음)
  await h.send({ text: '총액 1500' }, ACCT);
  await h.send({ text: '리마크 Carlos 2026 07 Bonus' }, ACCT);
  assert.equal(h.calls.length, 1);
  const last = h.lastTo(ACCT, 'buttons');
  assert.match(last.body, /캐쉬인: HKD 1,500\.00/);
  assert.match(last.body, /리마크: Carlos 2026 07 Bonus/);
  await h.send({ type: 'interactive', replyId: cards[0].buttons[0].id }, ACCT);
  await h.send({ type: 'interactive', replyId: last.buttons[0].id }, ACCT);
  assert.deepEqual(h.tabs['Patty Cash Record'].slice(1), [
    ['#1', '2026-07-31', 'Cash Withdrawal for patty cash', '', 20000, '7월 보너스 현금'],
    ['#2', '2026-07-31', 'Cash Withdrawal for patty cash', '', 1500, 'Carlos 2026 07 Bonus'],
  ]);
  assert.equal(h.tabs['Expenses (SG&A)'].length, 1, '경비 장부에는 안 들어감');
});

test('같은 인보이스를 연달아 두 번 보내 카드가 2장이어도, 두 번째 승인 때 중복을 다시 확인해 막음', async () => {
  const h = harness(() => CFF);
  await h.send({ ...IMG });
  await h.send({ ...IMG, mediaId: 'again' });
  const cards = h.sent.filter((s) => s.to === ACCT && s.kind === 'buttons');
  assert.equal(cards.length, 2);
  await h.send({ type: 'interactive', replyId: cards[0].buttons[0].id }, ACCT);
  await h.send({ type: 'interactive', replyId: cards[1].buttons[0].id }, ACCT);
  assert.equal(h.tabs.Purchase_Food.length, 2, '한 번만 저장');
  const re = h.lastTo(ACCT, 'buttons');
  assert.match(re.body, /이미 장부에 있는 증빙/);
  assert.equal(re.buttons[0].title, '그래도 저장');
  await h.send({ type: 'interactive', replyId: re.buttons[0].id }, ACCT);
  assert.equal(h.tabs.Purchase_Food.length, 3, '확인 후 그래도 저장하면 저장');
});

test('패티캐쉬: 사진에 답장한 글 → 승인 전엔 리마크 반영, 저장 후엔 장부 리마크 수정', async () => {
  const h = harness(() => ({ readable: true, doc_type: 'cash_withdrawal', date: '2026-09-11', vendor: 'HSBC', currency: 'HKD', total: 3000, items: [{ name: 'Cash withdrawal', category: 'Other' }] }));
  await h.send({ ...IMG });
  const photoId = 'm' + 1;
  await h.send({ text: '이번 주 소모품용', contextId: photoId });
  let card = h.lastTo(ACCT, 'buttons');
  assert.match(card.body, /리마크: 이번 주 소모품용/);
  await h.send({ type: 'interactive', replyId: card.buttons[0].id }, ACCT);
  assert.equal(h.tabs['Patty Cash Record'].at(-1)[5], '이번 주 소모품용');
  await h.send({ text: '합산 후 결과적으로 남아서 패티캐쉬로 들어간 돈', contextId: photoId });
  assert.equal(h.tabs['Patty Cash Record'].at(-1)[5], '합산 후 결과적으로 남아서 패티캐쉬로 들어간 돈');
  assert.match(h.lastTo(STAFF).body, /리마크를 바꿨어요/);
});

test('Credit Note로 금액이 줄어든 인보이스를 다시 보내면 수정본이 아니라 중복으로 막음 (직원에게도 표시)', async () => {
  const seed = { Purchase_Food: [['#4', 'f', '401386892', 20260722, 'Classic Fine Foods', 'HKD', 'Lychee x2 / Credit Note 71022 -242.00', 662, 662, '', '', '']] };
  const h = harness(() => ({ readable: true, doc_type: 'invoice', date: '2026-07-22', vendor: 'Classic Fine Foods (Hong Kong) Ltd.', receipt_no: '401386892', currency: 'HKD', total: 904, items: [{ name: 'Lychee', qty: '2', amount: 904, category: 'Food' }] }), { ledgerSeed: seed });
  await h.send({ ...IMG });
  const card = h.lastTo(ACCT, 'buttons');
  assert.match(card.body, /🚨 \*이미 장부에 있는 증빙 같아요: Purchase_Food #4 \(Credit Note 242\.00 차감 반영된 건\)\*/);
  assert.equal(card.buttons[0].title, '그래도 저장');
  assert.match(h.lastTo(STAFF).body, /🚨 \*이미 장부에 있는 증빙/);
});

test('선지불 저장 후 직원에게 [입금완료] 버튼 → 누르면 회계 확인 요청', async () => {
  const h = harness(() => CFF);
  await h.send({ ...IMG, text: '선지불' });
  await h.send({ type: 'interactive', replyId: h.lastTo(ACCT, 'buttons').buttons[0].id }, ACCT);
  const done = h.lastTo(STAFF, 'buttons');
  assert.match(done.body, /✅ 회계 승인 완료/);
  assert.equal(done.buttons[0].title, '입금완료');
  await h.send({ type: 'interactive', replyId: done.buttons[0].id });
  assert.match(h.lastTo(ACCT, 'buttons').body, /입금완료 확인/);
});

test('직원 접수 메시지에 [취소] → 누르면 접수 취소되고 회계 담당에게 알림, 옛 승인 카드는 무효', async () => {
  const h = harness(() => CFF);
  await h.send({ ...IMG });
  const card = h.lastTo(ACCT, 'buttons');
  const mine = h.lastTo(STAFF, 'buttons');
  assert.equal(mine.buttons[0].title, '취소');
  await h.send({ type: 'interactive', replyId: mine.buttons[0].id });
  assert.match(h.lastTo(STAFF).body, /취소했어요/);
  assert.match(h.lastTo(ACCT).body, /올린 사람이 취소했어요/);
  await h.send({ type: 'interactive', replyId: card.buttons[0].id }, ACCT);
  assert.equal(h.tabs.Purchase_Food.length, 1);
});

test('등록 안 된 번호 무시, 중복 웹훅 무시, 지원 안 되는 파일 안내', async () => {
  const h = harness(() => CFF);
  await h.bot.handle({ id: 'z', from: '85299999999', name: '?', type: 'text', text: '도움말' });
  assert.equal(h.sent.length, 0);
  await h.send({ ...IMG });
  const count = h.sent.length;
  await h.bot.handle({ id: 'm1', from: STAFF, ...IMG });
  assert.equal(h.sent.length, count);
  await h.send({ type: 'document', mediaId: 'd', mimeType: 'application/vnd.ms-excel', text: '' });
  assert.match(h.lastTo(STAFF).body, /PDF/);
});

test('웹훅 파싱과 서명 검증', () => {
  const body = { entry: [{ changes: [{ value: {
    contacts: [{ wa_id: '852911', profile: { name: 'Mina' } }],
    messages: [
      { id: 'a', from: '852911', timestamp: '1', type: 'image', image: { id: 'IMG', mime_type: 'image/jpeg', caption: '선지불' } },
      { id: 'b', from: '852911', timestamp: '1', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'ok:R1:1', title: '승인·저장' } } },
    ] } }] }] };
  const [a, b] = parseWebhook(body);
  assert.equal(a.mediaId, 'IMG'); assert.equal(a.text, '선지불'); assert.equal(a.name, 'Mina');
  assert.equal(b.replyId, 'ok:R1:1');
  const raw = Buffer.from(JSON.stringify(body));
  const sig = 'sha256=' + crypto.createHmac('sha256', 's3cret').update(raw).digest('hex');
  assert.ok(verifySignature(raw, sig, 's3cret'));
  assert.ok(!verifySignature(raw, sig, 'wrong'));
});

test('발송 결과 131047(24시간 창 닫힘) → 승인자가 아무 말이나 하면 밀린 카드 전달', async () => {
  const h = harness(() => CFF);
  await h.send({ ...IMG });
  const before = h.sent.filter((s) => s.to === ACCT && s.kind === 'buttons').length;
  h.bot.handleStatus({ status: 'failed', recipient_id: ACCT, errors: [{ code: 131047 }] });
  await h.send({ text: '안녕' }, ACCT);
  assert.equal(h.sent.filter((s) => s.to === ACCT && s.kind === 'buttons').length, before + 1);
});

test('취소 오타 인식: 칙쇼·취쇼·치소는 취소, 정정 문장은 아님', () => {
  for (const t of ['취소', '칙쇼', '취쇼', '치소', '취소요', 'ㅊㅅ', 'cancel']) assert.ok(isCancelText(t), t);
  for (const t of ['총액 1200', '청소용품', '분류 Drink', '날짜 10/20']) assert.ok(!isCancelText(t), t);
});

test('영어 업체명·내역으로 장부 기록, 승인 후 드라이브에 규칙대로 저장', async () => {
  const up = [];
  const drive = { hasFolder: (c) => c === 'Expenses', upload: async (c, name, files) => { up.push({ c, name, n: files.length }); return { name: `${name}.jpeg`, count: files.length }; } };
  const NG = { readable: true, doc_type: 'receipt', date: '2026-11-24', vendor: '北園 (上環)', vendor_en: 'North Garden Restaurant', description_en: 'Lunch for Baekkyung Winery', receipt_no: '', currency: 'HKD', total: 664, items: [{ name: '蝦餃皇', qty: '1', amount: 60, category: 'Meal' }] };
  const h = harness(() => NG, { drive, ledgerSeed: { 'Expenses (SG&A)': [['#20260472', 'x', '#20261031', 20261031, 'Champion Group', 'HKD', 'Dishwasher Rental', 2800, 2800, '', '', '']] } });
  await h.send({ ...IMG });
  const card = h.lastTo(ACCT, 'buttons');
  assert.match(card.body, /업체: North Garden Restaurant \(北園 \(上環\)\)/);
  assert.match(card.body, /장부 내역: Lunch for Baekkyung Winery/);
  await h.send({ type: 'interactive', replyId: card.buttons[0].id }, ACCT);
  const row = h.tabs['Expenses (SG&A)'].at(-1);
  const y = new Date().getFullYear();
  assert.equal(row[0], `#${y}0001`.startsWith('#2026') ? '#20260473' : row[0]);
  assert.deepEqual([row[2], row[4], row[6]], [`Basic_${String(row[0]).slice(1)}`, 'North Garden Restaurant', 'Lunch for Baekkyung Winery']);
  assert.equal(up.length, 1);
  assert.equal(up[0].name, `${y} EXP (${String(row[0]).slice(1)}) North Garden Restaurant - Lunch for Baekkyung Winery`);
  assert.match(h.lastTo(ACCT).body, /📁 드라이브: .*Lunch for Baekkyung Winery\.jpeg/);
});

test('드라이브 저장 실패해도 장부는 저장, 승인자에게 직접 올릴 파일명 안내', async () => {
  const drive = { hasFolder: () => true, upload: async () => { throw new Error('403'); } };
  const h = harness(() => CFF, { drive });
  await h.send({ ...IMG });
  await h.send({ type: 'interactive', replyId: h.lastTo(ACCT, 'buttons').buttons[0].id }, ACCT);
  assert.equal(h.tabs.Purchase_Food.length, 2);
  assert.match(h.lastTo(ACCT).body, /드라이브 저장 실패 — 파일은 직접 올려 주세요 \(파일명: \d{4} PURF \(1\) CLASSIC FINE FOODS \(HK\) LTD - Unsalted Butter/);
});

test('Apps Script 드라이브: 비밀값·폴더·파일을 보내고 응답의 파일명을 돌려준다', async () => {
  const { createScriptDriveStore } = await import('../src/drive.js');
  let got;
  const fetchImpl = async (url, opt) => { got = { url, body: JSON.parse(opt.body) }; return { status: 200, text: async () => JSON.stringify({ ok: true, id: 'F1', name: `${got.body.name}.jpeg`, url: 'u' }) }; };
  const d = createScriptDriveStore({ url: 'https://script/exec', secret: 's3', folders: { Expenses: 'EXPDIR' }, fetchImpl });
  assert.equal(d.hasFolder('Purchase_Food'), false);
  const r = await d.upload('Expenses', '2026 EXP (20260473) North Garden Restaurant - Dim Sum Lunch', [{ base64: 'AAAA', mimeType: 'image/jpeg' }]);
  assert.deepEqual([got.body.secret, got.body.folderId, got.body.files[0].ext], ['s3', 'EXPDIR', 'jpeg']);
  assert.equal(r.name, '2026 EXP (20260473) North Garden Restaurant - Dim Sum Lunch.jpeg');
  const bad = createScriptDriveStore({ url: 'x', secret: 'no', folders: { Expenses: 'E' }, fetchImpl: async () => ({ status: 200, text: async () => '{"ok":false,"error":"unauthorized"}' }) });
  await assert.rejects(() => bad.upload('Expenses', 'n', [{ base64: 'A', mimeType: 'image/png' }]), /unauthorized/);
});

test('직원이 보낸 영수증 원본을 승인 카드 바로 위에 승인자에게 보냄 (정정 후 카드엔 생략, "대기"엔 다시)', async () => {
  const h = harness(() => CFF, { forward: true });
  await h.send({ ...IMG, text: '' });
  const toAcct = h.sent.filter((x) => x.to === ACCT);
  assert.equal(toAcct[0].kind, 'image');
  assert.match(toAcct[0].caption, /원본 — 한상훈 매니져님/);
  assert.equal(toAcct[1].kind, 'buttons');
  assert.equal(h.sent.filter((x) => x.kind === 'upload').length, 1);
  // 올린 직원이 정정 → 새 카드, 원본은 다시 안 보냄
  await h.send({ type: 'text', text: '총액 1080' });
  assert.equal(h.sent.filter((x) => x.to === ACCT && x.kind === 'image').length, 1);
  // 승인자가 "대기" → 원본 다시 (업로드는 재사용)
  await h.send({ type: 'text', text: '대기' }, ACCT);
  assert.equal(h.sent.filter((x) => x.to === ACCT && x.kind === 'image').length, 2);
  assert.equal(h.sent.filter((x) => x.kind === 'upload').length, 1);
});

test('승인자가 직접 올린 영수증은 원본을 다시 보내지 않음, PDF는 문서로 보냄', async () => {
  const h = harness(() => CFF, { forward: true });
  await h.send({ ...IMG }, ACCT);
  assert.equal(h.sent.filter((x) => x.kind === 'image' || x.kind === 'upload').length, 0);
  const h2 = harness(() => CFF, { forward: true });
  await h2.send({ type: 'document', mediaId: 'pdf1', mimeType: 'application/pdf' });
  assert.ok(h2.sent.some((x) => x.to === ACCT && x.kind === 'document'));
});

test('24시간 창이 닫힌 승인자에게 영수증이 여러 건 와도 알림 템플릿은 한 번만, 답하면 밀린 카드 전부', async () => {
  const h = harness(() => CFF, { failWindow: true });
  await h.send({ ...IMG, mediaId: 'a1' });
  await h.send({ ...IMG, mediaId: 'a2', text: '두번째' });
  await h.send({ ...IMG, mediaId: 'a3' });
  h.bot.handleStatus({ status: 'failed', recipient_id: ACCT, errors: [{ code: 131047 }] });
  h.bot.handleStatus({ status: 'failed', recipient_id: ACCT, errors: [{ code: 131047 }] });
  assert.equal(h.sent.filter((x) => x.to === ACCT && x.kind === 'template').length, 1);
  h.openWindow();
  await h.send({ type: 'text', text: '대기' }, ACCT);
  assert.equal(h.sent.filter((x) => x.to === ACCT && x.kind === 'buttons').length, 3);
});

test('법인 체크카드 영수증 → 장부 J열 지급일·K열 POS MDC (법인 체크카드), 승인자가 "결제 신용카드"로 바꾸면 그대로', async () => {
  const h = harness(() => ({ ...CFF, payment_method: 'VISA', card_last4: '8330' }));
  await h.send({ ...IMG });
  const card = h.lastTo(ACCT, 'buttons');
  assert.match(card.body, /결제: POS MDC \(법인 체크카드\) \(8330\) → 장부 지급일 2026-10-20/);
  await h.send({ type: 'text', text: '결제 신용카드' }, ACCT);
  const card2 = h.lastTo(ACCT, 'buttons');
  assert.match(card2.body, /결제: Business Credit Card/);
  await h.send({ type: 'interactive', replyId: card2.buttons[0].id }, ACCT);
  const row = h.tabs.Purchase_Food.at(-1);
  assert.equal(row[9], 20261020);
  assert.equal(row[10], 'Business Credit Card');
});

test('영수증에 카드 끝번호가 없으면 올린 직원에게 버튼 3개(체크·신용·선지불)로 묻고, 고른 대로 승인 카드·장부 J/K열', async () => {
  const RCPT = { ...CFF, doc_type: 'receipt', receipt_no: 'R-1', payment_method: '' };
  const h = harness(() => RCPT, { autoPay: false });
  await h.send({ ...IMG });
  const ask = h.lastTo(STAFF, 'buttons');
  assert.match(ask.body, /어떻게 결제했나요/);
  assert.deepEqual(ask.buttons.map((b) => b.title), ['법인 체크카드', '법인 신용카드', '개인 돈 (선지불)']);
  assert.equal(h.sent.filter((x) => x.to === ACCT && x.kind === 'buttons').length, 0, '답하기 전엔 승인 카드 안 감');
  await h.send({ type: 'interactive', replyId: ask.buttons[0].id });
  const pick = h.lastTo(STAFF, 'buttons');
  assert.deepEqual(pick.buttons.map((b) => b.title), ['체크 1709', '체크 8330']);
  await h.send({ type: 'interactive', replyId: pick.buttons[1].id });
  const card = h.lastTo(ACCT, 'buttons');
  assert.match(card.body, /결제: POS MDC \(법인 체크카드\) \(8330\)/);
  await h.send({ type: 'interactive', replyId: card.buttons[0].id }, ACCT);
  const row = h.tabs.Purchase_Food.at(-1);
  assert.equal(row[9], 20261020); assert.equal(row[10], 'POS MDC (법인 체크카드)');
});

test('[개인 돈 (선지불)] 버튼 → 선지불 REF, 현금 영수증도 물어봄, 캡션에 "선지불"이면 묻지 않음', async () => {
  const RCPT = { ...CFF, doc_type: 'receipt', receipt_no: 'R-2', payment_method: '현금' };
  const h = harness(() => RCPT, { autoPay: false });
  await h.send({ ...IMG });
  const ask = h.lastTo(STAFF, 'buttons');
  await h.send({ type: 'interactive', replyId: ask.buttons[2].id });
  assert.match(h.lastTo(STAFF, 'buttons').body, /승인하면 \[입금완료\] 버튼을 보내 드려요/);
  assert.ok(!h.sent.some((x) => x.to === STAFF && x.kind === 'text' && /선지불\)으로 접수/.test(x.body || '')));
  assert.match(h.lastTo(ACCT, 'buttons').body, /선지불, 추후 입금 해야함/);
  const h2 = harness(() => ({ ...RCPT, receipt_no: 'R-3' }), { autoPay: false });
  await h2.send({ ...IMG, text: '선지불' });
  assert.ok(!h2.sent.some((x) => x.to === STAFF && /어떻게 결제했나요/.test(x.body || '')));
  const h3 = harness(() => ({ ...RCPT, receipt_no: 'R-4' }), { autoPay: false });
  await h3.send({ ...IMG });
  await h3.send({ type: 'text', text: '현금' });
  assert.doesNotMatch(h3.lastTo(ACCT, 'buttons').body, /결제:/);
});

test('영수증의 카드 끝번호가 법인카드가 아니면(개인 카드) DEBIT 표시가 있어도 법카로 정하지 않고 직원에게 물음', async () => {
  const RCPT = { ...CFF, doc_type: 'receipt', receipt_no: 'R-9', payment_method: 'Mastercard Debit', card_last4: '7523', card_type: 'debit' };
  const h = harness(() => RCPT, { autoPay: false });
  await h.send({ ...IMG });
  const ask = h.lastTo(STAFF, 'buttons');
  assert.match(ask.body, /끝번호 7523\)는 법인카드가 아니에요/);
  assert.equal(ask.buttons[0].title, '개인 돈 (선지불)');
  await h.send({ type: 'interactive', replyId: ask.buttons[0].id });
  const card = h.lastTo(ACCT, 'buttons');
  assert.match(card.body, /선지불, 추후 입금 해야함/);
  assert.doesNotMatch(card.body, /POS MDC/);
  await h.send({ type: 'interactive', replyId: card.buttons[0].id }, ACCT);
  const row = h.tabs.Purchase_Food.at(-1);
  assert.equal(row[9], ''); assert.equal(row[10], '');
});

test('"2개 맞네 땡큐" 같은 인사는 정정이 아님 (다시 읽지 않음), 진짜 정정은 그대로', async () => {
  for (const t of ['2개 맞네 땡큐', '감사합니다', '확인했어요', 'ok', '네']) assert.equal(isAckText(t), true, t);
  for (const t of ['총 4장인데 2장만 반영됐어요', '총액 1200', '날짜 10/20', '맞나요?', '아니에요 3장이에요']) assert.equal(isAckText(t), false, t);
  const h = harness(() => CFF);
  await h.send({ ...IMG });
  const before = h.calls.length;
  await h.send({ type: 'text', text: '2개 맞네 땡큐' });
  assert.equal(h.calls.length, before);
  assert.equal(h.lastTo(STAFF, 'text').body, '네 👍');
});
