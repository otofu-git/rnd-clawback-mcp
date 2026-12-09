/**
 * 규칙 검색 v2 — 공식 해석 사례 + 고시·혁신법·시행령 조문을 한 번에 찾는다.
 * 방식(ohkb와 같은 계열): 필드 가중 BM25(제목 10·태그 5·별칭 3·본문 1) · 한글 bigram · OR 매칭 ·
 * 질의 확장(동의어 사전) · 문서별 태그·별칭 주석(search-annotations.json).
 * 순수 결정론: 시간·난수·네트워크·모델 없음. 점수가 같으면 id 순.
 * 근거와 수치: docs/rnd-iris/RETRIEVAL.md
 */
import precedentsJson from "../../data/rnd/precedents.json" with { type: "json" };
import articlesJson from "../../data/rnd/articles.json" with { type: "json" };
import lawJson from "../../data/rnd/law-articles.json" with { type: "json" };
import annotationsJson from "../../data/rnd/search-annotations.json" with { type: "json" };
import synonymsJson from "../../data/rnd/synonyms.json" with { type: "json" };
import type { Verdict } from "./types.ts";

export interface SearchParams {
	k1: number;
	/** 필드별 b (제목·태그·별칭·본문) */
	b: [number, number, number, number];
	/** 필드 가중 (제목·태그·별칭·본문) */
	w: [number, number, number, number];
	/** 문서 빈도가 이 비율을 넘는 낱말은 버린다(1 = 버리지 않음). */
	commonDf: number;
	/** 질의 확장으로 붙은 낱말의 가중(0 = 확장 끔). 조문 검색용. */
	expandW: number;
	/** 같은 값, 사례 검색용. */
	expandWRuling: number;
	/** 띄어쓰기를 가로지르는 bigram도 만든다(질의·문서 모두). */
	cross: boolean;
	/** 색인에 태그·별칭 주석을 쓴다. */
	annotations: boolean;
}

export const DEFAULT_PARAMS: SearchParams = {
	k1: 1.6,
	b: [0.3, 0.75, 0, 0.9],
	w: [3, 1, 2, 2],
	commonDf: 1,
	expandW: 0.15,
	expandWRuling: 0.1,
	cross: true,
	annotations: true,
};

export type DocKind = "ruling" | "article";
export interface SearchDoc {
	id: string;
	kind: DocKind;
	title: string;
	tags: string[];
	aliases: string[];
	content: string;
	/** 사례 전용 */
	source?: string;
	expect?: Verdict;
	article?: string;
	basis?: string;
	stale?: boolean;
	/** 조문 전용: 표시용 '고시 제25조 제4항' */
	label?: string;
	/** 조문 전용: cite_article에 그대로 넣을 수 있는 조항('제25조 제4항' · '혁신법 제32조 제1항') */
	cite?: string;
	/** 조문 전용: 조 제목 */
	artTitle?: string;
	/** 조문 전용: 결과에 보여 줄 발췌(호 단위 조각은 서문을 뺀 그 호) */
	excerpt?: string;
}

export interface RuleHit {
	id: string;
	kind: DocKind;
	score: number;
	/** 질의 낱말(가중) 중 이 문서에 걸린 비율 0~1 */
	match: number;
	doc: SearchDoc;
}

// ───────── 낱말 쪼개기 ─────────
/** 한글은 글자 2개씩(bigram), 영문은 소문자 낱말. 숫자·날짜·금액은 버린다. */
export function tokenize(s: string, cross = false): string[] {
	const out: string[] = [];
	const text = s.toLowerCase().normalize("NFC");
	if (cross) {
		// 한글 사이의 공백은 무시하고 이어 붙여 bigram을 만든다('연구 수당' ≈ '연구수당').
		for (const run of text.match(/[가-힣](?:[가-힣\s]*[가-힣])?|[a-z]{2,}/g) ?? []) {
			if (/^[a-z]/.test(run)) { out.push(run); continue; }
			const r = run.replace(/\s+/g, "");
			for (let i = 0; i + 1 < r.length; i++) out.push(r.slice(i, i + 2));
		}
		return out;
	}
	for (const run of text.match(/[가-힣]+|[a-z]{2,}/g) ?? []) {
		if (/^[a-z]/.test(run)) { out.push(run); continue; }
		if (run.length === 1) continue;
		for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
	}
	return out;
}

