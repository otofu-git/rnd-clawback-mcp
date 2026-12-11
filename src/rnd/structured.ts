/**
 * 구조화 입력(MCP check_structured) — 'AI가 먼저 읽는' 구조의 코드 쪽 입구.
 *
 * 앞 단계(정리 담당 AI)가 입력(글·사진·엑셀)을 읽어 JSON으로 정리해 준다:
 *   { intent, project{endDate,startDate,orgType}, rows[{date,item,amount,payment,raw}], rule_text[], questions[] }
 * 여기서는 그 JSON을 같은 판정 엔진(checkParsed)에 넣는다. 판정은 AI가 하지 않는다.
 *   - 날짜·금액·결제수단은 AI가 준 값을 우선한다(글로 되돌려 정규식이 다시 읽지 않는다). 비목·주류·인원 같은 낱말 판독은 기존 코드가 적요 글에서 한다.
 *   - 날짜·결제수단이 없어도 행을 버리지 않는다(판정에서 '확인 필요'로 남는다).
 *   - 인사·질문은 ask.ts로 코드가 답한다.
 *   - JSON이 아니거나 지출 행이 하나도 없는데 지출이라고 하면 원문(original)을 기존 checkExpenses로 읽는다(폴백).
 * 순수 함수다. 같은 JSON이면 같은 결과와 같은 지문이 나온다.
 */
import { AGENT_NAME, checkExpenses, checkParsed, EXAMPLE, parseInput, RULESET } from "./index.ts";
import { isSmallTalk, quickAnswer } from "./ask.ts";
import type { QuickAnswer } from "./ask.ts";
import { CANCELLED, parseRow, weekdayOf } from "./parse.ts";
import type { CheckResult, OrgType, Payment, Project, Row } from "./types.ts";

export interface StructuredRowIn { date?: string | null; item?: string; amount?: number | null; payment?: string | null; raw?: string | null }
export interface StructuredIn {
	intent?: string;
	project?: string | { endDate?: string | null; startDate?: string | null; reportDate?: string | null; orgType?: string | null } | null;
	rows?: (StructuredRowIn | string)[];
	rule_text?: string[];
	questions?: string[];
}
export interface StructuredOut { result: CheckResult; mode: "structured" | "fallback"; why?: string; unverified: number }

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s: unknown): s is string => typeof s === "string" && ISO.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const ORGS: OrgType[] = ["대학", "정부출연", "기타비영리", "영리"];
const PAY: [RegExp, Payment][] = [
	[/연구\s*비\s*카드|연구개발비\s*카드/, "연구비카드"], [/법인\s*카드|법카/, "법인카드"], [/개인\s*카드|사비|내\s*카드/, "개인카드"],
	[/계좌\s*이체|이체|송금/, "계좌이체"], [/현금/, "현금"], [/간편\s*결제|카카오\s*페이|네이버\s*페이|토스|삼성\s*페이|페이코|제로\s*페이/, "간편결제"],
];
const payOf = (s: unknown): Payment | undefined => (typeof s === "string" ? PAY.find(([re]) => re.test(s))?.[1] : undefined);
/** 앞의 지출을 가리키는 말 */
const DEICTIC = /(?:^|\s)(?:이거|이건|이게|이것|그거|그건|그게|저거|이\s*건|이\s*지출|이\s*내역|위\s*(?:건|지출|내역))/;
const squash = (s: string) => s.replace(/\s+/g, "");
const parseAmountOf = (s: string): number | undefined => { const m = /(\d[\d,]*)\s*원/.exec(s); return m ? Number(m[1].replace(/,/g, "")) : undefined; };

