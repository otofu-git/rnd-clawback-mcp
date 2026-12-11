/**
 * 이용자 글 → 과제 정보 + 지출 행. 전부 코드(정규식)로 읽는다. 모델을 쓰지 않는다.
 * 한 줄 한 건, ';'로 나눈 여러 건, CSV(머리글에 날짜·금액), 날짜가 이어 붙은 글(공백 줄바꿈이 사라진 경우)을 모두 받는다.
 */
import categoriesJson from "../../data/rnd/categories.json" with { type: "json" };
import type { MealTime, OrgType, Payment, Project, Role, Row, StudentLevel } from "./types.ts";

interface CategoryDef { id: string; group: string; article: string; keywords: string[]; priority?: string[] }
export const CATEGORIES = categoriesJson.categories as CategoryDef[];
const ALCOHOL = categoriesJson.alcohol as string[];
const EXPLICIT = categoriesJson.explicit as Record<string, string>;
export const CATEGORY_RULESET = categoriesJson.rulesetVersion;

// 2026-11-20 · 2026.11.20 · 2026/11/20 · 2026년 11월 20일 (요일 괄호는 무시)
const DATE = String.raw`(20\d{2})[ \t]*(?:[-./]|년)[ \t]*(\d{1,2})[ \t]*(?:[-./]|월)[ \t]*(\d{1,2})(?:일(?!요일)|[ \t]+일(?![가-힣]))?\.?(?:[ \t]*\([월화수목금토일]\))?`; // 줄바꿈은 먹지 않는다(일요일의 일은 요일이지 날짜 뒤 '일'이 아니다)
const DATE_RE = new RegExp(DATE, "g");