/** '제25조 제4항' 같은 조항 표기에서 조문 열쇠 낱말을 만든다: 조25, 조25항4. 문서 태그와 질의에 같이 쓴다. */
export function refTokens(s: string): string[] {
	const out: string[] = [];
	for (const m of s.matchAll(/제?\s*(\d+)\s*조(?:\s*의\s*(\d+))?(?:\s*제?\s*(\d+)\s*항)?/g)) {
		const jo = `${m[1]}${m[2] ? `_${m[2]}` : ""}`;
		out.push(`#조${jo}`);
		if (m[3]) out.push(`#조${jo}항${m[3]}`);
	}
	return out;
}

// ───────── 말뭉치 ─────────
interface Ann { tags?: string[]; aliases?: string[] }
interface Syn { from: string[]; add: string[]; note?: string }
const ANN = (annotationsJson as { docs: Record<string, Ann> }).docs;
const SYN = (synonymsJson as { groups: Syn[] }).groups;

interface ArticleData { title: string; text: string; paragraphs: Record<string, string> }
interface LawVersion { title: string; articles: Record<string, ArticleData> }
const GOSI = articlesJson as { notice: string; articles: Record<string, ArticleData> };
const LAWS = lawJson as unknown as Record<"혁신법" | "혁신법 시행령", { current: LawVersion }>;

const num = (s: string) => Number(s.replace(/\D/g, "")) * 1;
const artKeyOrder = (k: string) => { const m = /제(\d+)조(?:의(\d+))?/.exec(k); return m ? Number(m[1]) * 100 + Number(m[2] ?? 0) : 0; };
void num;

const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
const stripMark = (s: string) => s.replace(new RegExp(`^[${CIRCLED}]\\s*`), "");

/** 조문 하나를 항 단위(없으면 호 단위로 긴 것만) 문서로 쪼갠다. */
function articleDocs(prefix: string, lawName: string, key: string, a: ArticleData, out: SearchDoc[]): void {
	const base = `${prefix} ${key}`;
	const paras = Object.entries(a.paragraphs);
	const title = `${lawName ? `${lawName} ` : ""}${a.title}`;
	const lawPre = prefix === "고시" ? "" : `${prefix} `;
	const mk = (suffix: string, label: string, body: string, extraTag: string[], cite: string, excerpt?: string) => {
		out.push({ id: `${base}${suffix}`, kind: "article", title, tags: [label, `${prefix} ${label}`, ...extraTag], aliases: [], content: body, label: `${prefix} ${label}`, cite: `${lawPre}${cite}`, artTitle: a.title, excerpt: excerpt ?? body });
	};
	if (paras.length) {
		for (const [n, body] of paras.sort((x, y) => Number(x[0]) - Number(y[0]))) mk(` 제${n}항`, `${key} 제${n}항`, stripMark(body), [`${key}`], `${key} 제${n}항`);
		return;
	}
	const text = a.text ?? "";
	const lines = text.split("\n");
	const items: { n: string; body: string }[] = [];
	let intro = "";
	for (const ln of lines) {
		const m = /^(\d+(?:의\d+)?)\.\s*(.*)$/.exec(ln);
		if (m) items.push({ n: m[1], body: ln });
		else if (items.length) items[items.length - 1].body += `\n${ln}`;
		else intro += `${ln}\n`;
	}
	if (text.length > 500 && items.length >= 3) {
		for (const it of items) mk(` 제${it.n}호`, `${key} 제${it.n}호`, `${intro.trim()}\n${it.body}`.trim(), [key], key, it.body);
		return;
	}
	mk("", key, text, [], key);
}

function buildCorpus(): SearchDoc[] {
	const docs: SearchDoc[] = [];
	for (const p of precedentsJson as unknown as { id: string; source: string; expect: Verdict; article: string; basis: string; text: string; stale: boolean }[]) {
		const q = /'(.+)'/.exec(p.source);
		const title = q ? q[1] : p.basis.split(/[.。]/)[0].slice(0, 60);
		docs.push({ id: p.id, kind: "ruling", title, tags: p.article ? [p.article] : [], aliases: [], content: `${p.basis}\n${p.text}`, source: p.source, expect: p.expect, article: p.article, basis: p.basis, stale: p.stale });
	}
	for (const key of Object.keys(GOSI.articles).sort((a, b) => artKeyOrder(a) - artKeyOrder(b))) articleDocs("고시", "", key, GOSI.articles[key], docs);
	for (const law of ["혁신법", "혁신법 시행령"] as const) {
		const arts = LAWS[law].current.articles;
		for (const key of Object.keys(arts).sort((a, b) => artKeyOrder(a) - artKeyOrder(b))) articleDocs(law === "혁신법" ? "혁신법" : "시행령", "", key, arts[key], docs);
	}
	// 같은 IRIS 답변에서 나온 사례가 id를 같이 쓰는 경우가 있다 → 두 번째부터 '~2'를 붙여 유일하게 만든다.
	const seen = new Map<string, number>();
	for (const d of docs) {
		const n = (seen.get(d.id) ?? 0) + 1;
		seen.set(d.id, n);
		if (n > 1) d.id = `${d.id}~${n}`;
	}
	docs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return docs;
}

