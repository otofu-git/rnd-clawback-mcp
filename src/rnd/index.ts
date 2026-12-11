/**
 * 연구비 환수 위험 찾기 — 입구.
 * checkExpenses(글) → 판정 결과(글 + 지문). citeArticle(조항) → 고시 원문.
 * 순수 함수다. 같은 글이면 같은 결과와 같은 지문이 나온다.
 */
import articlesJson from "../../data/rnd/articles.json" with { type: "json" };
import lawJson from "../../data/rnd/law-articles.json" with { type: "json" };
import { CATEGORIES, CATEGORY_RULESET, parseInput } from "./parse.ts";
import { crossFindings, dayName, judgeRow, RULE_LIST, RULE_WEIGHT } from "./rules.ts";
import { findRulings, oneLine, type FindOpts, type Ruling } from "./precedents.ts";
import type { Action, CheckResult, ChecklistItem, Project, QuestionHits, RowResult, Verdict } from "./types.ts";
import { searchRules as searchRulesFn, SHOW_MIN_MATCH } from "./search.ts";

export type * from "./types.ts";
export { findRulings, tokenize } from "./precedents.ts";
export { searchRules, formatRules } from "./search.ts";
export type { RuleHit, RulesResult } from "./search.ts";
export type { Ruling } from "./precedents.ts";
export { parseInput, parseAmount } from "./parse.ts";
export { parseRow } from "./parse.ts";
export { minusMonths, judgeRow, crossFindings, RULE_LIST, INNOVATION_EFFECTIVE, STUDENT_BASE } from "./rules.ts";

interface ArticleData { title: string; text: string; paragraphs: Record<string, string> }
const GOSI = articlesJson as { source: string; notice: string; effective: string; articles: Record<string, ArticleData> };

export const AGENT_NAME = "연구비 환수 위험 찾기";
export const RULESET = `${GOSI.notice}(${GOSI.effective} 시행) · 점검 규칙 ${CATEGORY_RULESET}`;
const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;

export const EXAMPLE = [
	"예시(그대로 붙여 넣어 보세요):",
	"```",
	"과제 종료 2026-12-31, 대학",
	"2026-11-20 소프트웨어 구독 420만원 연구비카드",
	"2026-12-02 회의 식대 12만원 4명 참여연구자만 연구비카드",
	"2026-10-15 시약 35만원 연구비카드",
	"2026-11-25 학생인건비 석사A 11월분 참여율 50% 110만원 계좌이체",
	"```",
].join("\n");