function iso(y: string, m: string, d: string): string | undefined {
	const mm = Number(m), dd = Number(d);
	if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return undefined;
	const dt = new Date(Date.UTC(Number(y), mm - 1, dd));
	if (dt.getUTCMonth() !== mm - 1) return undefined; // 2월 30일 같은 날짜
	return `${y}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

function firstDate(s: string): string | undefined {
	const m = new RegExp(DATE).exec(s);
	return m ? iso(m[1], m[2], m[3]) : undefined;
}

/** 줄 맨 앞의 짧은 날짜: 26.11.20 · 20261120 · 11/20 · 11월 20일(연도 없음). 연도가 없으면 null 연도로 돌려준다. */
const SHORT_DATE = /^\s*(?:[-*•·]\s*|\d{1,3}[.)]\s+)?(?:['’‘]?(?<yy>\d{2})[./-](?<m1>\d{1,2})[./-](?<d1>\d{1,2})\.?|(?<y8>20\d{2})(?<m8>\d{2})(?<d8>\d{2})|(?<m2>\d{1,2})\s*\/\s*(?<d2>\d{1,2})|(?<m3>\d{1,2})\s*월\s*(?<d3>\d{1,2})\s*일)(?![\d/.])/;
export function shortDate(line: string): { m: string; d: string; y?: string; text: string } | undefined {
	const x = SHORT_DATE.exec(line);
	if (!x?.groups) return undefined;
	const g = x.groups;
	if (g.yy) return { y: `20${g.yy}`, m: g.m1, d: g.d1, text: x[0] };
	if (g.y8) return { y: g.y8, m: g.m8, d: g.d8, text: x[0] };
	if (g.m2) return { m: g.m2, d: g.d2, text: x[0] };
	return { m: g.m3, d: g.d3, text: x[0] };
}

/** 연도 없는 날짜의 연도를 과제 기간으로 추정한다(종료 연도 기준, 종료일 뒤면 한 해 앞). */
function guessYear(m: string, d: string, p: Project): string | undefined {
	const base = p.endDate ?? p.startDate;
	if (!base) return undefined;
	let y = Number(base.slice(0, 4));
	let c = iso(String(y), m, d);
	if (!c) return undefined;
	if (p.endDate && c > p.endDate) { const prev = iso(String(y - 1), m, d); if (prev && (!p.startDate || prev >= p.startDate)) c = prev; }
	else if (!p.endDate && p.startDate && c < p.startDate) c = iso(String(y + 1), m, d) ?? c;
	return c;
}

export function weekdayOf(date: string): number {
	const [y, m, d] = date.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** 한국어 수: "4백20만" "1억 2천만" "4,200천" "3.5만" → 수. 억·만은 큰 단위, 천·백·십은 그 아래 자리. */
function koreanNumber(t: string): number {
	let total = 0, section = 0;
	for (const [, n, u] of t.matchAll(/(\d[\d,]*(?:\.\d+)?)?\s*(억|천만|백만|십만|만|천|백|십)?/g)) {
		if (!n && !u) continue;
		const v = n ? Number(n.replace(/,/g, "")) : 1;
		switch (u) {
			case "억": total += (section + v) * 1e8; section = 0; break;
			case "만": total += (section + v) * 1e4; section = 0; break;
			case "천만": total += (section + v * 1e3) * 1e4; section = 0; break;
			case "백만": total += (section + v * 1e2) * 1e4; section = 0; break;
			case "십만": total += (section + v * 10) * 1e4; section = 0; break;
			case "천": section += v * 1e3; break;
			case "백": section += v * 1e2; break;
			case "십": section += v * 10; break;
			default: section += v;
		}
	}
	return Math.round(total + section);
}

/** "420만원" "1억 2천만" "4,200,000" "35,000원" "3.5만" "4백20만원" "4.200.000원" "₩4,200,000" → 원. '합계'가 있으면 그 금액. */
export function parseAmount(s: string): number | undefined {
	// 한글 숫자(사백이십만원) → 아라비아 숫자
	s = s.replace(/(?<![가-힣\d])([일이삼사오육칠팔구십백천만억]{2,})\s*원/g, (m, k: string) => {
		if (!/[십백천만억]/.test(k) || !/[일이삼사오육칠팔구]/.test(k)) return m;
		const d: Record<string, string> = { 일: "1", 이: "2", 삼: "3", 사: "4", 오: "5", 육: "6", 칠: "7", 팔: "8", 구: "9" };
		return `${koreanNumber(k.replace(/[일이삼사오육칠팔구]/g, (c) => d[c]))}원`;
	});
	// 숫자 없이 쓴 '만원'·'천원'(구어) → 1만 원·1천 원
	s = s.replace(/(^|[\s(,])(만|천)\s*원(?![가-힣])/g, (_m, pre: string, u: string) => `${pre}1${u}원`);
	const eq = new RegExp(String.raw`=\s*(${AMOUNT_SRC})`).exec(s);
	if (eq) return parseAmount(eq[1]);
	const supply = new RegExp(String.raw`공급\s*가액\s*[:：]?\s*(${AMOUNT_SRC})`).exec(s);
	const vatAmt = new RegExp(String.raw`(?:부가세|부가가치세|VAT)\s*[:：]?\s*(${AMOUNT_SRC})`, "i").exec(s);
	if (supply && vatAmt && !/합\s*계|총\s*액/.test(s)) return (parseAmount(supply[1]) ?? 0) + (parseAmount(vatAmt[1]) ?? 0);
	s = s.replace(/(?<![\d.])\d{1,3}(?:\.\d{3}){2,}(?![\d.])/g, (m) => m.replace(/\./g, "")); // 4.200.000 → 4200000
	const total = new RegExp(String.raw`(?:합\s*계|총\s*액|합계\s*금액)\s*[:：]?\s*(${AMOUNT_SRC})`).exec(s);
	if (total) return parseAmount(total[1]);
	const korean = /((?:\d[\d,]*(?:\.\d+)?\s*(?:억|천만|백만|십만|만|천|백)\s*)+(?:\d[\d,]*)?)\s*원?/;
	const plain = /(\d{1,3}(?:,\d{3})+|\d{4,})\s*원?|(\d+)\s*원/;
	const k = korean.exec(s);
	if (k) return koreanNumber(k[1]);
	const p = plain.exec(s);
	if (p) return Number((p[1] ?? p[2]).replace(/,/g, ""));
	return undefined;
}
const AMOUNT_SRC = String.raw`(?:₩\s*)?(?:(?:\d[\d,]*(?:\.\d+)?\s*(?:억|천만|백만|십만|만|천|백)\s*)+(?:\d[\d,]*)?\s*원?|\d{1,3}(?:,\d{3})+\s*원?|\d+\s*원)`;

const ORG: [RegExp, OrgType][] = [
	[/영리|기업|주식회사|㈜|\(주\)|스타트업|중소기업|벤처/, "영리"],
	[/정부출연|출연연|출연\s*연구기관|출연기관/, "정부출연"],
	[/대학|산학협력단|산단|교수|대학원/, "대학"],
	[/비영리|재단|협회|학회\s*기관|기타\s*비영리/, "기타비영리"],
];

function readProject(text: string): { project: Project; cleaned: string } {
	const project: Project = {};
	let cleaned = text;
	const take = (re: RegExp, key: keyof Project) => {
		const m = re.exec(cleaned);
		if (!m) return;
		const d = firstDate(m[0]);
		if (d) { (project as Record<string, string>)[key] = d; cleaned = cleaned.replace(m[0], " "); }
	};
	// "연구기간 2026-01-01 ~ 2026-12-31"
	const range = new RegExp(String.raw`(?:연구\s*기간|과제\s*기간|협약\s*기간|기간)\s*[:：]?\s*(${DATE})\s*(?:~|-|부터|∼)\s*(${DATE})(?:\s*까지)?`).exec(cleaned);
	if (range) {
		const ds = [...range[0].matchAll(DATE_RE)].map((m) => iso(m[1], m[2], m[3]));
		if (ds[0]) project.startDate = ds[0];
		if (ds[1]) project.endDate = ds[1];
		cleaned = cleaned.replace(range[0], " ");
	}
	take(new RegExp(String.raw`(?:\d\s*단계\s*|과제\s*|협약\s*|연구\s*)?종료(?:일|\s*예정일?)?\s*(?:은|는|이|가)?\s*[:：]?\s*${DATE}|${DATE}\s*(?:에\s*)?(?:과제\s*)?(?:종료|끝나|끝납|끝난|끝남)`), "endDate");
	// '과제 끝나는 날은 2026-12-31' · '종료일은 …' · '마감일이 …' · '과제 기간은 …까지'
	if (!project.endDate) take(new RegExp(String.raw`(?:과제|연구|협약)?\s*(?:끝나는|마치는|종료되는|종료하는)\s*(?:날|날짜|일)\s*(?:은|는|이|가)?\s*[:：]?\s*${DATE}|(?:종료|마감|만료)\s*(?:일|날|날짜)\s*(?:은|는|이|가)\s*${DATE}`), "endDate");
	if (!project.endDate) take(new RegExp(String.raw`(?:과제|연구|협약)[^\n,]{0,12}?${DATE}\s*까지`), "endDate");
	take(new RegExp(String.raw`(?:과제\s*|연구\s*)?시작(?:일)?\s*[:：]?\s*${DATE}`), "startDate");
	take(new RegExp(String.raw`(?:사용\s*실적\s*)?보고(?:일)?\s*[:：]?\s*${DATE}`), "reportDate");
	// 기관 유형은 과제 정보 줄(첫 줄)에서 먼저 찾는다. 지출 줄의 '영리기관 재직' 같은 말에 끌려가지 않게.
	const lines = text.split(/\r?\n/).filter((l) => l.trim());
	const head = lines.length > 1 ? lines[0] : text;
	const orgOf = (s: string) => ORG.find(([re]) => re.test(s))?.[1];
	// 지출 줄(날짜로 시작하거나 금액이 있는 줄)의 거래처 이름('주식회사 ○○', '기업은행')은 우리 기관 유형이 아니다
	const spendLine = (l: string) => new RegExp(`^\\s*${DATE}`).test(l) || (MONEY.test(l) && parseAmount(l.replace(DATE_RE, " ")) !== undefined);
	const VENDOR = /(?:주식회사|㈜|\(주\))\s*[가-힣A-Za-z0-9]+|[가-힣A-Za-z0-9]+\s*(?:주식회사|㈜|\(주\))|[가-힣]{1,6}은행/g;
	const orgOfSpend = (l: string) => orgOf(l.replace(VENDOR, " "));
	project.orgType = (spendLine(head) ? orgOfSpend(head) : orgOf(head)) ?? (lines.length > 1 ? orgOf(lines.filter((l) => !spendLine(l)).join(" ")) : undefined);
	if (!project.orgType) delete project.orgType;
	// 첫 줄이 과제 정보(과제·종료·연구기간·단계·기관)이고 금액이 없으면 지출 건이 아니다 → 지운다
	const first = cleaned.split(/\r?\n/)[0] ?? "";
	if (lines.length > 1 && /과제|종료|연구\s*기간|단계|기관|대학|산학협력단|출연연|주식회사|㈜|영리|비영리/.test(lines[0]) && parseAmount(first.replace(DATE_RE, " ")) === undefined)
		cleaned = cleaned.split(/\r?\n/).slice(1).join("\n");
	return { project, cleaned };
}

/** CSV(머리글에 날짜·금액)면 한 줄짜리 글들로 바꾼다. 아니면 null. */
function csvToLines(text: string): string[] | null {
	const lines = text.split(/\r?\n/).filter((l) => l.trim());
	const hi = lines.findIndex((l) => /(날짜|일자|사용일|거래일)/.test(l) && /(금액|사용액|결제액|합계)/.test(l));
	if (hi < 0) return null;
	const pipe = lines[hi].includes("|");
	const delim = pipe ? "|" : lines[hi].includes("\t") ? "\t" : ",";
	if (pipe) for (let i = 0; i < lines.length; i++) lines[i] = lines[i].trim().replace(/^\|/, "").replace(/\|$/, "");
	const split = (l: string) => {
		const out: string[] = []; let cur = ""; let q = false;
		for (const ch of l) {
			if (ch === '"') { q = !q; continue; }
			if (ch === delim && !q) { out.push(cur.trim()); cur = ""; continue; }
			cur += ch;
		}
		out.push(cur.trim());
		return out;
	};
	const head = split(lines[hi]);
	const col = (re: RegExp) => head.findIndex((h) => re.test(h));
	const total = col(/합계|총액|집행\s*금액|사용\s*금액/);
	const c = {
		date: col(/날짜|일자|사용일|거래일/), amount: total >= 0 ? total : col(/금액|사용액|결제액/), item: col(/적요|내용|품명|사용내역|용도|내역/), vat: col(/부가세|부가가치세|VAT/i),
		merchant: col(/가맹점|거래처|상호|지급처|수령인|성명|이름/), category: col(/비목/), payment: col(/결제|수단/), people: col(/인원|참석/), contract: col(/계약/),
	};
	return lines.slice(hi + 1).filter((l) => !/^\s*:?-{2,}/.test(l) && !/^\s*(?:합\s*계|총\s*계|소\s*계)/.test(l)).map((l) => {
		const v = split(l);
		const g = (i: number) => (i >= 0 ? v[i] ?? "" : "");
		const cellAmt = g(c.amount);
		const amount = /[만천억]/.test(cellAmt) ? String(parseAmount(cellAmt) ?? "") : cellAmt.replace(/[^\d.]/g, "").replace(/\.(?=\d{3}(?:\.|$))/g, "");
		const vat = g(c.vat).replace(/[^\d]/g, "");
		return [g(c.date), g(c.item), g(c.merchant) ? `지급처:${g(c.merchant)}` : "", g(c.category) ? `[${g(c.category)}]` : "", amount ? `${amount}원` : "", vat && Number(vat) > 0 ? `(부가세 ${vat}원 포함)` : "",
			g(c.payment), g(c.people) ? `${g(c.people).replace(/[^\d]/g, "")}명` : "", g(c.contract) ? `계약 ${g(c.contract)}` : ""].filter(Boolean).join(" ");
	});
}

/** 돈 단위가 붙은 금액(날짜의 '2026'을 금액으로 보지 않게) */
const MONEY = /(?:^|[\s(,])(?:만|천)\s*원(?![가-힣])|\d(?:[\d,.]*\d)?\s*(?:원(?!래|장|고|료|리|본|인|칙|격|서|생)|만|천|억)|[일이삼사오육칠팔구십백천만억]\s*원(?!래|장|고|료|리|본|인|칙|격|서|생)/;
/** 이미 쓴 돈을 말하는 낱말(질문 줄이라도 지출 건으로 함께 점검한다) */
const SPENT = /(?:냈|썼|샀|긁었|긁고|먹었|마셨|시켰|결제했|결제함|결제\s*완료|지출했|구입했|구매했|지급했|줬|주었|드렸|보냈|송금했|이체했|계약했|빌렸|다녀왔|사용했|집행했)/;
/** 질문으로 끝나는 줄(지출 건이 아니다). 날짜로 시작하는 줄은 지출 건으로 본다. */
const QUESTION = /(?:\?|？)\s*$|(?:나요|까요|가요|는지요?|인지요?|됩니까|습니까|합니까|되죠|맞죠|궁금합니다|궁금해요|알려\s*주세요|가능할까요|가능한가요|되나|될까|돼요|되요)\s*[.!]*\s*$/;
export function isQuestion(line: string): boolean {
	return QUESTION.test(line.trim()) && !new RegExp(`^\\s*${DATE}`).test(line) && !shortDate(line);
}

/** RCMS·이지바로 상세 화면을 복사한 '항목: 값' 블록을 한 줄 한 건으로 바꾼다. 아니면 null. */
function blocksToLines(text: string): string[] | null {
	const KEY = /^\s*(집행\s*일자|사용\s*일자|거래\s*일자|승인\s*일자|사용일|일자|날짜|적요|내용|품명|사용\s*내역|용도|집행\s*금액|사용\s*금액|승인\s*금액|합계\s*금액|합계|금액|결제\s*수단|결제\s*방법|결제|증빙\s*유형|증빙|비목|세목|거래처|가맹점|지급처|승인\s*번호)\s*[:：]\s*(.*)$/;
	const lines = text.split(/\r?\n/);
	const hits = lines.filter((l) => KEY.test(l));
	if (hits.length < 3 || !hits.some((l) => /일자|날짜|사용일/.test(l.split(/[:：]/)[0]))) return null;
	const out: string[] = []; let cur: Record<string, string> = {};
	const flush = () => {
		if (!Object.keys(cur).length) return;
		out.push([cur.date, cur.item, cur.cat ? `[${cur.cat}]` : "", cur.amount && /\d/.test(cur.amount) && !/원|만/.test(cur.amount) ? `${cur.amount}원` : cur.amount, cur.pay, cur.merchant ? `지급처:${cur.merchant}` : "", cur.approval ? `승인번호 ${cur.approval}` : ""].filter(Boolean).join(" "));
		cur = {};
	};
	const others: string[] = [];
	for (const l of lines) {
		const m = KEY.exec(l);
		if (!m) { if (l.trim()) others.push(l); continue; }
		const k = m[1].replace(/\s/g, ""), v = m[2].trim();
		const slot = /일자|날짜|사용일/.test(k) ? "date" : /적요|내용|품명|사용내역|용도/.test(k) ? "item" : /금액|합계/.test(k) ? "amount" : /결제|증빙/.test(k) ? "pay" : /비목|세목/.test(k) ? "cat" : /승인번호/.test(k) ? "approval" : "merchant";
		if (slot === "date" && cur.date) flush();
		if (slot === "amount" && cur.amount && /합계/.test(k)) cur.amount = v; // 합계가 있으면 합계
		else if (!cur[slot]) cur[slot] = v;
	}
	flush();
	return [...others.filter((l) => !/^\s*[-=─]+\s*$/.test(l)), ...out];
}

/** 한 줄 안의 날짜(계약·설치·입금·확약·사망 날짜, 'A ~ B' 기간 등)는 새 건의 시작이 아니다. */
const NO_SPLIT_BEFORE = /(?:계약\s*체결|계약|설치|납품|검수|구입|구매|시작|종료|졸업|입학|입금|확약|변경|승인|완료|출발|도착|등록|작성일|발행|사망|자퇴|휴학|복학|수료|채용|입사|퇴사|퇴직|결재|발주|신청|기간|일자|부터|이후|이전)(?:일\s*(?:은|는)?|완료|\s*예정일?|\s*(?:날짜|일자))?\s*[:：]?\s*$|[,(~∼:：]\s*$/;
const NO_SPLIT_AFTER = /^\s*(?:~|∼|부터|까지|사망|자퇴|휴학|입학|졸업|수료|입금|완료|이후|이전|에\s|에$|에,|로\s|으로|\)|사이)/;

/** 말하듯 쓴 문단("10월 15일에 시약 35만원 …, 11월 20일 회식 12만원 …")을 건마다 자른다. 금액이 둘 이상일 때만. */
const MONEY_G = /(?:^|[\s(,])(?:만|천)\s*원(?![가-힣])|\d(?:[\d,.]*\d)?\s*(?:원(?!래|장|고|료|리|본|인|칙|격|서|생)|만|천|억)|[일이삼사오육칠팔구십백천만억]\s*원(?!래|장|고|료|리|본|인|칙|격|서|생)/g;
const DATE_ANY = new RegExp(String.raw`(?:${DATE})|(?<![\d/.])\d{1,2}\s*월\s*\d{1,2}\s*일`, "g");
function splitParagraph(part: string): string[] {
	const money = (x: string) => (x.match(MONEY_G) ?? []).length > 0;
	if ((part.match(MONEY_G) ?? []).length < 2) return [part];
	const out: string[] = [];
	for (const sen of part.split(/(?<=[.?!。])\s+/).filter(Boolean)) {
		const idx = [...sen.matchAll(DATE_ANY)].map((m) => m.index!);
		const segs = idx.map((st, i) => sen.slice(st, idx[i + 1] ?? sen.length));
		if (idx.length < 2 || segs.filter(money).length < 2) {
			const pre = idx.length ? sen.slice(0, idx[0]) : "";
			if (idx.length && pre.trim() && !money(pre) && money(sen.slice(idx[0]))) out.push(pre.trim(), sen.slice(idx[0]).trim());
			else out.push(sen.trim());
			continue;
		}
		const prefix = sen.slice(0, idx[0]);
		const pieces: string[] = [];
		let cur = money(prefix) ? prefix : "";
		if (!money(prefix) && prefix.trim()) pieces.push(prefix);
		for (const seg of segs) {
			if (money(seg) && money(cur)) { pieces.push(cur); cur = seg; } else cur += seg;
		}
		pieces.push(cur);
		out.push(...pieces.map((x) => x.trim().replace(/^[,，]\s*/, "")).filter(Boolean));
	}
	return out.filter(money).length >= 2 ? out : [part];
}

/** 글을 지출 한 건씩 자른다. 날짜가 나올 때마다 새 건으로 본다(한 줄 안의 날짜는 빼고). */
function splitRows(text: string): string[] {
	const csv = csvToLines(text);
	if (csv) return csv;
	const blocks = blocksToLines(text);
	if (blocks) text = blocks.join("\n");
	const parts = text.split(/\r?\n|;|；/).map((s) => s.trim()).filter(Boolean).flatMap(splitParagraph);
	const out: string[] = [];
	for (const part of parts) {
		const starts: number[] = [];
		for (const m of part.matchAll(DATE_RE)) {
			if (m.index! > 0) {
				const before = part.slice(Math.max(0, m.index! - 14), m.index!);
				const after = part.slice(m.index! + m[0].length, m.index! + m[0].length + 6);
				if (NO_SPLIT_AFTER.test(after)) continue;
				if (NO_SPLIT_BEFORE.test(before)) {
					// 쉼표로 이어 쓴 여러 건: 쉼표 뒤 날짜부터 다음 날짜까지가 '금액 + 결제수단' 모양이면 새 건이다
					const rest = part.slice(m.index! + m[0].length).split(new RegExp(DATE))[0];
					const looksRow = /,\s*$/.test(before) && !/[가-힣]{2,}\s*(?:계좌|계정)에서,\s*$/.test(before) && new RegExp(AMOUNT_SRC).test(rest) && /연구비\s*카드|계좌\s*이체|법인\s*카드|현금|개인\s*카드|이체|송금/.test(rest);
					if (!looksRow) continue;
				}
			}
			starts.push(m.index!);
		}
		if (starts.length <= 1) { out.push(part); continue; }
		if (starts[0] > 0 && part.slice(0, starts[0]).trim()) out.push(part.slice(0, starts[0]).trim());
		starts.forEach((s, i) => out.push(part.slice(s, starts[i + 1] ?? part.length).trim()));
	}
	// 금액도 날짜도 없는 조각(머리말 등), 합계·소계 줄, 서명·연락처 줄은 버린다
	return out.filter((s) => {
		if (/^\s*(?:합\s*계|총\s*계|소\s*계|총\s*액)\b|^\s*(?:합계|총계|소계)\s*[:：]?/.test(s)) return false;
		if (/\d{2,3}-\d{3,4}-\d{4}/.test(s) && !/연구비\s*카드|계좌|법인\s*카드|현금/.test(s) && !new RegExp(`^\\s*${DATE}`).test(s)) return false;
		return parseAmount(s.replace(DATE_RE, " ")) !== undefined || new RegExp(DATE).test(s) || !!shortDate(s);
	});
}

const PAY: [RegExp, Payment][] = [
	[/연구비\s*카드|연구\s*카드|R&D\s*카드|RCMS\s*카드/i, "연구비카드"],
	[/법인\s*카드|법카/, "법인카드"],
	[/개인\s*카드|(?<![가-힣])사비|개인\s*돈|내\s*카드|(?<![가-힣])제\s*카드|본인\s*카드|(?<![가-힣])자비/, "개인카드"], // '공사비'의 '사비'는 아니다
	[/계좌\s*이체|이체|송금/, "계좌이체"],
	[/현금/, "현금"],
	[/제로\s*페이|카카오\s*페이|네이버\s*페이|토스\s*페이|삼성\s*페이|페이코|간편\s*결제/, "간편결제"],
];

function categorize(text: string): { category?: string; group?: string; source: Row["categorySource"] } {
	const bracket = /\[([^\]]+)\]|비목\s*[:：]\s*([^\s,]+(?:\s*활용비)?)/.exec(text);
	const explicitText = bracket ? (bracket[1] ?? bracket[2]) : "";
	for (const [k, v] of Object.entries(EXPLICIT)) {
		if (explicitText.includes(k) || new RegExp(`(^|\\s)${k}(\\s|$|로|으로)`).test(text)) {
			const def = CATEGORIES.find((c) => c.id === v);
			return { category: v, group: def?.group, source: "explicit" };
		}
	}
	// '세금계산서'의 '세금', '검수조서' 같은 증빙 낱말로 비목을 정하지 않는다
	const lower = text.toLowerCase().replace(/(?:전자\s*)?세금\s*계산서|간이\s*영수증|검수\s*조서/g, " ");
	// 영문 낱말은 단어 단위로만 맞춘다('Swagelok'의 sw, 'Post Office'의 office 같은 오분류 방지)
	const has = (k: string) => /^[\x00-\x7f]+$/.test(k)
		? new RegExp(`(^|[^a-z0-9])${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(lower)
		: lower.includes(k.toLowerCase());
	// 다른 낱말(인건비·4대보험 등)보다 먼저 보는 낱말: 일용직·사례비 같은 '그 밖의 비용'
	for (const c of CATEGORIES) {
		if (c.priority?.some(has)) return { category: c.id, group: c.group, source: "keyword" };
	}
	if (/택시|교통비/.test(text) && /귀가|퇴근|야근/.test(text) && !/출장|파견/.test(text)) return { source: "none" };
	for (const c of CATEGORIES) {
		if (!c.keywords.some(has)) continue;
		// 외부 손님과 한 식사는 야근 식대(연구인력 지원비)가 아니라 회의비로 본다
		if (c.id === "연구인력 지원비" && /식대|식사|점심|저녁|밥|먹/.test(text) && /외부|심사\s*위원|자문\s*위원|손님|초청|방문객/.test(text) && !/야근|특근|초과\s*근무|학회|등록비|참가비|교육/.test(text)) {
			const m = CATEGORIES.find((x) => x.id === "회의비")!;
			return { category: m.id, group: m.group, source: "keyword" };
		}
		return { category: c.id, group: c.group, source: "keyword" };
	}
	return { source: "none" };
}

// ── 인건비 줄 읽기 ──
const AMOUNT = String.raw`(?:(?:\d[\d,]*(?:\.\d+)?\s*(?:억|천만|백만|십만|만|천)\s*)+(?:\d[\d,]*)?\s*원?|\d{1,3}(?:,\d{3})+\s*원?|\d+\s*원)`;
const ALLOWANCE_BASE = new RegExp(String.raw`계상(?:액|금액|된\s*금액)?\s*[:：]?\s*(${AMOUNT})\s*(?:중|의)?`);
const TOTAL_RATE = /(?:총\s*(?:참여율|인건비\s*계상률|계상률)|(?:참여율|계상률)\s*(?:합계|합|총합))\s*[:：]?\s*(\d{1,3}(?:\.\d+)?)\s*%/;
const RATE = /(?:참여율|계상률|지급률|참여\s*비율)\s*[:：]?\s*(\d{1,3}(?:\.\d+)?)\s*%|(\d{1,3}(?:\.\d+)?)\s*%\s*참여/;
const PAY_MONTH = /(?:(20\d{2})\s*(?:년|[-.])\s*)?(\d{1,2})\s*월\s*분/;
const GRAD = new RegExp(String.raw`졸업(?:일|\s*예정일?)?\s*[:：]?\s*${DATE}`);
const ROLE_LABEL = String.raw`(?:학생|연구원|연구자|직원|박사과정|석사과정|학사과정|석사|박사|학사|포닥|박사후\s*연구원)`;
const PERSON: [RegExp, (m: RegExpExecArray) => string][] = [
	[/(?:지급처|수령인|대상|받는\s*사람)\s*[:：]\s*([^\s,|]+)/, (m) => m[1]],
	[new RegExp(String.raw`(${ROLE_LABEL})\s*([A-Z])(?![A-Za-z])`), (m) => roleKey(m[1]) + m[2]],
	[new RegExp(String.raw`(${ROLE_LABEL})\s*(\d{1,2})(?![\d월명인%만천원.,])`), (m) => roleKey(m[1]) + m[2]],
	[/([가-힣][O○●*＊ＯXx]{1,2})(?![가-힣A-Za-z])/, (m) => m[1]],
];
const ROLES: [RegExp, Role][] = [
	[/공무원/, "공무원"],
	[/겸임|초빙|비전임|제\s*17\s*조|산학협력\s*중점\s*교수/, "겸임·초빙"],
	[/(?:시간\s*)?강사(?!료)/, "강사"],
	[/(?:정|부|조)?교수(?!\s*(?:님\s*)?(?:계좌|통장|명의|에게|한테))|전임\s*교원/, "교원"],
	[/연구\s*근접|연구\s*지원\s*인력|연구\s*행정|행정\s*(?:직원|인력)/, "연구근접지원인력"],
	[/학생\s*연구(?:자|원)|대학원생|학부생|석사\s*과정|박사\s*과정|석박사|통합\s*과정/, "학생연구자"],
];
const LEVELS: [RegExp, StudentLevel][] = [
	[/석박사\s*통합|통합\s*과정/, "통합"],
	[/박사\s*과정|박사과정생|박사생|박사\s*수료/, "박사"],
	[/석사/, "석사"],
	[/학사|학부생|학부\s*연구생|학부\s*과정/, "학사"],
];

/** 같은 사람끼리 묶는 열쇠의 신분 부분: '석사과정 A'와 '석사A'는 같고, '석사A'와 '연구원A'는 다른 사람으로 본다 */
function roleKey(label: string): string {
	const l = label.replace(/\s+/g, "");
	if (/박사후|포닥/.test(l)) return "포닥";
	if (/박사/.test(l)) return "박사";
	if (/석사/.test(l)) return "석사";
	if (/학사/.test(l)) return "학사";
	return l;
}

function readPerson(raw: string): { person?: string; personKey?: string } {
	for (const [re, key] of PERSON) {
		const m = re.exec(raw);
		if (m) return { person: m[0].replace(/^(?:지급처|수령인|대상|받는\s*사람)\s*[:：]\s*/, "").trim(), personKey: key(m) };
	}
	return {};
}

function readPayMonth(raw: string, date?: string): string | undefined {
	const m = PAY_MONTH.exec(raw);
	if (!m) return undefined;
	const month = Number(m[2]);
	if (month < 1 || month > 12) return undefined;
	let year = m[1] ? Number(m[1]) : date ? Number(date.slice(0, 4)) : undefined;
	if (year === undefined) return undefined;
	if (!m[1] && date && month > Number(date.slice(5, 7))) year -= 1; // 1월에 낸 '12월분'은 전해
	return `${year}-${String(month).padStart(2, "0")}`;
}

/** 금액 낱말 하나(예: '1,800만원') */
const AMT = new RegExp(AMOUNT);
const amountIn = (s: string | undefined) => (s ? parseAmount(s) : undefined);
/** 지출 금액이 아닌 '맥락 금액'을 찾아 떼어 낸다: [이름, 정규식] — 첫 캡처가 금액 */
const CONTEXT_AMOUNTS: [string, RegExp][] = [
	["allowanceBase", ALLOWANCE_BASE],
	["planAmount", new RegExp(String.raw`(?:원래\s*)?계획(?:서)?(?:상|의|에\s*(?:있던|반영된))?\s*(?:금액\s*)?[:：]?\s*(${AMOUNT})`)],
	["studentCapOwn", new RegExp(String.raw`소속\s*(?:대학|기관)\s*(?:의\s*)?(?:학사|석사|박사)?\s*(?:과정)?\s*(?:학생인건비\s*)?계상\s*기준\s*(?:월\s*)?(${AMOUNT})`)],
	["studentCap", new RegExp(String.raw`(?:우리\s*(?:대학|기관)\s*|기관\s*)?(?:학생인건비\s*)?(?:학사|석사|박사)?\s*(?:과정)?\s*(?:학생인건비\s*)?(?:계상\s*)?기준\s*(?:금액\s*)?(?:학사|석사|박사)?\s*(?:과정)?\s*(?:월\s*)?(${AMOUNT})`)],
	["confirmAmount", new RegExp(String.raw`(?:연구\s*참여\s*)?확약\s*(?:한\s*)?(?:금액)?\s*(?:월\s*)?(${AMOUNT})`)],
	["otherPaid", new RegExp(String.raw`(?:(?:다른|타)\s*(?:대학|기관|과제|출연연)|[A-Z]\s*(?:대학|기관))[^,]{0,30}?(${AMOUNT})\s*(?:\([^)]*\)\s*)?(?:을\s*|를\s*)?(?:받|지급)`)],
	["otherPaid2", new RegExp(String.raw`출연연[^,]{0,25}?(${AMOUNT})\s*(?:\([^)]*\)\s*)?받`)],
	["otherUnit", new RegExp(String.raw`(?:교내|대학\s*회계|그\s*밖의\s*사업|다른\s*사업|자체\s*사업|국가\s*R&D가?\s*아닌\s*사업)[^,]{0,30}?(${AMOUNT})`)],
	["sharedTotal", new RegExp(String.raw`(${AMOUNT})\s*(?:을|를)?\s*(?:다른\s*과제[^,]{0,20}?)?(?:나눠|분담|함께)`)],
	["sharedTotal2", new RegExp(String.raw`(${AMOUNT})\s*중\s*(?=이\s*과제|분담)`)],
	["salary", new RegExp(String.raw`월\s*급여\s*(${AMOUNT})`)],
	["indirectTotal", new RegExp(String.raw`간접비\s*총액\s*(${AMOUNT})`)],
	["totalCost", new RegExp(String.raw`\(?\s*총\s*(?:액\s*|금액\s*)?(${AMOUNT})\s*\)?`)],
];
const SHARE = new RegExp(String.raw`(?:이\s*과제\s*(?:분담분?|분|몫)|분담(?:액|분)?)\s*[:：]?\s*(${AMOUNT})`);
const UNIT = new RegExp(String.raw`(?:1\s*인\s*(?:당)?|시간\s*당|1\s*시간\s*에?)\s*(${AMOUNT})`);
const DATE_AT = (words: string) => new RegExp(String.raw`(?:${words})[^,]{0,12}?(${DATE})`);
const TERM = new RegExp(String.raw`(?:계약|이용|사용|임차|구독)\s*(?:계약\s*)?(?:기간)?\s*[:：]?\s*(${DATE})\s*(?:~|∼|부터)\s*(${DATE})`);

/** 카드 명세·카드사 문자에서 금액이 아닌 숫자: 승인번호, 카드 끝 4자리, 일시불·할부, 누적·잔액 */
const CARD_NOISE = /\[?\s*Web\s*발신\s*\]?|승인\s*(?:번호)?\s*[:：]?\s*\d{6,}(?![\d,]*\s*(?:원|만))|(?:카드|신한|국민|삼성|현대|롯데|우리|하나|BC|비씨|농협|NH|KB|씨티|IBK)[^\s(]*\s*\(\s*\*{0,4}\d{4}\s*\)|\d{4}-?\*{4}-?\*{4}-?\d{3,4}|일시불|할부\s*\d+\s*개월|(?:누적|잔액|사용\s*한도)\s*[\d,]+\s*원/gi;

/** 부정된 말(… 아님 · … 없음 · … 하지 않음)을 지운 글. '있다'를 찾는 규칙은 이 글로 본다. */
export function positive(raw: string): string {
	return raw
		.replace(/(?:[가-힣A-Za-z0-9]+\s+)?[가-힣]+지\s*(?:않음|않았|않는|않습니다|않고|않아)/g, " ")
		.replace(/[가-힣A-Za-z0-9·]+\s*(?:은|는|이|가)?\s*(?:아님|아닌\s*것|아니고|아니며|아니에요|아닙니다|없음|없고|없으며|없이|없었|없습니다|안\s*함|안\s*했|X(?![A-Za-z]))/g, " ");
}
/** 유흥성 낱말(제21조 제4항 제2호): 앞이 한글이면 다른 낱말의 일부로 보고, 연구 대상·상호로 쓰인 골프 스윙·그린피스·카지노 호텔은 뺀다 */
const LEISURE = /(?<![가-힣])(?:골프장|골프\s*(?:라운딩|라운드|접대|회원권|연습장|채|연습)|그린피(?!스)|카지노(?!\s*호텔))/;
const ALCOHOL_EXCEPT = /맥주\s*효모|무알코올|논알코올|양주\s*(?:시|군|역|캠퍼스|지역)|소주제|와인\s*(?:색|빛|레드)|나이트\s*(?:비전|모드|스코프|쉬프트|시프트)|클럽\s*(?:하우스|활동|운영)|비주류/g;

/** 영문 적요(software subscription·beer·lunch …)를 한국어 낱말로 옮겨 규칙이 읽게 한다(자주 쓰는 낱말만). 한글이 섞여 있어도 영어 낱말만 바꾼다. */
const EN_GLOSS: [RegExp, string][] = [
	[/\bresearch\s*(?:fund\s*)?card\b/gi, "연구비카드"], [/\b(?:corporate|company)\s*card\b/gi, "법인카드"], [/\bpersonal\s*card\b/gi, "개인카드"],
	[/\bbank\s*transfer\b|\bwire\s*transfer\b/gi, "계좌이체"], [/\bcash\b(?!\s*flow)/gi, "현금"],
	[/\b(?:project\s*)?members?\s*only\b/gi, "참여연구자만"],
	[/\bsoftware\b/gi, "소프트웨어"], [/\bsubscription\b/gi, "구독"], [/\blicen[cs]e\b/gi, "라이선스"],
	[/\bmeeting(?=\s+(?:lunch|dinner|meals?)\b)/gi, "회의"], [/\blunch\b/gi, "점심 식대"], [/\bdinner\b/gi, "저녁 식대"], [/\bmeals?\b/gi, "식대"],
	[/\bbeer\b(?![-\s]*lambert)/gi, "맥주"], [/\bwine\b(?!\s*quality)/gi, "와인"], [/\bsoju\b/gi, "소주"], [/\bwhisk(?:e)?y\b/gi, "양주"],
	[/\breagents?\b|\bchemicals?\b/gi, "시약"], [/\bequipment\b/gi, "장비"], [/\blaptop\b/gi, "노트북"],
	[/\bairfare\b|\bairline\s*ticket\b|\bflight\b/gi, "항공권"], [/\bhotel\b|\baccommodation\b/gi, "숙박"], [/\btaxi\b/gi, "택시"],
	[/\bbusiness\s*trip\b/gi, "출장"], [/\bpublication\s*fee\b/gi, "논문게재료"], [/\bsalary\b/gi, "인건비"],
	[/\bproject\s*end(?:\s*date)?\b/gi, "과제 종료"], [/\buniversity\b/gi, "대학"],
	[/\bKRW\b/g, "원"],
];
export function glossEnglish(s: string): string {
	if (!/[A-Za-z]{3}/.test(s)) return s;
	let t = s;
	for (const [re, ko] of EN_GLOSS) t = t.replace(re, ko);
	return t;
}

export function parseRow(raw0: string, no: number, project: Project = {}): Row {
	const raw = glossEnglish(raw0);
	const pos = positive(raw);
	const term = TERM.exec(raw);
	const contract = new RegExp(String.raw`(?:계약(?:\s*체결)?(?:\s*(?:날짜|일자))?|내부\s*결재|결재|발주)(?:일)?\s*(?:은|는)?\s*[:：]?\s*${DATE}`).exec(raw);
	const install = new RegExp(String.raw`(?:설치|납품|검수|구입)(?:일|\s*완료)?\s*[:：]?\s*${DATE}`).exec(raw);
	const action = new RegExp(String.raw`(?:등록|용역\s*완료|제공\s*완료|완료)\s*[:：]?\s*${DATE}|${DATE}\s*(?:에\s*)?완료`).exec(raw);
	const invoice = new RegExp(String.raw`세금\s*계산서\s*(?:작성일|발행일)?\s*[:：]?\s*${DATE}`).exec(raw);
	const confirm = DATE_AT("확약").exec(raw);
	const grad = GRAD.exec(raw);
	let rest = raw;
	for (const m of [term, contract, install, action, invoice, confirm]) if (m) rest = rest.replace(m[0], " ");
	if (grad) rest = rest.replace(grad[0], " 졸업 ");
	let date = firstDate(rest) ?? firstDate(raw);
	let dateGuessed = false;
	if (!date) {
		const sd = shortDate(raw);
		if (sd) {
			date = sd.y ? iso(sd.y, sd.m, sd.d) : guessYear(sd.m, sd.d, project);
			dateGuessed = !sd.y && !!date;
			rest = rest.replace(sd.text, " ");
		}
	}
	rest = rest.replace(DATE_RE, " ").replace(/\b\d{1,2}:\d{2}\b/g, " ").replace(CARD_NOISE, " ");
	// 맥락 금액(계상액·계획 금액·계상기준·다른 기관 지급액·단가 비교·분담 총액 등)을 떼어 낸다
	const ctx: Record<string, number | undefined> = {};
	for (const [name, re] of CONTEXT_AMOUNTS) {
		const m = re.exec(rest);
		if (m) { ctx[name] = amountIn(m[1]); rest = rest.replace(m[0], " "); }
	}
	const share = SHARE.exec(rest);
	const unit = UNIT.exec(rest);
	const totalRate = TOTAL_RATE.exec(rest);
	if (totalRate) rest = rest.replace(totalRate[0], " ");
	const otherRate = /(?:(?:다른|타|소속\s*대학|원\s*소속)\s*(?:대학|기관|과제)?|[A-Z]\s*(?:대학|기관))[^,]{0,40}?(?:계상률|지급률|참여율)\s*(\d{1,3}(?:\.\d+)?)\s*%/.exec(rest);
	if (otherRate) rest = rest.replace(otherRate[0], " ");
	const rate = RATE.exec(rest);
	if (rate) rest = rest.replace(rate[0], " ");
	const PPL = String.raw`(\d+)\s*(?:명|인)(?![\s]*(?:분|당|건비|용|실))`;
	const people = new RegExp(String.raw`(?:총|모두|전체|합계)\s*${PPL}`).exec(rest) ?? new RegExp(String.raw`포함\s*(?:총\s*)?${PPL}`).exec(rest) ?? new RegExp(PPL).exec(rest);
	const extN = new RegExp(String.raw`외부[^\d,]{0,8}${PPL}`).exec(rest)?.[1], intN = new RegExp(String.raw`내부[^\d,]{0,8}${PPL}`).exec(rest)?.[1];
	const splitCount = !new RegExp(String.raw`(?:총|모두|전체|합계|포함)\s*(?:총\s*)?${PPL}`).test(rest) && extN && intN ? Number(extN) + Number(intN) : undefined;
	// 인원 수와 상품권 권면가('10만원권')는 지출 금액이 아니다
	let amountText = rest.replace(new RegExp(PPL, "g"), " ").replace(/\d[\d,]*\s*(?:만|천)?\s*원\s*권/g, " ").replace(PAY_MONTH, " ");
	if (unit) amountText = amountText.replace(unit[0], " ");
	// '총 18만원'만 있고 다른 금액이 없으면 그 총액이 지출 금액이다(나눠 산 전체 금액이 아니다)
	const totalIsAmount = !share && !unit && ctx.totalCost !== undefined && parseAmount(amountText) === undefined;
	const outside = amountText.replace(/\([^)]*\)/g, " ");
	const amount = share ? amountIn(share[1]) : (outside !== amountText ? parseAmount(outside) : undefined) ?? parseAmount(amountText) ?? (unit ? amountIn(unit[1]) : undefined) ?? (totalIsAmount ? ctx.totalCost : undefined);
	const time = /\b(\d{1,2}):\d{2}\b/.exec(raw);
	let mealTime: MealTime | undefined;
	if (/점심|중식|런치/.test(raw)) mealTime = "점심";
	else if (/저녁|석식|야근|야식|특근|디너/.test(raw)) mealTime = "저녁";
	else if (time) { const h = Number(time[1]); if (h >= 11 && h < 15) mealTime = "점심"; else if (h >= 17) mealTime = "저녁"; }
	const isMeal = /식대|식사|식비|점심|저녁|중식|석식|도시락|다과|케이터링|야식|밥|피자|치킨|간식/.test(raw);
	let participantsOnly: boolean | undefined;
	if (/외부(?:\s*(?:참석자|인원|인사|인))?\s*(?:은|는|이|가)?\s*(?:없음|없이|없었|0\s*명)|외부인\s*없이|외부\s*참석\s*없/.test(raw)) participantsOnly = true;
	else if (/참여\s*연구자\s*만(?![^,]{0,14}(?:아니|아님))|내부\s*(인원|연구원)\s*만|연구원\s*끼리|참여\s*연구자\s*끼리|팀원\s*끼리|랩\s*원?\s*끼리|연구팀\s*만|우리\s*랩\s*만|팀원\s*만|모두\s*(?:이\s*)?(?:과제\s*)?참여\s*(?:연구자|연구원)|전원\s*(?:이\s*)?(?:과제\s*)?참여\s*(?:연구자|연구원)|참여\s*(?:연구자|연구원)\s*\d+\s*명\s*만|식사는\s*[^,]{0,20}만/.test(raw)) participantsOnly = true;
	else if (/외부|타\s*기관|자문\s*위원|외부인|초청|고객|협력\s*기관|과제\s*(미참여|에\s*참여하지\s*않은|참여\s*안\s*한)|미참여자|다른\s*(과제|연구실|학과|기관)|타\s*(학과|연구실)|주관\s*(?:연구\s*개발\s*)?(?:기관|기업)|공동\s*(?:연구\s*)?(?:개발\s*)?(?:기관|기업)|위탁\s*(?:연구\s*개발\s*)?기관|소속\s*기관이\s*서로\s*다/.test(raw)) participantsOnly = false;
	let recipientInternal: boolean | undefined;
	if (/미참여|참여\s*전|당시\s*미참여|참여\s*기간\s*(?:밖|이전|전)/.test(raw)) recipientInternal = false;
	else if (/참여\s*(?:연구자|연구원)(에게|한테)?\s*(지급)?|같은\s*(연구실|부서|기관|회사)|동일\s*(연구실|부서|기관)|소속\s*연구원|내부\s*연구원|우리\s*랩|소속\s*직원/.test(raw)) recipientInternal = true;
	else if (/외부\s*(전문가|강사|위원|개인)|타\s*기관|초청\s*강사/.test(raw)) recipientInternal = false;
	const { category, group, source } = categorize(raw);
	const roleText = raw.replace(/(?:교원|공무원|교수)(?:\s*[·ㆍ,]\s*(?:교원|공무원|교수))*\s*(?:이|가)?\s*(?:아님|아닌|아니)/g, " ");
	const item = rest
		.replace(/\[[^\]]*\]/g, " ")
		.replace(/((?:\d[\d,]*(?:\.\d+)?\s*(?:억|천만|백만|십만|만|천)\s*)+(?:\d[\d,]*)?)\s*원?|\d{1,3}(?:,\d{3})+\s*원?|\d+\s*원/g, " ")
		.replace(/(\d+)\s*(명|인)/g, " ")
		.replace(/(^|\s)(?:만|천)\s*원(?![가-힣])/g, " ")
		.replace(/연구비\s*카드|연구\s*카드|R&D\s*카드|RCMS\s*카드|법인\s*카드|개인\s*카드|계좌\s*이체|이체|송금|현금|(?<![가-힣])사비/gi, " ")
		.replace(/참여\s*연구자\s*만|내부\s*(인원|연구원)\s*만|외부\s*참석자?\s*(포함|있음)?|외부\s*\d*\s*포함|연구\s*혁신비로?|(?<![가-힣])결제(?![가-힣])|(?<![가-힣])승인(?!\s*취소)|(?<![\d.])\d{5,}(?![\d.])/g, " ")
		.replace(PAY_MONTH, " ").replace(/지급처\s*[:：]\s*/g, " ").replace(/졸업\s*$/, " ")
		.replace(/(?:외부(?:\s*(?:참석자|인원|인))?|외부인|주류|회수)\s*(?:은|는|이|가)?\s*(?:없음|없이|없었음|아님)/g, " ")
		.replace(/^\s*~\s*\d{1,2}(?:일)?\s*/, " ")
		.replace(/^\s*(?:에는|에|엔)\s+/, " ")
		.replace(/[|·,()]/g, " ")
		.replace(/\s+/g, " ")
		// 금액·결제수단을 뗀 뒤 홀로 남은 조사('부품 을 로 먼저')를 지운다
		.replace(/(^|\s)(?:을|를|은|는|이|가|로|으로|에|에서|도|과|와|으로는|로는)(?=\s|$)/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
	const foreignOnly = /USD|US\$|\$\s*\d|EUR|€|JPY|¥|달러|유로|엔화/i.test(raw) && !/\d\s*원|만\s*원|원화/.test(raw);
	return {
		no, raw: raw.trim(), date, amount: foreignOnly ? undefined : amount, item, category, group, categorySource: source,
		payment: PAY.find(([re]) => re.test(raw))?.[1],
		attendees: splitCount ?? (people ? Number(people[1]) : undefined),
		participantsOnly,
		contractDate: (contract ? firstDate(contract[0]) : undefined) ?? (term ? firstDate(term[1]) : undefined),
		contractEnd: term ? firstDate(term[0].slice(term[0].indexOf(term[1]) + term[1].length)) : undefined,
		installDate: install ? firstDate(install[0]) : undefined,
		actionDate: action ? firstDate(action[0]) : undefined,
		invoiceDate: invoice ? firstDate(invoice[0]) : undefined,
		confirmDate: confirm ? firstDate(confirm[0]) : undefined,
		overseas: /국외|해외|외국|USD|US\$|\$\s*\d|달러|유로|EUR|엔화|JPY/i.test(raw),
		mealTime, isMeal,
		viaInnovation: /연구\s*혁신비/.test(pos),
		recipientInternal,
		alcohol: ALCOHOL.some((k) => pos.replace(ALCOHOL_EXCEPT, " ").includes(k)) || LEISURE.test(pos),
		weekday: date ? weekdayOf(date) : undefined,
		indirect: /간접비/.test(raw),
		sharedTotal: share ? (ctx.sharedTotal ?? ctx.sharedTotal2) : totalIsAmount ? undefined : ctx.totalCost,
		confirmAmount: ctx.confirmAmount,
		planAmount: ctx.planAmount,
		unitPrice: unit ? amountIn(unit[1]) : undefined,
		otherUnit: ctx.otherUnit,
		studentCap: ctx.studentCapOwn ?? ctx.studentCap,
		otherPaid: ctx.otherPaid ?? ctx.otherPaid2,
		otherRate: otherRate ? Number(otherRate[1]) : undefined,
		...readPerson(raw),
		role: ROLES.find(([re]) => re.test(roleText))?.[1],
		studentLevel: LEVELS.find(([re]) => re.test(raw))?.[1] ?? (category === "학생인건비" && /박사(?!\s*후)/.test(raw) ? "박사" : undefined),
		rate: rate ? Number(rate[1] ?? rate[2]) : undefined,
		totalRate: totalRate ? Number(totalRate[1]) : undefined,
		payMonth: readPayMonth(raw, date),
		graduationDate: grad ? firstDate(grad[0]) : undefined,
		allowanceBase: ctx.allowanceBase,
		clawback: /회수|돌려\s*받|되돌려\s*받|반납\s*받|다시\s*(?:받|걷)|걷(?:어|었|으|는|기|은|자)|가져\s*(?:가|갔)|떼어\s*(?:가|갔|냄)|(?:보내|입금하)\s*라고|공동\s*(?:관리|계좌|통장|경비|운영)|(?:랩|연구실|교수|연구책임자|책임자|지도교수)\s*(?:님\s*)?(?:명의\s*)?(?:통장|계좌)|랩\s*비|랩\s*운영|연구실\s*운영\s*(?:자금|비로\s*(?:걷|모|내))/.test(pos),
		unregistered: /미등록|참여\s*연구자\s*(?:로\s*)?(?:미등록|등록\s*(?:안|않|전|되지))|참여\s*연구자가?\s*아닌|과제\s*(?:미참여|에\s*참여하지\s*않은)|참여\s*안\s*한/.test(raw),
		newHire: /신규\s*(?:채용|입사|인력)|새로\s*채용/.test(pos),
		otherOrg: /타\s*기관\s*소속|다른\s*기관\s*소속|외부\s*기관\s*소속|겸직|파견/.test(raw),
		laborContract: /근로\s*계약/.test(raw) && !/근로\s*계약\s*(?:을\s*)?(?:없|안|미체결|않|맺지)/.test(raw),
		pos,
		dateGuessed,
		approvalNo: /승인\s*번호\s*[:：]?\s*([0-9A-Za-z-]{4,})/.exec(raw)?.[1] ?? /승인\s*[:：]?\s*(\d{6,})(?![\d,]*\s*(?:원|만))/.exec(raw)?.[1],
		spanEnd: term ? undefined : (() => { const m = new RegExp(String.raw`${DATE}\s*(?:~|∼|부터)\s*(${DATE})`).exec(raw); return m ? firstDate(m[4]) : undefined; })(),
		foreignOnly,
	};
}

/** 입력 정리: 전각 문자 → 보통 문자(NFKC), 숫자 사이의 O → 0 */
export function normalizeInput(text: string): string {
	// 한글 호환 자모(ㅋㅋ·ㅠㅠ)는 NFKC가 조합용 자모로 바꿔 글자가 깨져 보이므로 그대로 둔다
	return glossEnglish(text ?? "").replace(/[^\u3131-\u318E]+/g, (part) => part.normalize("NFKC")).replace(/[\dOo][\dOo,.\-]{2,}/g, (t) => ((t.match(/\d/g) ?? []).length >= 2 ? t.replace(/[Oo]/g, "0") : t));
}

export const CANCELLED = /승인\s*취소|결제\s*취소|취소\s*승인|매출\s*취소|취소\s*전표|(?:^|\s)-\s*\d[\d,]*\s*원/;
/** 기관 자체규정을 글로 붙여 넣은 줄(날짜 없음): 지출로 판정하지 않고 AI 대조용으로 따로 둔다 */
const RULE_TEXT = /(?:규정|지침|내규|운영\s*기준|집행\s*기준)\s*[:：]|^\s*[-·•*]?\s*제\s*\d+\s*조(?:의\s*\d+)?\s*[(（]/;
export function parseInput(text: string): { project: Project; rows: Row[]; questions: string[]; cancelled: string[]; unclear: string[]; ruleText: string[] } {
	const ruleText: string[] = [];
	const { project, cleaned: cleaned0 } = readProject(normalizeInput(text));
	const cleaned = cleaned0.split(/\r?\n/).filter((l) => {
		if (RULE_TEXT.test(l) && !new RegExp(DATE).test(l) && !shortDate(l)) { ruleText.push(l.trim()); return false; }
		return true;
	}).join("\n");
	const questions: string[] = [];
	const cancelled: string[] = [];
	const cancelAt: number[] = []; // 취소 줄 앞에 지출 줄이 몇 개 있었나(원거래는 취소보다 앞에 있다)
	let kept = 0;
	const toParts = (s: string): string[] => {
		if (CANCELLED.test(s)) { cancelled.push(s.trim()); cancelAt.push(kept); return []; }
		if (!isQuestion(s)) return [s];
		questions.push(s.trim());
		// 지출을 이미 한 문장 + 질문("… 18만원 연구비카드로 냈어. 괜찮아?")은 질문이면서 지출 건이다 → 질문 문장을 떼고 점검도 한다
		if (parseAmount(s) === undefined || !MONEY.test(s) || !(SPENT.test(s) || new RegExp(DATE).test(s) || !!shortDate(s))) return [];
		questions[questions.length - 1] += " (지출 건으로도 점검)";
		const segs = s.trim().split(/(?<=[.!?。])\s+/);
		return [segs.length > 1 && !/\d/.test(segs[segs.length - 1]) ? segs.slice(0, -1).join(" ") : s];
	};
	const parts = splitRows(cleaned).flatMap((s) => { const out = toParts(s); kept += out.length; return out; });
	// 질문은 줄 단위로도 찾는다(금액·날짜가 없어 splitRows가 버린 질문 줄)
	for (const l of cleaned.split(/\r?\n/)) {
		if (!isQuestion(l) || !l.trim() || CANCELLED.test(l)) continue;
		// 긴 문단이면 질문 문장만 뽑는다(과제 정보·서술 문장은 빼고)
		const sens = l.trim().split(/(?<=[.?!。])\s+/);
		const qs = sens.length > 1 ? sens.filter((x) => QUESTION.test(x.trim())) : [l.trim()];
		for (const q0 of qs) {
			const q = q0.trim().replace(/^(?:그리고|또|또한|마지막으로|이번에|근데|그런데)\s*/, "");
			if (q && !questions.some((x) => { const b = x.replace(/ \(지출 건으로도 점검\)$/, ""); return q.includes(b) || b.includes(q); })) questions.push(q);
		}
	}
	const unclear: string[] = [];
	const parsed = parts.map((s, i) => parseRow(s, i + 1, project));
	const words = (t: string) => new Set((t.match(/[가-힣A-Za-z]{2,}/g) ?? []).filter((w) => !/^(?:승인|취소|승인취소|연구비카드|법인카드|개인카드|일시불|원|결제)$/.test(w)));
	for (let k = 0; k < cancelled.length; k++) {
		const amt = parseAmount(cancelled[k].replace(DATE_RE, " ").replace(/\b\d{1,2}:\d{2}\b/g, " ").replace(CARD_NOISE, " ").replace(/-\s*(?=\d)/, ""));
		if (!amt) continue;
		const cw = words(cancelled[k]);
		const before = parsed.slice(0, cancelAt[k]);
		let i = -1;
		for (let j = before.length - 1; j >= 0; j--) if (before[j].amount === amt && [...words(before[j].raw)].some((w) => cw.has(w))) { i = j; break; }
		if (i >= 0) { cancelled[k] += ` (원거래 '${parsed[i].raw.slice(0, 24)}…'도 함께 뺌)`; parsed.splice(i, 1); for (let q = k + 1; q < cancelAt.length; q++) cancelAt[q]--; }
	}
	const rows = parsed.filter((r) => {
		const bareNumber = !MONEY.test(r.raw) && !/\d{1,3}(?:,\d{3})+/.test(r.raw);
		const weak = (!r.date && !r.category && !r.payment && !r.indirect && !r.alcohol) || (!r.date && !r.payment && bareNumber);
		// 돈 단위가 있는 줄만 '읽기 어려운 줄'로 알린다. 없으면 과제 정보 같은 줄이라 조용히 뺀다
		if (weak && (MONEY.test(r.raw) || bareNumber && /\d{3,}/.test(r.raw))) unclear.push(r.raw);
		return !weak;
	}).map((r, i) => ({ ...r, no: i + 1 }));
	return { project, rows, questions, cancelled, unclear, ruleText };
}
