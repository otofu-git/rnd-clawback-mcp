/**
 * 비슷한 공식 해석 찾기 — 순수 결정론 검색(BM25).
 * 시간·난수·네트워크·모델 없음. 같은 글이면 같은 결과(점수 같으면 id 순).
 * 색인 = data/rnd/precedents.json(scripts/rnd-precedents.ts가 사례에서 만든다).
 */
import data from "../../data/rnd/precedents.json" with { type: "json" };
import type { Verdict } from "./types.ts";

interface Precedent { id: string; source: string; date: string; expect: Verdict; article: string; basis: string; text: string; stale: boolean }
export interface Ruling { id: string; source: string; date: string; expect: Verdict; article: string; basis: string; score: number }
export interface FindOpts { exclude?: (id: string) => boolean }

const K1 = 1.2;
const B = 0.75;
/** 문서 빈도가 이 비율을 넘는 낱말은 버린다(식대·지급 같은 흔한 말). */
const COMMON_DF = 0.2;

/** 한글 연속 구간은 글자 2개씩(bigram), 영문은 소문자 낱말. 숫자·날짜·금액은 버린다. */
export function tokenize(s: string): string[] {
	const out: string[] = [];
	for (const run of s.toLowerCase().match(/[가-힣]+|[a-z]{2,}/g) ?? []) {
		if (/^[a-z]/.test(run)) { out.push(run); continue; }
		if (run.length === 1) continue;
		for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
	}
	return out;
}

interface Index { docs: Precedent[]; tf: Map<string, number>[]; len: number[]; avg: number; idf: Map<string, number> }
let cached: Index | undefined;
function index(): Index {
	if (cached) return cached;
	const docs = (data as Precedent[]).slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	const tf = docs.map((d) => {
		const m = new Map<string, number>();
		for (const t of tokenize(`${d.basis}\n${d.text}`)) m.set(t, (m.get(t) ?? 0) + 1);
		return m;
	});
	const df = new Map<string, number>();
	for (const m of tf) for (const t of m.keys()) df.set(t, (df.get(t) ?? 0) + 1);
	const n = docs.length;
	const idf = new Map<string, number>();
	for (const [t, f] of df) if (f / n <= COMMON_DF) idf.set(t, Math.log(1 + (n - f + 0.5) / (f + 0.5)));
	const len = tf.map((m) => { let s = 0; for (const [t, c] of m) if (idf.has(t)) s += c; return s; });
	cached = { docs, tf, len, avg: len.reduce((a, b) => a + b, 0) / (n || 1), idf };
	return cached;
}

/** 점수 = BM25 / (질의 낱말이 문서마다 최대로 얻을 수 있는 값). 0~1. */
export function findRulings(query: string, k = 3, opts?: FindOpts): Ruling[] {
	const ix = index();
	const q = [...new Set(tokenize(query ?? ""))].filter((t) => ix.idf.has(t));
	if (!q.length) return [];
	let ub = 0;
	for (const t of q) ub += ix.idf.get(t)! * (K1 + 1);
	const scored: Ruling[] = [];
	ix.docs.forEach((d, i) => {
		if (opts?.exclude?.(d.id)) return;
		let s = 0;
		for (const t of q) {
			const f = ix.tf[i].get(t);
			if (!f) continue;
			s += ix.idf.get(t)! * (f * (K1 + 1)) / (f + K1 * (1 - B + B * ix.len[i] / ix.avg));
		}
		if (s > 0) scored.push({ id: d.id, source: d.source, date: d.date, expect: d.expect, article: d.article, basis: d.basis, score: Math.round((s / ub) * 1e6) / 1e6 });
	});
	scored.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	return scored.slice(0, Math.max(0, k));
}

export function isStale(id: string): boolean {
	return (data as Precedent[]).find((d) => d.id === id)?.stale ?? false;
}

export function oneLine(s: string, n = 80): string {
	const t = s.replace(/\s+/g, " ").trim();
	return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}