async function sha8(s: string): Promise<string> {
	const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
	return [...new Uint8Array(d)].slice(0, 4).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function orgLabel(p: Project): string {
	if (!p.orgType) return "기관 유형 미기재";
	return p.orgType === "영리" ? "영리기관" : p.orgType === "대학" ? "대학(비영리)" : p.orgType === "정부출연" ? "정부출연연구기관" : "기타 비영리기관";
}

/** 비슷한 공식 해석을 보이는 최소 점수 · 인정 가능 판정을 확인 필요로 올리는 최소 점수(개발용 사례로 맞춤). */
export const PRECEDENT_SHOW_MIN = 0.3;
export const PRECEDENT_FLAG_MIN = 0.6;
export interface CheckOpts { precedents?: false | (FindOpts & { showMin?: number; flagMin?: number }) }

function rowLine(rr: RowResult, ruling?: Ruling): string[] {
	const r = rr.row;
	const head = [
		r.date ? `${r.date}(${dayName(r.weekday!)})${r.dateGuessed ? "·연도 추정" : ""}` : "날짜 없음",
		r.item || "(적요 없음)",
		r.amount !== undefined ? won(r.amount) : "금액 없음",
	].join(" ");
	const def = CATEGORIES.find((c) => c.id === r.category);
	const labor = r.group === "인건비" || r.group === "학생인건비" || r.group === "연구수당";
	const meta = [
		r.category ? `비목 ${r.category}${def?.article ? `(${def.article})` : ""}${r.categorySource === "keyword" ? "·적요로 추정" : ""}` : "비목 모름",
		labor && r.person ? `받는 사람 ${r.person}` : "",
		r.group === "학생인건비" && r.studentLevel ? `${r.studentLevel}과정` : labor && r.role && r.role !== "학생연구자" ? r.role : "",
		labor && r.payMonth ? `${r.payMonth}분` : "",
		labor && r.rate !== undefined ? `참여율 ${r.rate}%` : "",
		labor && r.totalRate !== undefined ? `총 참여율 ${r.totalRate}%` : "",
		labor && r.graduationDate ? `졸업 ${r.graduationDate}` : "",
		labor && r.allowanceBase ? `연구수당 계상액 ${won(r.allowanceBase)}` : "",
		r.viaInnovation ? "연구혁신비로 집행" : "",
		r.payment ? `결제 ${r.payment}` : "",
		r.attendees ? `${r.attendees}명` : "",
		r.participantsOnly === true ? "참여연구자만" : r.participantsOnly === false ? "외부 참석자 있음" : "",
		r.contractDate ? `계약 ${r.contractDate}` : "",
		r.installDate ? `설치 ${r.installDate}` : "",
	].filter(Boolean).join(" · ");
	// 빌더 화면은 마크다운으로 그린다 → 머리줄은 굵게, 나머지는 목록. 원문(API)으로 읽어도 같은 모양이다.
	const out = [`**${r.no}) ${rr.verdict}** | ${head}`, `- ${meta}`];
	const order: Record<string, number> = { "불인정": 0, "확인 필요": 1, "인정 가능": 2 };
	for (const f of [...rr.findings].sort((a, b) => order[a.verdict] - order[b.verdict])) {
		if (f.verdict === "인정 가능" && rr.verdict !== "인정 가능") continue;
		out.push(`- **[${f.verdict}] ${f.article}**: ${f.reason}`);
		if (f.todo) out.push(`  - 할 일: ${f.todo}`);
		if (f.ref) out.push(`  - 참고: ${f.ref}`);
	}
	if (!rr.findings.length) out.push("- **[인정 가능]** 점검한 규칙에 걸리는 것이 없습니다(정산 통과를 보장하지는 않습니다).");
	if (ruling) out.push(`- 비슷한 해석: ${ruling.source} — ${oneLine(ruling.basis)} (결론: ${ruling.expect})`);
	if (rr.evidence.length) out.push(`- 증빙: ${rr.evidence.join(" / ")}`);
	return out;
}

const SEVERITY: Record<Verdict, number> = { "불인정": 0, "확인 필요": 1, "인정 가능": 2 };
const shortItem = (s: string | undefined, n = 18) => { const t = (s || "적요 없음").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n) + "…" : t; };
const nums = (ns: number[]) => `${[...ns].sort((a, b) => a - b).join("·")}번`;

/** 먼저 할 일(최대 3가지): 불인정 → 확인 필요, 금액이 큰 줄부터. 같은 할 일은 줄 번호를 묶는다. 판정은 바꾸지 않고 줄별 결과에서 뽑기만 한다. */
function topActions(results: RowResult[], disallowedOf: (rr: RowResult) => number): Action[] {
	const risky = results.filter((rr) => rr.verdict !== "인정 가능")
		.sort((a, b) => SEVERITY[a.verdict] - SEVERITY[b.verdict] || (b.verdict === "불인정" ? disallowedOf(b) - disallowedOf(a) : (b.row.amount ?? 0) - (a.row.amount ?? 0)) || a.row.no - b.row.no);
	const groups: { todo: string; verdict: Verdict; article: string; rows: RowResult[] }[] = [];
	for (const rr of risky) {
		const f = [...rr.findings].sort((a, b) => SEVERITY[a.verdict] - SEVERITY[b.verdict] || (RULE_WEIGHT[b.rule] ?? 0) - (RULE_WEIGHT[a.rule] ?? 0)).find((x) => x.verdict === rr.verdict);
		if (!f) continue;
		const todo = f.todo || f.reason;
		const g = groups.find((x) => x.todo === todo && x.verdict === rr.verdict);
		if (g) g.rows.push(rr); else groups.push({ todo, verdict: rr.verdict, article: f.article, rows: [rr] });
	}
	return groups.slice(0, 3).map((g) => {
		const one = g.rows.length === 1 ? g.rows[0] : undefined;
		return {
			rows: g.rows.map((x) => x.row.no).sort((a, b) => a - b), verdict: g.verdict, article: g.article, todo: g.todo,
			item: one ? shortItem(one.row.item) : undefined,
			amount: one && one.row.amount !== undefined ? (g.verdict === "불인정" ? disallowedOf(one) : one.row.amount) : undefined,
		};
	});
}
function actionLine(a: Action, i: number): string {
	const what = a.rows.length === 1 ? `${a.rows[0]}번 ${a.item ?? ""}${a.amount !== undefined ? ` ${won(a.amount)}` : ""}` : `${nums(a.rows)}(${a.rows.length}건)`;
	return `${i + 1}. **${what} · ${a.verdict}**(${a.article}) — ${a.todo}`;
}

