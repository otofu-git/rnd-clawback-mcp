/**
 * 빌더 플랫폼 안에서 띄우는 서버(「MCP Server 배포」 · Git 소스 빌드).
 * 12/9 릴리즈 검수: "플랫폼 밖 서버로 사용자 입력을 보내면 승인하지 않는다" → 같은 엔진을 플랫폼 안 컨테이너로 옮긴다.
 * Cloudflare Worker(src/index.ts)와 같은 엔진(src/rnd/)·같은 MCP 도구(src/mcp.ts)를 쓴다. 웹 화면(UI)은 넣지 않는다.
 *
 * 경로: POST /mcp (Streamable HTTP, JSON 응답) · POST /api/check.json {text} · POST /api/check {text} · GET /api/cite?ref= · GET /health
 * 포트: 8000(플랫폼 기본, 8080은 못 씀). 입력은 저장하지 않는다.
 */
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./mcp.ts";
import { AGENT_NAME, checkExpenses, citeArticle, RULESET } from "./rnd/index.ts";

const mcp = createMcpHandler(createServer, { legacy: "stateless", responseMode: "json" });

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });
const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

export async function handle(request: Request): Promise<Response> {
	const url = new URL(request.url);
	if (url.pathname === "/mcp" || url.pathname === "/mcp/") return mcp.fetch(request);
	// 빌더 'API 요청' 카드용(모델 없는 점검 결과): POST {text} → 결과 글을 JSON 문자열 하나로
	if (url.pathname === "/api/check.json" && request.method === "POST") {
		const body = (await request.json().catch(() => ({}))) as { text?: unknown; data?: unknown };
		const t = typeof body.text === "string" ? body.text : typeof body.data === "string" ? body.data : "";
		return json((await checkExpenses(t)).display);
	}
	if (url.pathname === "/api/check" && request.method === "POST") {
		const body = (await request.json().catch(() => ({}))) as { text?: unknown };
		if (typeof body.text !== "string") return json({ error: "text(문자열)가 필요합니다" }, 400);
		const r = await checkExpenses(body.text);
		return json({ kind: r.kind, display: r.display, fingerprint: r.fingerprint, counts: r.counts, disallowedAmount: r.disallowedAmount });
	}
	if (url.pathname === "/api/cite") return text(citeArticle(url.searchParams.get("ref") ?? ""));
	if (url.pathname === "/" || url.pathname === "/health") return json({ name: SERVER_NAME, title: AGENT_NAME, version: SERVER_VERSION, ruleset: RULESET, mcp: "/mcp" });
	return text("not found", 404);
}

async function toRequest(req: IncomingMessage): Promise<Request> {
	const chunks: Buffer[] = [];
	for await (const c of req) chunks.push(c as Buffer);
	const headers = new Headers();
	for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
	const method = req.method ?? "GET";
	return new Request(`http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`, { method, headers, body: method === "GET" || method === "HEAD" ? undefined : Buffer.concat(chunks) });
}

async function send(res: ServerResponse, r: Response): Promise<void> {
	res.statusCode = r.status;
	r.headers.forEach((v, k) => res.setHeader(k, v));
	if (!r.body) { res.end(); return; }
	const reader = r.body.getReader();
	for (;;) {
		const { value, done } = await reader.read();
		if (done) break;
		res.write(value);
	}
	res.end();
}

if (import.meta.main) {
	const port = Number(process.env.PORT ?? process.env.LISTEN_PORT ?? 8000);
	createHttpServer(async (req, res) => {
		try { await send(res, await handle(await toRequest(req))); }
		catch (e) { console.error(e); if (!res.headersSent) { res.statusCode = 500; res.end("error"); } }
	}).listen(port, "0.0.0.0", () => console.log(`${SERVER_NAME} ${SERVER_VERSION} listening on :${port} (${RULESET})`));
}
