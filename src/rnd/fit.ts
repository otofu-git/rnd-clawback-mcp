/**
 * 긴 점검 결과를 빌더 MCP 카드가 받을 수 있는 길이로 줄인다.
 *
 * 빌더의 'MCP 도구' 카드(모델 없이 도구 결과를 받는 카드)는 도구 결과를 표(DataFrame)로 바꾸는데,
 * 결과가 길면 "도구 결과가 길어 표로 만들 수 없습니다"로 실패한다(12/11 실측: 14건 5,340자·10,946바이트 통과, 15건 5,801자·11,873바이트 실패).
 * 그래서 MCP 도구 응답(check_expenses·check_structured)은 5,300자·10,900바이트를 넘으면 요약 모양으로 돌려준다.
 *  - 짧은 결과는 그대로(글자까지 같음). 판정·지문·판정별 금액·먼저 할 일은 줄이지 않는다.
 *  - 불인정·확인 필요 건은 한두 줄로 줄이고, 인정 가능 건은 번호만 묶는다. 그래도 길면 일부 건은 번호만 알린다.
 * 순수 함수다(같은 결과면 같은 글).
 */
import type { CheckResult, Finding, RowResult, Verdict } from "./types.ts";

export const FIT_MAX_CHARS = 5300;
export const FIT_MAX_BYTES = 10900;

const enc = new TextEncoder();
export const fits = (s: string) => s.length <= FIT_MAX_CHARS && enc.encode(s).length <= FIT_MAX_BYTES;
const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
const short = (s: string, n: number) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const firstSentence = (s: string, n: number) => short(s.split(/(?<=[.다요])\s/)[0] ?? s, n);
const SEV: Record<Verdict, number> = { "불인정": 0, "확인 필요": 1, "인정 가능": 2 };

function mainFinding(rr: RowResult): Finding | undefined {
	return [...rr.findings].sort((a, b) => SEV[a.verdict] - SEV[b.verdict]).find((f) => f.verdict === rr.verdict);
}

function rowHead(rr: RowResult): string {
	const x = rr.row;
	return `**${x.no}) ${rr.verdict}** | ${x.date ?? "날짜 없음"} ${short(x.item || "(적요 없음)", 24)} ${x.amount !== undefined ? won(x.amount) : "금액 없음"}`;
}
const rowFull = (rr: RowResult): string[] => {
	const f = mainFinding(rr);
	return f ? [rowHead(rr), `- [${f.verdict}] ${f.article}: ${firstSentence(f.reason, 90)}${f.todo ? ` 할 일: ${short(f.todo, 50)}` : ""}`] : [rowHead(rr)];
};
const rowOne = (rr: RowResult): string[] => {
	const f = mainFinding(rr);
	return [`${rowHead(rr)}${f ? ` — ${f.article}` : ""}`];
};
const nums = (ns: number[]) => `${ns.join(", ")}번`;

export function fitDisplay(r: CheckResult, display: string = r.display): string {
	if (fits(display)) return display;
	const lines = display.split("\n");
	const iRows = lines.indexOf("**건별 결과**");
	if (r.kind !== "result" || iRows < 0 || !r.rows.length) return hardTrim(display);
	const iNotes = lines.indexOf("**참고**");
	const head = lines.slice(0, iRows);
	// 건별 결과와 '참고' 사이에서 줄이면 안 되는 블록(질문·읽기 어려운 줄·근거 구절 경고)만 남긴다(증빙 체크리스트는 뺀다)
	const mid = iNotes > iRows ? lines.slice(iRows + 1, iNotes) : [];
	const keepBlocks: string[] = [];
	for (let i = 0; i < mid.length; i++) {
		if (/^\*\*(질문에 대한 1차 답|질문이 있는 줄|지출로 읽기 어려운 줄)\*\*/.test(mid[i]) || /^- AI가 옮긴 \d+줄은/.test(mid[i])) {
			const blk: string[] = [mid[i]];
			while (i + 1 < mid.length && mid[i + 1].trim() !== "" ) blk.push(mid[++i]);
			// 1차 답 블록은 빈 줄로 질문 사이가 나뉘므로 다음 '**질문 N' 블록까지 이어 붙인다
			while (/^\*\*질문에 대한 1차 답\*\*/.test(blk[0]) && i + 1 < mid.length && (mid[i + 1].trim() === "" || /^\*\*질문 \d+\./.test(mid[i + 1]) || /^[-\s]/.test(mid[i + 1]))) { blk.push(mid[++i]); if (blk.length > 24) break; }
			keepBlocks.push(short(blk.join("\n"), 700).replace(/…$/, "…"));
		}
	}
	const notes = iNotes >= 0 ? lines.slice(iNotes + 1).filter((l) => l.startsWith("- ")).slice(0, 4).map((l) => short(l, 170)) : [];
	const footer = [...lines].reverse().find((l) => l.startsWith("규칙판:")) ?? "";
	const risky = r.rows.filter((x) => x.verdict !== "인정 가능").sort((a, b) => SEV[a.verdict] - SEV[b.verdict] || (b.row.amount ?? 0) - (a.row.amount ?? 0) || a.row.no - b.row.no);
	const ok = r.rows.filter((x) => x.verdict === "인정 가능").map((x) => x.row.no).sort((a, b) => a - b);

	const build = (render: (rr: RowResult) => string[], showN: number): string => {
		const shown = risky.slice(0, showN), hidden = risky.slice(showN);
		const body = ["**건별 결과(길어서 요약했습니다)**", "", ...shown.flatMap((rr) => [...render(rr), ""])];
		if (ok.length) body.push(`**인정 가능 ${ok.length}건**: ${nums(ok)} — 점검한 규칙에 걸리지 않았습니다(정산 통과를 보장하지는 않습니다).`, "");
		if (hidden.length) body.push(`**줄여서 번호만 알리는 건 ${hidden.length}건**: ${hidden.map((x) => `${x.row.no}번 ${x.verdict}`).join(", ")}. 자세한 판정은 입력을 20건 안쪽으로 나눠 보내면 건마다 나옵니다.`, "");
		return [...head, ...body, ...keepBlocks.flatMap((b) => [b, ""]), ...(notes.length ? ["**참고**", ...notes, ""] : []), footer].join("\n");
	};
	for (const render of [rowFull, rowOne]) {
		for (let n = risky.length; n >= 0; n = n > 12 ? n - 4 : n - 1) {
			const s = build(render, n);
			if (fits(s)) return s;
			if (n === 0) break;
		}
	}
	return hardTrim(build(rowOne, 0));
}

/** 마지막 수단: 맨 끝 규칙판·지문 줄은 살리고 중간을 자른다 */
function hardTrim(s: string): string {
	if (fits(s)) return s;
	const lines = s.split("\n");
	const footer = [...lines].reverse().find((l) => l.startsWith("규칙판:")) ?? "";
	let body = lines.filter((l) => l !== footer).join("\n");
	while (body.length > 0 && !fits(body + "\n…(길어서 줄였습니다)\n" + footer)) body = body.slice(0, Math.floor(body.length * 0.9));
	return `${body}\n…(길어서 줄였습니다)\n${footer}`;
}