/** 증빙 체크리스트: 줄마다 붙은 증빙을 모아 같은 것끼리 줄 번호를 묶는다. */
function evidenceChecklist(results: RowResult[]): ChecklistItem[] {
	const map = new Map<string, number[]>();
	for (const rr of results) for (const e of rr.evidence) map.set(e, [...(map.get(e) ?? []), rr.row.no]);
	return [...map].map(([text, rows]) => ({ text, rows }));
}

const RELATIVE_DATE = /어제|그제|그저께|오늘|내일|모레|지난\s*(?:주|달|번)|이번\s*(?:주|달)|저번\s*(?:주|달)|다음\s*(?:주|달)|지난주|지난달|이번주|이번달|다음주|다음달|며칠\s*전|일주일\s*전|엊그제/;

/** IRIS 목록의 날짜는 질의 등록일이다(답변일은 공개되지 않음). */
const irisSource = (src: string) => src.replace(/^IRIS (\d{4}-\d{2}-\d{2}) /, "IRIS 조문해석 공식 답변(질의 $1) ");

/** 질문과 가까운 공식 해석 3건·조문 3건(일치율이 낮은 것은 뺀다). 하나도 없으면 undefined. */
export function answerQuestions(query: string): QuestionHits | undefined {
	const r = searchRulesFn(query, 3, 3);
	const rulings = r.rulings.filter((h) => h.match >= SHOW_MIN_MATCH).map((h) => ({
		source: irisSource(h.doc.source ?? ""), expect: h.doc.expect ?? "", article: h.doc.article, basis: h.doc.basis ?? "", stale: h.doc.stale, match: Math.round(h.match * 100) / 100,
	}));
	const articles = r.articles.filter((h) => h.match >= SHOW_MIN_MATCH).map((h) => ({
		label: h.doc.label ?? "", title: h.doc.artTitle ?? "", cite: h.doc.cite ?? "", excerpt: oneLine(h.doc.excerpt ?? h.doc.content ?? "", 110), match: Math.round(h.match * 100) / 100,
	}));
	return rulings.length || articles.length ? { rulings, articles } : undefined;
}

function questionDisplay(questions: string[], a: QuestionHits, cancelledN: number): string {
	const lines = [
		`**[${AGENT_NAME}] 질문과 가까운 공식 해석과 조문입니다** (아래 설명에서 AI가 답합니다)`,
		"",
		"**질문**",
		...questions.map((q) => `- ${q}`),
	];
	if (a.rulings.length) {
		lines.push("", "**비슷한 공식 해석** (일치율 순 · 사안이 같다는 뜻은 아닙니다)");
		a.rulings.forEach((h, i) => lines.push(`${i + 1}. ${h.source} · 결론: ${h.expect}${h.article ? ` · 근거 ${h.article}` : ""}${h.stale ? " · 답변 당시 규정(현행과 다를 수 있음)" : ""}`, `   ${h.basis}`));
	}
	if (a.articles.length) {
		lines.push("", "**관련 조문**");
		a.articles.forEach((h, i) => lines.push(`${i + 1}. ${h.label}(${h.title}): ${h.excerpt}`));
	}
	lines.push(
		"",
		...(cancelledN ? [`취소·환불 전표로 보이는 ${cancelledN}줄은 사용이 아니라서 점검하지 않았습니다.`] : []),
		"지출 내역을 함께 넣으면 건마다 판정합니다. 한 줄에 한 건씩 날짜·적요·금액·결제수단을 적고, 첫 줄에 과제 종료일과 기관 유형을 적으세요.",
		"",
		`규칙판: ${RULESET}`,
	);
	return lines.join("\n");
}

