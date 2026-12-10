// 번들한 규정이 아직 최신인지 국가법령정보센터(law.go.kr) 연혁 목록과 견준다.
// 판정 엔진과 무관하다: checkExpenses의 결과·지문은 이 파일에 의존하지 않는다.
import articlesJson from "../data/rnd/articles.json" with { type: "json" };
import lawJson from "../data/rnd/law-articles.json" with { type: "json" };

export type Status = "최신" | "새 개정 있음" | "시행 예정 개정 있음" | "확인 실패";
export interface Version { number: string; effective: string; promulgated?: string; kind?: string }
export interface UpdateItem { name: string; bundled: string; latest: string; status: Status; note: string }
export interface UpdateReport { checkedAt: string; items: UpdateItem[]; text: string }

const HOST = "https://www.law.go.kr/LSW/";
const TIMEOUT_MS = 5000;
const CACHE_SECONDS = 12 * 3600;
const UA = "rnd-clawback-check/updates (read-only revision check)";

interface Source { name: string; url: string; init?: RequestInit; bundled: Version[] }

const iso = (y: string, m: string, d: string) => `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;

// 번들 값은 데이터 파일에서 읽는다(여기에 따로 적지 않는다).
function gosiVersion(): Version {
	const a = articlesJson as { notice: string; effective: string; version: string };
	const num = a.notice.match(/제\d+-\d+호/)?.[0] ?? a.notice;
	const prom = a.version.match(/(\d{4})\. (\d{1,2})\. (\d{1,2})\.,/);
	return { number: num, effective: a.effective, promulgated: prom ? iso(prom[1], prom[2], prom[3]) : undefined, kind: a.notice.replace(/\s*제.*$/, "") };
}
function lawVersions(key: "혁신법" | "혁신법 시행령"): Version[] {
	const l = (lawJson as unknown as Record<string, { current: Version; next?: Version }>)[key];
	return [l.current, ...(l.next ? [l.next] : [])].map((v) => ({ number: v.number, effective: v.effective }));
}

export function sources(): Source[] {
	return [
		{ name: "고시 제2026-38호 연구개발비 사용 기준", url: `${HOST}admRulHstListR.do`, init: { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "admRulSeq=2100000278740" }, bundled: [gosiVersion()] },
		{ name: "국가연구개발혁신법", url: `${HOST}lsHstListR.do?lsiSeq=290757&efYd=20261002&lsId=013774&chrClsCd=010202`, bundled: lawVersions("혁신법") },
		{ name: "국가연구개발혁신법 시행령", url: `${HOST}lsHstListR.do?lsiSeq=288335&efYd=20260911&lsId=013933&chrClsCd=010202`, bundled: lawVersions("혁신법 시행령") },
	];
}

// 연혁 HTML → 판 목록. 한 줄 모양: "[시행 2026. 5. 6.] [과학기술정보통신부고시 제2026-38호, 2026. 5. 6., 일부개정]" · "[시행2027. 3. 16.] [법률 제21913호 2026. 9. 15., 일부개정]"
export function parseHistory(html: string): Version[] {
	const text = html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
	const out: Version[] = [];
	const re = /\[시행\s*(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.\]\s*\[([^\]]*)\]/g;
	for (let m; (m = re.exec(text)); ) {
		const inner = m[4];
		const num = inner.match(/^(.*?)\s*(제[\d-]+호)/);
		if (!num) continue;
		const prom = inner.slice(num[0].length).match(/(\d{4})\. (\d{1,2})\. (\d{1,2})\./);
		const v: Version = { number: num[1] ? `${num[1].trim()} ${num[2]}` : num[2], effective: iso(m[1], m[2], m[3]), promulgated: prom ? iso(prom[1], prom[2], prom[3]) : undefined };
		if (!out.some((o) => o.number === v.number && o.effective === v.effective)) out.push(v); // 영문 연혁 중복 제거
	}
	return out;
}

const bareNo = (n: string) => n.match(/제[\d-]+호/)?.[0] ?? n;
const same = (a: Version, b: Version) => bareNo(a.number) === bareNo(b.number) && a.effective === b.effective;
const fmt = (v: Version) => `${v.number} · 시행 ${v.effective}${v.promulgated ? ` · 발령 ${v.promulgated}` : ""}`;

export function compare(name: string, bundled: Version[], history: Version[], today: string): UpdateItem {
	const b = bundled.map(fmt).join(" → ");
	if (!history.length) return { name, bundled: b, latest: "-", status: "확인 실패", note: "연혁 목록을 읽지 못했습니다." };
	const latest = history.reduce((a, c) => (c.effective > a.effective ? c : a));
	const base = bundled.filter((v) => v.effective <= today).reduce((a, c) => (c.effective > a.effective ? c : a), bundled[0]); // 번들 현행
	const fresh = history.filter((h) => h.effective >= base.effective && !bundled.some((v) => same(v, h)));
	const l = fmt(latest);
	if (!fresh.length) return { name, bundled: b, latest: l, status: "최신", note: "번들한 판이 연혁의 맨 위와 같습니다." };
	const inForce = fresh.filter((h) => h.effective <= today);
	const upcoming = fresh.filter((h) => h.effective > today);
	const list = fresh.map(fmt).join(" / ");
	if (inForce.length) return { name, bundled: b, latest: l, status: "새 개정 있음", note: `번들에 없는 시행 중 개정: ${list}. 원문을 다시 받아 반영해야 합니다.` };
	return { name, bundled: b, latest: l, status: "시행 예정 개정 있음", note: `번들에 없는 시행 예정 개정: ${list}. 시행일 전까지는 현행 규정이 적용됩니다.` };
}

export function toText(r: { checkedAt: string; items: UpdateItem[] }): string {
	const bad = r.items.filter((i) => i.status !== "최신");
	const head = !bad.length ? "번들한 규정은 모두 최신입니다." : bad.every((i) => i.status === "확인 실패") ? "최신 여부를 확인하지 못했습니다." : "확인이 필요한 규정이 있습니다.";
	return [
		`[규정 최신 여부] ${new Date(Date.parse(r.checkedAt) + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ")}(한국 시간) 국가법령정보센터 연혁 기준 · ${head}`,
		...r.items.map((i) => `- ${i.name}: ${i.status}\n  번들: ${i.bundled}\n  최신: ${i.latest}\n  ${i.note}`),
		"(이 확인은 판정 결과와 무관하며, 법제처 연혁 목록의 번호·시행일만 견줍니다. 조문 내용은 비교하지 않습니다.)",
	].join("\n");
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export async function checkUpdates(fetchFn: FetchFn = fetch, now: Date = new Date()): Promise<UpdateReport> {
	const today = new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10); // KST
	const items = await Promise.all(
		sources().map(async (s): Promise<UpdateItem> => {
			try {
				const res = await fetchFn(s.url, { ...s.init, headers: { "user-agent": UA, ...(s.init?.headers as Record<string, string>) }, signal: AbortSignal.timeout(TIMEOUT_MS) });
				if (!res.ok) throw new Error(`HTTP ${res.status}`);
				return compare(s.name, s.bundled, parseHistory(await res.text()), today);
			} catch (e) {
				return { name: s.name, bundled: s.bundled.map(fmt).join(" → "), latest: "-", status: "확인 실패", note: `국가법령정보센터에 닿지 못했습니다(${e instanceof Error ? e.message : "오류"}).` };
			}
		}),
	);
	const checkedAt = now.toISOString();
	return { checkedAt, items, text: toText({ checkedAt, items }) };
}

// Workers Cache API로 12시간 보관. Node(빌더 MCP 컨테이너)처럼 Cache API가 없으면 메모리에 보관. 실패가 섞인 결과는 보관하지 않는다.
let memo: { at: number; report: UpdateReport } | undefined;
export async function checkUpdatesCached(fetchFn: FetchFn = fetch): Promise<UpdateReport> {
	const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
	if (!cache) {
		if (memo && Date.now() - memo.at < CACHE_SECONDS * 1000) return memo.report;
		const r = await checkUpdates(fetchFn);
		if (r.items.every((i) => i.status !== "확인 실패")) memo = { at: Date.now(), report: r };
		return r;
	}
	const key = new Request("https://cache.invalid/rnd-updates-v1");
	try {
		const hit = await cache?.match(key);
		if (hit) return (await hit.json()) as UpdateReport;
	} catch {}
	const r = await checkUpdates(fetchFn);
	if (cache && r.items.every((i) => i.status !== "확인 실패")) {
		try { await cache.put(key, new Response(JSON.stringify(r), { headers: { "content-type": "application/json", "cache-control": `max-age=${CACHE_SECONDS}` } })); } catch {}
	}
	return r;
}
