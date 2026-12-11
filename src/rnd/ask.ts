/**
 * 웹 화면용 짧은 질문 답 — "소주 지출 가능해?" "안녕?"에 코드로 바로 답한다.
 * 판정 규칙은 새로 만들지 않는다. 질문에서 대상 낱말만 뽑아 지출 한 줄로 가정하고 같은 규칙(judgeRow)에 넣는다.
 * 날짜·금액·비목을 몰라서 붙는 '확인 필요'는 답에서 뺀다. 순수 함수(시간·난수·네트워크·모델 없음).
 * 웹 화면(stream.ts)과 구조화 입력(structured.ts, MCP check_structured)이 같이 쓴다. 판정 규칙은 새로 만들지 않는다.
 */
import { judgeRow, parseRow, searchRules } from "./index.ts";
import type { Verdict } from "./index.ts";

export interface QuickFinding { verdict: Verdict; article: string; reason: string; todo?: string; ref?: string }
export interface QuickRuling { source: string; expect: string; article: string | null; basis: string; match: number }
export type QuickAnswer =
	/** 인사·도움말: 쓰는 법을 안내한다. */
	| { kind: "greeting"; question: string }
	/** 대상 낱말에 규칙이 걸림(불인정 또는 확인 필요). */
	| { kind: "verdict"; question: string; topic: string; verdict: Verdict; findings: QuickFinding[]; rulings: QuickRuling[] }
	/** 대상은 읽었지만 이 점검의 규칙에 걸리는 것이 없음(가능하다는 보장은 아님). */
	| { kind: "clear"; question: string; topic: string; category: string; rulings: QuickRuling[] }
	/** 대상을 읽지 못함. 대상 낱말로 찾은 가까운 공식 해석만 붙인다. */
	| { kind: "none"; question: string; topic: string; rulings: QuickRuling[] };

/** 정보가 없어서 붙는 규칙(날짜·비목·종료일·인적 정보): 질문에는 해당 없다. */
const MISSING_INFO = new Set(["NO_DATE", "UNCLASSIFIED", "DATE_GUESSED", "NO_END", "LABOR_INFO"]);
const RANK: Record<Verdict, number> = { "불인정": 0, "확인 필요": 1, "인정 가능": 2 };

/** 질문 꼬리에서 '묻는 말'이 시작되는 곳: '(지출|사용|…)(을) 가능|해도|돼|괜찮|…'. 그 앞이 대상이다. */
const CUE = /\s*(?:(?:지출|사용|집행|결제|구매|구입|계상|처리|청구|정산|지급)\s*(?:을|를|이|가|은|는|도)?\s*)?(?:해도|하면|해야|가능|불가|될까|되나|되는|되요|돼요|돼|되죠|괜찮|안\s*되|문제|인정|허용|써도|사도|타도|가도|내도|받아도|줘도|먹어도|마셔도|보내도|넣어도|[가-힣]\s*수\s*(?:있|없)|가요|나요|인가요|인지|일까|여부|알려)/;

/** 인사·사용법 질문. 문장 전체가 이것으로 시작할 때만 인사로 본다. */
const SMALL_TALK = /^(?:안녕|하이|헬로|hello|hi\b|hey\b|ㅎㅇ|반갑|반가워|처음|여보세요|누구|넌\s*뭐|뭐\s*(?:해|하는|할\s*수|도와|야|예요|에요)|무엇을\s*(?:할|도와)|무슨\s*일|도움말|사용법|어떻게\s*(?:써|쓰|사용)|help|고마워|고맙|감사|수고|좋은\s*(?:아침|하루))/i;

const tidy = (s: string) => s.replace(/[?？.!。]+\s*$/g, "").replace(/\s+/g, " ").trim();

export function isSmallTalk(text: string): boolean {
	const t = tidy(text ?? "");
	return !!t && t.length <= 30 && !/\d/.test(t) && SMALL_TALK.test(t);
}

/** '소주지출 가능해?' → '소주', '개인카드 결제해도 돼?' → '개인카드'. 묻는 말이 없으면 문장 전체(물음표만 뗌). */
export function questionTopic(question: string): string {
	const q = tidy(question.replace(/\s*\(지출 건으로도 점검\)\s*$/, ""));
	const m = CUE.exec(q);
	let t = m && m.index > 0 ? q.slice(0, m.index) : q;
	t = t.replace(/[,，\s]+$/, "");
	if (t.length > 2) t = t.replace(/(?:을|를|은|는)$/, "");
	if (t.length > 3) t = t.replace(/(?:으로|로)$/, "");
	return t.trim();
}

const irisSource = (src: string) => src.replace(/^IRIS (\d{4}-\d{2}-\d{2}) /, "IRIS 조문해석 공식 답변(질의 $1) ");

/** 대상 낱말로 찾은 공식 해석(일치율 0.5 미만은 뺀다 — 낱말 하나로 걸린 약한 일치가 위로 올라오지 않게). 질문 문장 전체보다 낱말만 넣을 때 정확하다. */
function rulingsFor(topic: string, min = 0.5): QuickRuling[] {
	if (!topic) return [];
	return searchRules(topic, 2, 0).rulings.filter((h) => h.match >= min).map((h) => ({
		source: irisSource(h.doc.source ?? ""), expect: h.doc.expect ?? "", article: h.doc.article ?? null, basis: h.doc.basis ?? "", match: Math.round(h.match * 100) / 100,
	}));
}