export type Parsed = ReturnType<typeof parseInput>;

export async function checkExpenses(text: string, opts: CheckOpts = {}): Promise<CheckResult> {
	return checkParsed(parseInput(text ?? ""), opts);
}

/** 읽은 결과(과제·행·질문…)를 판정한다. 글을 읽는 쪽(parseInput)과 AI가 정리해 준 구조화 입력(structured.ts)이 같이 쓴다. */
export async function checkParsed(parsed: Parsed, opts: CheckOpts = {}): Promise<CheckResult> {
	const { project, rows, questions, cancelled, unclear, ruleText } = parsed;
	const ruleNote = ruleText.length ? `기관 규정으로 보이는 줄 ${ruleText.length}개는 지출로 판정하지 않았습니다. 아래 설명에서 AI가 이 규정과 지출을 줄마다 대조합니다(참고용, 판정은 고시 기준).` : "";
	const counts: Record<Verdict, number> = { "불인정": 0, "확인 필요": 0, "인정 가능": 0 };
	// 질문 줄은 점검하지 않고 따로 보여 준다(설명 담당이 답한다)
	const uBlock = unclear.length ? ["", "**지출로 읽기 어려운 줄** (날짜·적요·결제수단이 없어 판정하지 않았습니다)", ...unclear.map((u) => `- ${u}`)] : [];
	const qBlock = questions.length ? ["", "**질문이 있는 줄** (아래 설명에서 답합니다)", ...questions.map((q) => `- ${q}`)] : [];
	if (!rows.length) {
		// 질문만 들어오면(지출 줄 없음) 질문과 가까운 공식 해석·조문을 먼저 보여 준다. 답은 아래 설명에서 AI가 쓴다.
		const answers = questions.length && !unclear.length ? answerQuestions(questions.join(" ")) : undefined;
		if (answers) {
			return {
				kind: "need_input", project, rows: [], notes: [], counts, disallowedAmount: 0, questions, cancelled, unclear, answers,
				display: questionDisplay(questions, answers, cancelled.length),
			};
		}
		return {
			kind: "need_input", project, rows: [], notes: [], counts, disallowedAmount: 0, questions, cancelled, unclear,
			display: [
				`[${AGENT_NAME}] ${unclear.length ? "지출로 읽을 수 있는 줄이 없습니다." : questions.length ? "점검할 지출 내역이 없습니다(질문만 있습니다)." : "지출 내역을 찾지 못했습니다."}`,
				"한 줄에 한 건씩 날짜·적요·금액·결제수단을 적어 주세요. 과제 종료일과 기관 유형(대학·출연연·영리 등)도 적으면 더 정확합니다.",
				"영수증 사진이나 CSV·엑셀·PDF를 첨부했는데 이 안내가 나왔다면 첨부에서 지출 줄을 읽지 못한 것입니다. 첨부 내용을 한 줄에 한 건씩 글로 옮겨 적어 다시 넣어 주세요.",
				...(cancelled.length ? [`취소·환불 전표로 보이는 ${cancelled.length}줄은 사용이 아니라서 점검하지 않았습니다.`] : []),
				...(ruleNote ? [ruleNote] : []),
				...uBlock,
				...qBlock,
				"",
				EXAMPLE,
			].join("\n"),
		};
	}
	const cross = crossFindings(rows, project);
	const results = rows.map((r) => judgeRow(r, project, cross.get(r.no)));
	// 비슷한 해석 줄은 기본으로 끈다(12/8 검증용에서 판정 개선 0, 결론이 반대인 해석이 붙는 경우가 있음). find_rulings 도구로만 쓴다.
	const po = opts.precedents === undefined || opts.precedents === false ? undefined : opts.precedents;
	const rulings = new Map<number, Ruling>();
	if (po) {
		for (const rr of results) {
			const top = findRulings(rr.row.raw, 1, po)[0];
			if (!top || top.score < (po.showMin ?? PRECEDENT_SHOW_MIN)) continue;
			rulings.set(rr.row.no, top);
			if (rr.verdict === "인정 가능" && top.expect === "불인정" && top.score >= (po.flagMin ?? PRECEDENT_FLAG_MIN)) {
				rr.findings.push({ rule: "PRECEDENT", verdict: "확인 필요", article: top.article || "공식 해석", reason: `비슷한 공식 해석의 결론이 불인정입니다: ${oneLine(top.basis, 120)}`, ref: top.source });
				rr.verdict = "확인 필요";
			}
		}
	}
	for (const rr of results) counts[rr.verdict]++;
	// 불인정 금액: 줄 전체가 막히면 그 금액, 일부(부가세분·초과분)만 막히면 그 일부
	const disallowedOf = (rr: RowResult) => {
		const no = rr.findings.filter((f) => f.verdict === "불인정");
		const whole = rr.row.amount ?? 0;
		if (!no.length || no.some((f) => f.amount === undefined)) return whole;
		return Math.min(whole, Math.max(...no.map((f) => f.amount!)));
	};
	const disallowedAmount = results.filter((rr) => rr.verdict === "불인정").reduce((s, rr) => s + disallowedOf(rr), 0);
	// 판정별 금액: 불인정 줄은 막히는 부분만 불인정, 나머지는 그 줄에 확인 필요가 있으면 확인 필요, 없으면 인정 가능
	const amounts = { total: 0, disallowed: 0, check: 0, allowed: 0, noAmount: 0 };
	for (const rr of results) {
		const a = rr.row.amount;
		if (a === undefined) { amounts.noAmount++; continue; }
		amounts.total += a;
		if (rr.verdict === "확인 필요") { amounts.check += a; continue; }
		if (rr.verdict === "인정 가능") { amounts.allowed += a; continue; }
		const no = Math.min(a, disallowedOf(rr));
		amounts.disallowed += no;
		if (a > no) { if (rr.findings.some((f) => f.verdict === "확인 필요")) amounts.check += a - no; else amounts.allowed += a - no; }
	}

	const notes: string[] = [];
	if (ruleNote) notes.push(ruleNote);
	if (cancelled.length) notes.push(`취소 전표로 보이는 ${cancelled.length}줄은 점검에서 뺐습니다: ${cancelled.map((c) => { const [base, off] = c.split(" (원거래 "); return `'${base.length > 30 ? base.slice(0, 30) + "…" : base}'${off ? ` (원거래 ${off}` : ""}`; }).join(", ")}. 같은 결제가 다시 승인됐다면 그 줄만 봅니다.`);
	if (results.some((rr) => !rr.row.date && RELATIVE_DATE.test(rr.row.raw))) notes.push("'어제·지난주·이번달'처럼 오늘을 기준으로 한 날짜는 읽지 않습니다(같은 글이면 언제 넣어도 같은 결과가 나오게 하려는 것). '2026-12-08'처럼 날짜를 적어 다시 넣으세요.");
	if (!project.endDate) notes.push("과제 종료일이 없어 기간 규칙(제22조 제4항, 제23조 제6항, 제25조 제9항)은 건너뛰었습니다. '과제 종료 2026-12-31'처럼 적어 주세요.");
	if (!project.orgType) notes.push("기관 유형이 없어 기관별 규칙(부가세·전문가 활용비·인건비 현금 계상·참여율 상한)은 건너뛰었습니다. 대학·출연연·영리 중 하나를 적어 주세요.");
	const laborRows = results.filter((rr) => ["인건비", "학생인건비", "연구수당"].includes(rr.row.group ?? ""));
	if (laborRows.length) {
		notes.push("인건비 줄에 '11월분'·'참여율 50%'·'총 참여율 110%'·'석사과정'·'졸업 2026-08-20'을 적으면 더 많이 점검합니다. 이름 대신 '석사A'·'연구원B'처럼 적되, 같은 사람은 같은 표기로 적으면 묶어 봅니다.");
		notes.push("총인건비계상률은 다른 과제·다른 기관 몫까지 합쳐야 해서, 적어 준 숫자와 이 글 안의 줄만으로 봅니다.");
	}
	if (results.some((rr) => rr.row.categorySource === "keyword")) notes.push("'적요로 추정'한 비목이 틀리면 '[회의비]'처럼 비목을 적어 다시 넣으세요.");
	if (results.some((rr) => rr.row.dateGuessed)) notes.push("연도 없이 적은 날짜는 과제 기간으로 연도를 추정했습니다('연도 추정'). 다르면 연도를 적어 다시 넣으세요.");
	notes.push("'인정 가능'은 이 점검의 규칙에 걸리지 않았다는 뜻입니다. 기관 자체규정·증빙·과제 협약 조건까지 통과한다는 보장은 아닙니다.");
	notes.push("요일만 보고 공휴일은 따로 반영하지 않습니다.");
	notes.push("기관 자체규정에 맡긴 한도(1인 식대 등)와 과제 전체 한도(외부 전문기술 40%, 연구혁신비 10%, 연구수당 20%)는 이 점검에서 계산하지 않습니다. 기관 규정 문서를 함께 첨부하면 아래 설명에서 AI가 대조합니다(AI 대조는 참고용).");
	notes.push("고시 문언에 따른 1차 점검입니다. 최종 판단은 기관 연구비 담당 부서와 전문기관이 합니다.");

	const canonical = JSON.stringify({
		ruleset: RULESET, project,
		rows: results.map((rr) => ({ d: rr.row.date, a: rr.row.amount, c: rr.row.category, p: rr.row.payment, v: rr.verdict, f: rr.findings.map((f) => [f.rule, f.verdict, f.article]) })),
	});
	const fingerprint = await sha8(canonical);
	const actions = topActions(results, disallowedOf);
	const checklist = evidenceChecklist(results);

	const display = [
		`**[${AGENT_NAME}] ${results.length}건 · 불인정 ${counts["불인정"]} · 확인 필요 ${counts["확인 필요"]} · 인정 가능 ${counts["인정 가능"]}${disallowedAmount ? ` · 불인정 금액 ${won(disallowedAmount)}` : ""}**`,
		"",
		`과제: ${project.startDate ? `시작 ${project.startDate} · ` : ""}${project.endDate ? `종료 ${project.endDate}` : "종료일 미기재"} · ${orgLabel(project)}${project.reportDate ? ` · 보고일 ${project.reportDate}` : ""}`,
		`금액: 합계 ${won(amounts.total)} · 불인정 ${won(amounts.disallowed)} · 확인 필요 ${won(amounts.check)} · 인정 가능 ${won(amounts.allowed)}${amounts.noAmount ? ` · 금액 못 읽음 ${amounts.noAmount}건` : ""}`,
		"",
		"**먼저 할 일**",
		...(actions.length ? actions.map(actionLine) : ["- 점검한 규칙에 걸린 건이 없습니다. 아래 증빙 체크리스트대로 증빙을 갖추세요(정산 통과를 보장하지는 않습니다)."]),
		"",
		"**건별 결과**",
		"",
		...results.flatMap((rr) => [...rowLine(rr, rulings.get(rr.row.no)), ""]),
		...(checklist.length ? ["**증빙 체크리스트**", ...checklist.map((c) => `- [ ] ${c.text} — ${nums(c.rows)}`), ""] : []),
		...(uBlock.length ? [...uBlock.slice(1), ""] : []),
		...(qBlock.length ? [...qBlock.slice(1), ""] : []),
		"**참고**",
		...notes.map((n) => `- ${n}`),
		"",
		`규칙판: ${RULESET} · 지문 ${fingerprint}`,
	].join("\n");

	const disallowedByRow = Object.fromEntries(results.filter((rr) => rr.verdict === "불인정").map((rr) => [rr.row.no, disallowedOf(rr)]));
	return { kind: "result", project, rows: results, notes, display, fingerprint, counts, disallowedAmount, actions, checklist, questions, cancelled, unclear, disallowedByRow, amounts };
}

