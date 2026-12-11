import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { checkUpdatesCached } from "./updates.ts";
import { AGENT_NAME, checkExpenses, citeArticle, formatRules, RULESET, ruleGuide, searchRules } from "./rnd/index.ts";
import { checkStructured } from "./rnd/structured.ts";
import { fitDisplay } from "./rnd/fit.ts";

export const SERVER_NAME = "rnd-clawback-check";
export const SERVER_VERSION = "0.4.1";

const INSTRUCTIONS = [
	`${AGENT_NAME}: 국가R&D 연구비 지출 내역을 정산 전에 점검해 환수(불인정) 위험을 찾는다.`,
	`판정·근거 조항·금액은 서버 코드가 ${RULESET}에 따라 정한다. 같은 글이면 같은 결과와 같은 지문이 나온다.`,
	"이용자가 지출 내역을 주면 반드시 check_expenses를 부르고, 이용자 글을 고치지 말고 그대로 text에 넣는다.",
	"돌려받은 결과 글은 그대로 보여 준다. 판정·조항·금액을 바꾸거나 새로 만들지 않는다. 설명은 결과 글 뒤에 덧붙인다.",
].join("\n");

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });

export function createServer(): McpServer {
	const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });

	server.registerTool(
		"check_expenses",
		{
			title: "연구비 지출 점검",
			description: [
				"연구비 지출 내역을 받아 건마다 판정(불인정 / 확인 필요 / 인정 가능), 근거 조항, 할 일, 필요 증빙을 돌려준다.",
				"카드·계좌 지출뿐 아니라 인건비·학생인건비·연구수당 지급 줄도 판정한다(몇 월분·참여율·학위과정·졸업일을 적으면 더 본다).",
				"이용자가 붙여 넣은 글(과제 종료일·기관 유형·지출 줄·CSV 포함)을 한 글자도 고치지 말고 그대로 text에 넣는다. 요약하거나 표로 바꾸지 않는다.",
				"돌려받은 글은 처음부터 '지문'까지 그대로 이용자에게 보여 준다.",
			].join(" "),
			inputSchema: z.object({ text: z.string().describe("이용자가 준 글 그대로") }),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ text: t }) => { const r = await checkExpenses(t); return text(fitDisplay(r)); },
	);

	server.registerTool(
		"check_structured",
		{
			title: "정리된 입력 점검",
			description: [
				"앞 단계(정리 담당)가 이용자 입력(글·영수증 사진·엑셀)을 읽어 JSON으로 정리한 것을 받아, check_expenses와 같은 규칙으로 판정한다.",
				"data는 정리 담당이 만든 JSON 글 그대로: {intent(greeting|question|expenses|mixed|other), project{endDate,startDate,orgType}, rows[{date,item,amount,payment,raw}], rule_text[], questions[]}.",
				"original에는 이용자가 보낸 원문을 그대로 넣는다(근거 구절 검증과, JSON이 깨졌을 때 원문을 직접 읽는 폴백에 쓴다).",
				"인사·사용법 질문은 안내를, 질문은 코드가 같은 규칙으로 낸 1차 답을, 지출 행은 건별 판정을 돌려준다. 돌려받은 글은 처음부터 '지문'까지 그대로 이용자에게 보여 준다.",
			].join(" "),
			inputSchema: z.object({
				data: z.string().describe("정리 담당이 만든 JSON 글 그대로"),
				original: z.string().optional().describe("이용자가 보낸 원문 그대로"),
			}),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ data, original }) => { const r = (await checkStructured(data, original ?? "")).result; return text(fitDisplay(r)); },
	);

	server.registerTool(
		"cite_article",
		{
			title: "고시·법령 조문 보기",
			description: "조문 원문을 돌려준다. 고시(「국가연구개발사업 연구개발비 사용 기준」, 과기정통부 고시 제2026-38호)·「국가연구개발혁신법」·같은 법 시행령을 다룬다. 앞에 '혁신법'이나 '시행령'을 붙이면 법령, 안 붙이면 고시다. 법령은 현행 본문과 시행 예정인 개정 내용(예: 제재 상한)을 함께 준다. 예: '제25조 제4항'(고시), '혁신법 제32조 제1항'(제재처분), '시행령 제64조'. 판정 근거나 제재처분을 설명할 때 이 원문을 인용한다.",
			inputSchema: z.object({ ref: z.string().describe("조항. 예: 제25조 제9항 / 혁신법 제32조 제1항 / 시행령 제64조") }),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ ref }) => text(citeArticle(ref)),
	);

	server.registerTool(
		"find_rulings",
		{
			title: "공식 해석·조문 찾기",
			description: [
				"지출 내용이나 궁금한 쟁점(구어체 질문도 됨)을 받아, 비슷한 공식 해석(IRIS 조문해석 답변·혁신법 매뉴얼 Q&A)과 관련 조문(고시·혁신법·시행령)을 일치율 순으로 돌려준다.",
				"해석마다 출처·결론(불인정/확인 필요/인정 가능)·근거 조항·요약을, 조문마다 조항·한 줄 발췌·cite_article에 넣을 조항을 담는다.",
				"규칙 점검에 안 걸린 쟁점을 설명할 때 쓰고, 돌려받은 글은 그대로 보여 준다. 비슷한 사례이지 같은 사안의 결론은 아니다.",
				"결과가 안 맞거나 '찾지 못했습니다'가 나오면 다른 낱말(고시 용어: 식대·회의비·학생인건비·소프트웨어 활용비 등)이나 상황 한 문장으로 한두 번 더 찾아 본다.",
			].join(" "),
			inputSchema: z.object({ text: z.string().describe("지출 한 줄 또는 쟁점·질문 그대로"), k: z.number().int().min(1).max(5).optional().describe("해석 몇 건(기본 3). 조문은 항상 최대 3건") }),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ text: t, k }) => text(formatRules(AGENT_NAME, t, searchRules(t, k ?? 3, 3))),
	);

	server.registerTool(
		"rule_guide",
		{
			title: "점검 범위",
			description: "이 점검이 무엇을 보는지(규칙 목록·범위 밖)와 입력 예시를 돌려준다. 이용자가 사용법을 물을 때 쓴다.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async () => text(ruleGuide()),
	);

	server.registerTool(
		"check_rule_updates",
		{
			title: "규정 최신 개정 확인",
			description: "번들한 규정(고시 제2026-38호·국가연구개발혁신법·같은 법 시행령)이 국가법령정보센터의 최신 개정과 같은지 확인한다. 이용자가 최신 개정·바뀐 규정을 물을 때, 또는 번들한 시행일 뒤의 날짜에 대해 조언하기 전에 쓴다. 번호·시행일만 견주고 조문 내용은 비교하지 않는다. 결과는 12시간 보관한다. 판정(check_expenses) 결과에는 영향이 없다.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
		},
		async () => text((await checkUpdatesCached()).text),
	);

	return server;
}