let corpusCache: SearchDoc[] | undefined;
export function corpus(): SearchDoc[] { return (corpusCache ??= buildCorpus()); }

/** 오프라인 주석 생성이 쓴다: 문서 원문 기준으로 동의어 별칭을 만든다. */
export function synonymGroups(): Syn[] { return SYN; }

// ───────── 색인 ─────────
interface Posting { d: number; f: [number, number, number, number] }
interface Index {
	docs: SearchDoc[];
	kinds: Map<DocKind, number[]>;
	post: Map<string, Posting[]>;
	len: [number, number, number, number][];
	avg: Record<DocKind, [number, number, number, number]>;
	n: Record<DocKind, number>;
	df: Record<DocKind, Map<string, number>>;
	/** 유효 문서에서 조항 번호 → 문서 */
}
const cache = new Map<string, Index>();

function fieldsOf(d: SearchDoc, ann: boolean): [string[], string[], string[], string[]] {
	const a = ann ? ANN[d.id] : undefined;
	const tags = [...d.tags, ...(a?.tags ?? [])];
	return [[d.title], tags, [...d.aliases, ...(a?.aliases ?? [])], [d.content]];
}

function index(p: SearchParams): Index {
	const key = `${p.cross}|${p.annotations}`;
	const hit = cache.get(key);
	if (hit) return hit;
	const docs = corpus();
	const post = new Map<string, Posting[]>();
	const len: Index["len"] = [];
	const sum: Record<DocKind, number[]> = { ruling: [0, 0, 0, 0], article: [0, 0, 0, 0] };
	const n: Record<DocKind, number> = { ruling: 0, article: 0 };
	const df: Record<DocKind, Map<string, number>> = { ruling: new Map(), article: new Map() };
	const kinds = new Map<DocKind, number[]>([["ruling", []], ["article", []]]);
	docs.forEach((d, i) => {
		const fl = fieldsOf(d, p.annotations);
		const per = new Map<string, [number, number, number, number]>();
		const l: [number, number, number, number] = [0, 0, 0, 0];
		fl.forEach((parts, f) => {
			for (const part of parts) {
				const toks = f === 1 ? [...tokenize(part, p.cross), ...refTokens(part)] : tokenize(part, p.cross);
				for (const t of toks) {
					let v = per.get(t);
					if (!v) per.set(t, (v = [0, 0, 0, 0]));
					v[f]++; l[f]++;
				}
			}
		});
		len.push(l);
		kinds.get(d.kind)!.push(i);
		n[d.kind]++;
		for (let f = 0; f < 4; f++) sum[d.kind][f] += l[f];
		for (const [t, f] of per) {
			let arr = post.get(t);
			if (!arr) post.set(t, (arr = []));
			arr.push({ d: i, f });
			df[d.kind].set(t, (df[d.kind].get(t) ?? 0) + 1);
		}
	});
	const avg = {} as Index["avg"];
	for (const k of ["ruling", "article"] as DocKind[]) avg[k] = sum[k].map((s) => s / (n[k] || 1)) as [number, number, number, number];
	const ix = { docs, kinds, post, len, avg, n, df };
	cache.set(key, ix);
	return ix;
}

// ───────── 질의 ─────────
const norm = (s: string) => s.toLowerCase().normalize("NFC").replace(/\s+/g, "");

/** 질의에 걸린 동의어 묶음의 add 낱말을 모은다. */
export function expandQuery(query: string): string[] {
	const q = norm(query);
	const out: string[] = [];
	for (const g of SYN) if (g.from.some((f) => q.includes(norm(f)))) for (const a of g.add) if (!out.includes(a)) out.push(a);
	return out;
}

function queryTokens(query: string, p: SearchParams, kind: DocKind): Map<string, number> {
	const m = new Map<string, number>();
	for (const t of [...tokenize(query, p.cross), ...refTokens(query)]) m.set(t, 1);
	const ew = kind === "ruling" ? p.expandWRuling : p.expandW;
	if (ew > 0) for (const a of expandQuery(query)) for (const t of tokenize(a, p.cross)) if (!m.has(t)) m.set(t, ew);
	return m;
}

export interface SearchOpts { params?: Partial<SearchParams>; exclude?: (id: string) => boolean }