interface LawVersion { title: string; number: string; effective: string; articles: Record<string, ArticleData> }
const LAWS = lawJson as unknown as Record<"혁신법" | "혁신법 시행령", { current: LawVersion; next: LawVersion }>;

function citeLaw(which: "혁신법" | "혁신법 시행령", key: string, para: string | undefined): string {
	const { current, next } = LAWS[which];
	const pick = (v: LawVersion) => {
		const a = v.articles[key];
		return a ? { title: a.title, body: para ? a.paragraphs[para] : a.text } : undefined;
	};
	const cur = pick(current);
	const nxt = pick(next);
	if (!cur && !nxt) return `「${current.title}」에 ${key}가 없습니다.`;
	if (!cur?.body && !nxt?.body) return `「${current.title}」 ${key}(${cur?.title ?? nxt!.title})에 제${para}항이 없습니다.`;
	const t = cur?.title ?? nxt!.title;
	const at = `${key}(${t})${para ? ` 제${para}항` : ""}`;
	const changed = !!nxt && nxt.body !== cur?.body;
	const note = `※ 개정 예정(${next.effective} 시행, ${next.number}):`;
	const lines = cur?.body
		? [`「${current.title}」 ${at} (현행, ${current.effective} 시행)`, cur.body]
		: [`「${current.title}」 ${at} (현행 ${current.effective} 시행 본문에는 없음)`];
	if (changed) lines.push("", `${note} ${nxt!.body ?? (para ? "이 항이 없어짐" : "이 조가 없어짐")}`);
	else if (cur?.body && !nxt) lines.push("", `${note} 이 조가 없어짐`);
	lines.push("", `출처: 국가법령정보센터 · ${current.title} ${current.number}${changed ? ` · ${next.number}(개정 예정)` : ""}`);
	return lines.join("\n");
}