/** 질문에서 대상 낱말이 낱말 사전에 없는 말('술')이면 사전에 있는 말로 바꾼다. 기술·학술처럼 다른 낱말 안의 '술'은 건드리지 않는다. */
const TOPIC_SYNONYM: [RegExp, string][] = [[/(?<![가-힣])술(?=$|\s|을|은|이|도|값|자리|집)/g, "주류"]];

/** 날짜·금액 없이 말만으로 답이 정해지는 질문(종료일 뒤 지출, 회식). 판정 규칙에 새 조항을 만들지 않고 같은 조항의 원칙을 1차 답으로 낸다. */
const SPECIAL: [RegExp, QuickFinding][] = [
	[/종료(?:일)?\s*(?:이?\s*)?(?:지나|넘어|넘겨|뒤|후|이후)|(?:연구)?(?:개발)?\s*기간\s*(?:이\s*)?(?:끝|종료|지난|지나)/, {
		verdict: "불인정", article: "제22조 제4항",
		reason: "연구개발비는 연구개발기간 종료일 이전에 사용해야 합니다. 보고서 발간·정산 수수료·공공요금·연구수당 등 일부 비용과, 종료일 이전에 지출원인행위(계약·발주)를 한 금액은 사용실적 보고일까지 쓸 수 있는 예외가 있습니다.",
		todo: "종료일 이전에 계약이나 발주를 마쳤는지, 예외 비용에 해당하는지 확인하세요. 지출 내역을 넣으면 건마다 판정합니다.",
	}],
	[/회식|뒤풀이|팀\s*저녁|팀\s*식사/, {
		verdict: "확인 필요", article: "제25조 제4항",
		reason: "회식(친목 식사)은 연구개발과제와 관련된 회의에 딸린 식사로 볼 수 있을 때에만 회의비로 쓸 수 있습니다. 과제 참여연구자끼리만 모인 식사는 인정되지 않고, 술이 곁들여지면 그 식비 전액이 불인정입니다(제21조 제4항 제2호).",
		todo: "회의였다면 회의 목적·참석자(외부 참석자 포함 여부)를 적어 지출 내역으로 넣으세요.",
	}],
];

const BEFORE_END = /종료(?:일)?\s*(?:\d+\s*개월\s*)?(?:이?\s*)?(?:전|이전)|기간\s*(?:이\s*)?(?:끝나기|종료되기)\s*전/;
const AFTER_EXCEPT = /논문\s*게재료|게재료|저술|출판|보고서|발간|정산\s*수수료|공공요금|제세공과금|연구수당/;
const AFTER_EXCEPT_FINDING: QuickFinding = {
	verdict: "확인 필요", article: "제22조 제4항",
	reason: "보고서 발간·평가 관련 비용·정산 수수료·공공요금·제세공과금과 연구수당은 연구개발기간이 끝난 뒤에도 사용실적 보고일까지 쓸 수 있습니다. 논문게재료·저술출판비용은 중앙행정기관의 장이 인정하면 종료일부터 2년 뒤까지 쓸 수 있습니다(제22조 제4항 제1·2·4호).",
	todo: "어느 예외에 해당하는지, 전문기관이 인정했는지 확인하세요. 지출 내역을 넣으면 건마다 판정합니다.",
};

export function quickAnswer(question: string): QuickAnswer {
	const q = question.replace(/\s*\(지출 건으로도 점검\)\s*$/, "").trim();
	if (isSmallTalk(q)) return { kind: "greeting", question: q };
	let topic = questionTopic(q);
	for (const [re, to] of TOPIC_SYNONYM) topic = topic.replace(re, to);
	let sp = SPECIAL.find(([re]) => re.test(q));
	// 종료일 '전'·'2개월 전까지' 질문은 종료 뒤 안내가 아니다. 종료 뒤에도 쓸 수 있는 예외 비용(제22조 제4항 제1·2·4호)은 '불인정' 대신 '확인 필요'로 예외를 알린다.
	if (sp && sp[1].article === "제22조 제4항") {
		if (BEFORE_END.test(q)) sp = undefined;
		else if (AFTER_EXCEPT.test(q)) sp = [sp[0], AFTER_EXCEPT_FINDING];
	}
	if (sp && !/주류|술|맥주|소주|와인/.test(topic)) return { kind: "verdict", question: q, topic, verdict: sp[1].verdict, findings: [sp[1]], rulings: rulingsFor(topic) };
	const row = parseRow(topic, 1, {});
	const rr = judgeRow(row, {});
	const findings: QuickFinding[] = rr.findings
		.filter((f) => f.verdict !== "인정 가능" && !MISSING_INFO.has(f.rule))
		.sort((a, b) => RANK[a.verdict] - RANK[b.verdict])
		.map((f) => ({ verdict: f.verdict, article: f.article, reason: f.reason, todo: f.todo, ref: f.ref }));
	const rulings = rulingsFor(topic);
	if (findings.length) return { kind: "verdict", question: q, topic, verdict: findings[0].verdict, findings, rulings };
	if (row.category) return { kind: "clear", question: q, topic, category: row.category, rulings };
	return { kind: "none", question: q, topic, rulings };
}