/** 모델이 코드 블록이나 앞뒤 설명을 붙여도 JSON 본문만 꺼낸다. 못 읽으면 null. */
export function readJson(data: unknown): StructuredIn | null {
	if (data && typeof data === "object") return data as StructuredIn;
	if (typeof data !== "string") return null;
	const t = data.replace(/```(?:json)?/gi, "");
	const a = t.indexOf("{"), b = t.lastIndexOf("}");
	if (a < 0 || b <= a) return null;
	try { const o = JSON.parse(t.slice(a, b + 1)); return o && typeof o === "object" ? (o as StructuredIn) : null; } catch { return null; }
}

function projectOf(p: StructuredIn["project"], original: string): Project {
	const fromAi: Project = {};
	if (typeof p === "string") Object.assign(fromAi, parseInput(p + "\n2000-01-01 x 1원").project);
	else if (p && typeof p === "object") {
		if (validDate(p.endDate)) fromAi.endDate = p.endDate;
		if (validDate(p.startDate)) fromAi.startDate = p.startDate;
		if (validDate(p.reportDate)) fromAi.reportDate = p.reportDate;
		if (typeof p.orgType === "string" && (ORGS as string[]).includes(p.orgType)) fromAi.orgType = p.orgType as OrgType;
	}
	// 빠진 칸은 원문의 과제 정보 줄을 코드가 읽어 채운다(AI가 놓쳤을 때의 안전망). AI가 준 값이 우선.
	const fromText = original ? parseInput(original).project : {};
	return { ...fromText, ...fromAi };
}

function toRow(r: StructuredRowIn | string, no: number, project: Project): { row: Row; unverified: boolean } | null {
	if (typeof r === "string") return r.trim() ? { row: parseRow(r.trim(), no, project), unverified: false } : null;
	if (!r || typeof r !== "object") return null;
	const item = String(r.item ?? "").trim();
	const date = validDate(r.date) ? r.date : undefined;
	const amount = typeof r.amount === "number" && Number.isFinite(r.amount) && r.amount >= 0 ? Math.round(r.amount) : undefined;
	const payment = payOf(r.payment);
	if (!item && amount === undefined && !date) return null;
	const canon = [date, item, amount !== undefined ? `${amount.toLocaleString("en-US")}원` : "", typeof r.payment === "string" && !payment ? r.payment : payment ?? ""].filter(Boolean).join(" ");
	const row = parseRow(canon, no, project);
	if (date) { row.date = date; row.weekday = weekdayOf(date); row.dateGuessed = false; }
	if (amount !== undefined) row.amount = amount;
	if (payment) row.payment = payment;
	return { row, unverified: false };
}

const needInput = (project: Project, questions: string[], display: string): CheckResult => ({
	kind: "need_input", project, rows: [], notes: [], counts: { "불인정": 0, "확인 필요": 0, "인정 가능": 0 }, disallowedAmount: 0, questions, cancelled: [], unclear: [], display,
});

function greetingDisplay(): string {
	return [
		`[${AGENT_NAME}] 안녕하세요. 연구비 지출이 나중에 불인정(환수)될 위험을 건마다 점검합니다.`,
		"이렇게 쓰세요: ① 지출 내역(한 줄에 한 건, 영수증 사진·CSV·엑셀·PDF 첨부도 됩니다) ② 질문(예: '소주 지출 가능해?', '개인카드로 결제해도 돼?').",
		"과제 종료일과 기관 유형(대학·출연연·영리 등)을 적으면 더 정확합니다.",
		"",
		EXAMPLE,
		"",
		`규칙판: ${RULESET}`,
	].join("\n");
}

/** 질문 한 건에 대한 코드 답 한 덩어리(글). 판정은 ask.ts → judgeRow. */
function quickBlock(a: QuickAnswer, i: number): string[] {
	if (a.kind === "greeting") return [];
	const out = [`**질문 ${i + 1}. ${a.question}**`];
	if (a.kind === "verdict") {
		out.push(`- 판정: **${a.verdict}**`);
		for (const f of a.findings.slice(0, 3)) {
			out.push(`- **[${f.verdict}] ${f.article}**: ${f.reason}`);
			if (f.todo) out.push(`  - 할 일: ${f.todo}`);
			if (f.ref) out.push(`  - 참고: ${f.ref}`);
		}
	} else if (a.kind === "clear") {
		out.push(`- 이 점검 규칙에서 '${a.topic}'에 걸리는 것은 찾지 못했습니다(적요로 본 비목: ${a.category}). 가능하다는 보장은 아닙니다. 날짜·종료일·금액이 있어야 보는 규칙(기간·한도·부가세)과 기관 자체규정은 건너뛰었습니다.`);
	} else {
		out.push("- 질문을 지출 항목으로 읽지 못했습니다.");
	}
	if (a.rulings.length) {
		out.push("- 비슷한 공식 해석(일치율 순 · 사안이 같다는 뜻은 아닙니다):");
		a.rulings.forEach((h, k) => out.push(`  ${k + 1}. ${h.source} · 결론: ${h.expect}${h.article ? ` · 근거 ${h.article}` : ""}`, `     ${h.basis}`));
	}
	return out;
}

export async function checkStructured(data: unknown, original = ""): Promise<StructuredOut> {
	const fallback = async (why: string): Promise<StructuredOut> => ({ result: await checkExpenses(original || (typeof data === "string" ? data : "")), mode: "fallback", why, unverified: 0 });
	const o = readJson(data);
	if (!o) return fallback("JSON을 읽지 못함");
	const project = projectOf(o.project, original);
	const intent = String(o.intent ?? "");
	const questions = (Array.isArray(o.questions) ? o.questions : []).map((q) => String(q).trim()).filter(Boolean);
	const ruleText = (Array.isArray(o.rule_text) ? o.rule_text : []).map((q) => String(q).trim()).filter(Boolean);
	const rows: Row[] = [];
	const cancelled: string[] = [];
	const cancelAt: number[] = []; // 취소 줄 앞에 지출 줄이 몇 개 있었나(원거래는 취소보다 앞에 있다)
	let unverified = 0;
	const rawIn = squash(original);
	// 사진·PDF 같은 첨부에서 읽은 줄은 글 원문에 없는 게 당연하다 → 글 원문에 금액 표기가 하나도 없으면(첨부 전용 입력) 근거 구절 대조를 하지 않는다
	const textHasAmounts = /\d[\d,.]*\s*(?:원|만|천|억)|[일이삼사오육칠팔구십백천만억]+\s*원/.test(original);
	for (const r of Array.isArray(o.rows) ? o.rows : []) {
		// 취소·환불·음수 금액은 사용이 아니다 → 지출 줄에서 빼고 원거래와 짝지어 함께 뺀다(글을 읽는 쪽 parseInput과 같은 처리)
		if (r && typeof r === "object") {
			const amt = typeof r.amount === "number" ? r.amount : undefined;
			const line = `${r.item ?? ""}${amt !== undefined && amt < 0 ? ` -${Math.abs(amt).toLocaleString("en-US")}원` : ""}`;
			if (CANCELLED.test(line)) { cancelled.push(`${String(r.item ?? "").trim()}${amt !== undefined ? ` ${Math.abs(amt).toLocaleString("en-US")}원` : ""}`.trim()); cancelAt.push(rows.length); continue; }
		}
		const made = toRow(r, rows.length + 1, project);
		if (!made) continue;
		rows.push(made.row);
		if (typeof r === "object" && r?.raw && rawIn && textHasAmounts && !rawIn.includes(squash(String(r.raw)))) unverified++;
	}
	const words = (t: string) => new Set((t.match(/[가-힣A-Za-z]{2,}/g) ?? []).filter((w) => !/^(?:승인|취소|승인취소|연구비카드|법인카드|개인카드|일시불|원|결제|환불|부분환불)$/.test(w)));
	for (let k = 0; k < cancelled.length; k++) {
		const amt = parseAmountOf(cancelled[k]);
		if (!amt) continue;
		const cw = words(cancelled[k]);
		let hit = -1;
		for (let j = Math.min(cancelAt[k], rows.length) - 1; j >= 0; j--) if (rows[j].amount === amt && [...words(rows[j].raw)].some((w) => cw.has(w))) { hit = j; break; }
		if (hit >= 0) { cancelled[k] += ` (원거래 '${rows[hit].raw.slice(0, 24)}…'도 함께 뺌)`; rows.splice(hit, 1); for (let q = k + 1; q < cancelAt.length; q++) cancelAt[q]--; }
	}
	rows.forEach((r, i) => { r.no = i + 1; });

	if (!rows.length) {
		if (cancelled.length) return { result: await checkParsed({ project, rows, questions, cancelled, unclear: [], ruleText }), mode: "structured", unverified };
		if ((intent === "expenses" || intent === "mixed") && original) return fallback("지출이라고 했지만 행이 없음");
		const asks = questions.slice(0, 5).map((q) => quickAnswer(q)).filter((a) => a.kind !== "greeting");
		if (asks.length) {
			const display = [
				`**[${AGENT_NAME}] 질문 ${asks.length}건에 대한 점검 결과입니다** (아래 설명에서 AI가 풀어 씁니다)`,
				"",
				...asks.flatMap((a, i) => [...quickBlock(a, i), ""]),
				"날짜·금액·종료일 없이 낱말만 보고 같은 규칙에 넣은 1차 답입니다. 지출 내역을 함께 넣으면 건마다 판정합니다. 한 줄에 한 건씩 날짜·적요·금액·결제수단을 적고, 첫 줄에 과제 종료일과 기관 유형을 적으세요.",
				"",
				`규칙판: ${RULESET}`,
			].join("\n");
			return { result: needInput(project, questions, display), mode: "structured", unverified };
		}
		if (intent === "greeting" || intent === "other" || intent === "question" || !questions.length) return { result: needInput(project, questions, greetingDisplay()), mode: "structured", unverified };
		return fallback("행도 질문도 없음");
	}

	const result = await checkParsed({ project, rows, questions, cancelled, unclear: [], ruleText });
	// 지출과 함께 온 질문 가운데 앞의 지출을 가리키는 말('이거 회의비로 처리해도 되나요?')은 그 지출의 건별 판정이 곧 답이다 → 따로 1차 답을 붙이지 않는다.
	const asks = questions.filter((q) => !DEICTIC.test(q)).slice(0, 5).map((q) => quickAnswer(q)).filter((a) => a.kind === "verdict" || a.kind === "clear");
	const extra: string[] = [];
	if (asks.length) extra.push("**질문에 대한 1차 답** (낱말만 보고 같은 규칙에 넣은 답입니다)", ...asks.flatMap((a, i) => ["", ...quickBlock(a, i)]), "");
	if (unverified) extra.push(`- AI가 옮긴 ${unverified}줄은 원문에서 근거 구절을 찾지 못했습니다. 원문과 견주어 보세요.`, "");
	if (extra.length) result.display = result.display.replace("\n**참고**\n", `\n${extra.join("\n")}\n**참고**\n`);
	return { result, mode: "structured", unverified };
}