/** "제25조 제9항" "25조 9항" "제25조의2" → 고시 원문. "혁신법 제32조 제1항" "시행령 제64조" → 법령 원문(현행 + 개정 예정) */
export function citeArticle(ref: string): string {
	const m = /제?\s*(\d+)\s*조(?:\s*의\s*(\d+))?(?:\s*제?\s*(\d+)\s*항)?/.exec(ref ?? "");
	if (!m) return `조항을 읽지 못했습니다. '제25조 제9항'처럼 적어 주세요.`;
	const target = /시행령|영\s*제/.test(ref) ? "혁신법 시행령" : /혁신법|(^|\s)법\s*제/.test(ref) ? "혁신법" : null;
	if (target) return citeLaw(target, `제${m[1]}조${m[2] ? `의${m[2]}` : ""}`, m[3]);
	const key = `제${m[1]}조${m[2] ? `의${m[2]}` : ""}`;
	const a = GOSI.articles[key];
	if (!a) return `${GOSI.notice}에 ${key}가 없습니다.`;
	const body = m[3] ? a.paragraphs[m[3]] : a.text;
	if (!body) return `${key}(${a.title})에 제${m[3]}항이 없습니다.`;
	return [`${key}(${a.title})${m[3] ? ` 제${m[3]}항` : ""}`, body, "", `출처: ${GOSI.notice}(${GOSI.effective} 시행) · ${GOSI.source}`].join("\n");
}

/**
 * 빌더 'API 요청' 카드가 주소에 싣느라 바꾼 글을 되돌린다: '¶'(또는 ';') → 줄바꿈, '퍼센트' → '%'.
 * 빌더는 주소를 validators.url로 검사하는데 공백·&·#·;가 있으면 막는다(12/8 실측). 그래서 빌더에서 줄바꿈을 '¶'로 바꿔 보낸다.
 */
export function fromBuilderQuery(q: string): string {
	return q.replace(/\s*[¶;]\s*/g, "\n").replace(/\s*퍼센트/g, "%").trim();
}

export function ruleGuide(): string {
	return [
		`[${AGENT_NAME}] 점검하는 것 — ${RULESET}`,
		...RULE_LIST.map((r, i) => `${i + 1}. ${r}`),
		"",
		"판정 범위 밖: 간접비·보안수당·위탁연구개발비, 기관 자체규정의 한도, 과제 전체 한도(수정인건비 20% 등), 동시 수행 과제 수 제한.",
		"",
		EXAMPLE,
	].join("\n");
}