/** 한 종류(사례 또는 조문) 안에서 점수 순으로 k개. 점수는 필드 가중 BM25 합(순서용), match는 0~1 일치율. */
export function search(query: string, kind: DocKind, k: number, opts: SearchOpts = {}): RuleHit[] {
	const p: SearchParams = { ...DEFAULT_PARAMS, ...opts.params };
	const ix = index(p);
	const qt = queryTokens(query ?? "", p, kind);
	const N = ix.n[kind];
	const scores = new Map<number, number>();
	const matched = new Map<number, number>();
	let totalW = 0;
	for (const [t, qw] of qt) {
		const dfc = ix.df[kind].get(t) ?? 0;
		if (!dfc || dfc / N > p.commonDf) continue;
		const idf = Math.log(1 + (N - dfc + 0.5) / (dfc + 0.5));
		totalW += qw * idf;
		for (const po of ix.post.get(t) ?? []) {
			const d = ix.docs[po.d];
			if (d.kind !== kind) continue;
			let s = 0;
			for (let f = 0; f < 4; f++) {
				const tf = po.f[f];
				if (!tf) continue;
				const L = ix.len[po.d][f] / (ix.avg[kind][f] || 1);
				s += p.w[f] * (tf * (p.k1 + 1)) / (tf + p.k1 * (1 - p.b[f] + p.b[f] * L));
			}
			scores.set(po.d, (scores.get(po.d) ?? 0) + qw * idf * s);
			matched.set(po.d, (matched.get(po.d) ?? 0) + qw * idf);
		}
	}
	const out: RuleHit[] = [];
	for (const [i, s] of scores) {
		const d = ix.docs[i];
		if (opts.exclude?.(d.id)) continue;
		out.push({ id: d.id, kind, score: s, match: totalW ? Math.min(1, (matched.get(i) ?? 0) / totalW) : 0, doc: d });
	}
	out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return out.slice(0, Math.max(0, k));
}

export interface RulesResult { rulings: RuleHit[]; articles: RuleHit[] }
/** 비슷한 공식 해석(k건)과 관련 조문(ka건)을 함께 돌려준다. */
export function searchRules(query: string, k = 3, ka = 3, opts: SearchOpts = {}): RulesResult {
	return { rulings: search(query, "ruling", k, opts), articles: search(query, "article", ka, opts) };
}

const oneLine = (s: string, n: number) => {
	const t = s.replace(/\s+/g, " ").trim();
	return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
/** 이 일치율보다 낮은 결과는 보여 주지 않는다(질의 낱말이 거의 안 걸린 것). */
export const SHOW_MIN_MATCH = 0.15;

/** MCP 도구가 돌려주는 글. 해석 k건 + 조문 ka건. */
/** IRIS 목록의 날짜는 질의 등록일이다(답변일은 공개되지 않음). */
const irisLabel = (src: string) => src.replace(/^IRIS (\d{4}-\d{2}-\d{2}) /, "IRIS 조문해석 공식 답변(질의 $1) ");

export function formatRules(head: string, query: string, r: RulesResult): string {
	const rs = r.rulings.filter((h) => h.match >= SHOW_MIN_MATCH);
	const as = r.articles.filter((h) => h.match >= SHOW_MIN_MATCH);
	if (!rs.length && !as.length) return "찾지 못했습니다. 다른 낱말로 다시 찾아 보세요(쓰는 말 대신 '식대·회의비·학생인건비·소프트웨어 활용비'처럼 고시에 나오는 용어, 또는 상황을 한 문장으로).";
	const lines = [`[${head}] 검색: ${oneLine(query, 60)}`];
	if (rs.length) {
		lines.push("", `■ 비슷한 공식 해석 ${rs.length}건 (일치율 순, 사안이 같다는 뜻은 아닙니다)`);
		rs.forEach((h, i) => {
			const d = h.doc;
			lines.push(`${i + 1}) ${irisLabel(d.source ?? "")} · 결론: ${d.expect}${d.article ? ` · 근거 ${d.article}` : ""} · 일치율 ${round2(h.match)}${d.stale ? " · 답변 당시 규정(현행과 다를 수 있음)" : ""}`, `   ${d.basis}`);
		});
	}
	if (as.length) {
		lines.push("", `■ 관련 조문 ${as.length}건 (원문은 cite_article로)`);
		as.forEach((h, i) => {
			const d = h.doc;
			lines.push(`${i + 1}) ${d.label}(${d.artTitle}) · 일치율 ${round2(h.match)} · cite_article ref: ${d.cite}`, `   ${oneLine(d.excerpt ?? d.content, 90)}`);
		});
	}
	return lines.join("\n");
}

export function round2(x: number): string { return x.toFixed(2); }
