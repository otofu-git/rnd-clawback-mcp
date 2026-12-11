/**
 * 판정 규칙 — 「국가연구개발사업 연구개발비 사용 기준」(과기정통부 고시 제2026-38호, 2026-05-06 시행).
 * 규칙마다 근거 조항을 단다. 판정은 세 가지: 불인정 · 확인 필요 · 인정 가능.
 * 이 파일은 순수 함수다(시간·난수·네트워크·모델 없음). 같은 입력이면 같은 결과.
 */
import type { Finding, Project, Row, RowResult, StudentLevel, Verdict } from "./types.ts";
import { parseAmount } from "./parse.ts";

export const INNOVATION_EFFECTIVE = "2026-06-11"; // 부칙 제1조: 제5조·제10조의2·제25조의2는 2026-06-11 시행
const RANK: Record<Verdict, number> = { "불인정": 2, "확인 필요": 1, "인정 가능": 0 };
const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;

/** 날짜에서 n개월을 뺀다. 같은 날이 없으면 그달 말일. */
export function minusMonths(date: string, n: number): string {
	const [y, m, d] = date.split("-").map(Number);
	let mm = m - n, yy = y;
	while (mm < 1) { mm += 12; yy -= 1; }
	const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
	return `${yy}-${String(mm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

const DAY = ["일", "월", "화", "수", "목", "금", "토"];
/** 날짜가 정해진 양력 공휴일(「관공서의 공휴일에 관한 규정」). 설·추석·부처님오신날·대체공휴일은 해마다 달라 넣지 않는다. */
const FIXED_HOLIDAYS = new Set(["01-01", "03-01", "05-05", "06-06", "08-15", "10-03", "10-09", "12-25"]);
export const dayName = (w: number) => DAY[w];

type Rule = (r: Row, p: Project) => Finding | Finding[] | undefined;

// ── 인건비·학생인건비·연구수당 ──
const STUDENT_BASE_SINCE = "2025-02-13"; // 이 금액(130만·220만·300만 원)을 IRIS 답변이 안내한 날. 그 전 지출은 금액 판정을 하지 않는다.
const LABOR = new Set(["인건비", "학생인건비", "연구수당"]);
const isLabor = (r: Row) => !!r.group && LABOR.has(r.group);
/** 제40조 제4항: 학위과정별 학생인건비 계상기준의 최저 금액(월) */
export const STUDENT_BASE: Record<Exclude<StudentLevel, "통합">, number> = { 학사: 1_300_000, 석사: 2_200_000, 박사: 3_000_000 };
const monthOf = (r: Row) => r.payMonth ?? r.date?.slice(0, 7);

/** 교원·공무원 인건비 현금 계상 금지 조항(기관 유형별) */
function cashArticle(p: Project, item: 1 | 2 | 3): string {
	const tail = `제4항 제${item}호`;
	if (p.orgType === "대학") return `제48조 ${tail}`;
	if (p.orgType === "정부출연") return `제39조 ${tail}`;
	if (p.orgType === "기타비영리") return `제57조(제39조·제48조 ${tail} 준용)`;
	return `제39조·제48조 ${tail}`;
}

/** 총인건비계상률 상한 */
export function rateLimit(r: Row, p: Project): { limit: number; unit: "월" | "연평균"; article: string } | undefined {
	if (r.group === "학생인건비") return { limit: 100, unit: "월", article: p.orgType === "대학" ? "제49조(제40조 제5항 준용)" : "제40조 제5항" };
	if (r.group !== "인건비") return undefined;
	switch (p.orgType) {
		case "정부출연": return r.role === "연구근접지원인력" ? { limit: 100, unit: "연평균", article: "제39조 제5항" } : { limit: 130, unit: "연평균", article: "제39조 제5항" };
		case "대학": return { limit: 100, unit: "월", article: "제48조 제5항" };
		case "영리": return { limit: 100, unit: "월", article: "제65조 제7항" };
		case "기타비영리": return { limit: 100, unit: "월", article: "제57조 제2항(제48조 제5항 준용, 전문생산기술연구소는 제39조)" };
		default: return undefined;
	}
}

const laborRules: Rule[] = [
	// 제33조 제2항: 인건비부당회수(돌려받기·공동 관리·본인 아닌 계좌)
	(r) => isLabor(r) && r.clawback ? {
		rule: "LABOR_CLAWBACK", verdict: "불인정", article: r.group === "학생인건비" ? "제33조 제2항 제3호, 제92조" : "제33조 제2항 제3호",
		reason: "참여연구자에게 준 인건비·학생인건비를 돌려받아 관리·사용하면(공동 계좌·연구실 운영 자금·교수 계좌 등) '인건비부당회수'입니다. 연구개발비 사용용도를 위반한 행위로 보며(제33조 제4항), 환수와 제재처분 대상입니다.",
		todo: "학생인건비는 학생연구자 본인의 개인 계좌로 보내야 합니다(학생인건비통합관리기관은 제91조 제4·7항). 이미 돌려받은 돈이 있으면 기관 연구비 담당 부서와 바로 상의하세요.",
	} : undefined,

	// 제6조 제1호 · 제7조 제1호 · 제11조: 참여연구자에게만
	(r) => isLabor(r) && r.unregistered && r.role !== "연구근접지원인력" ? {
		rule: "LABOR_UNREGISTERED", verdict: "불인정", article: r.group === "학생인건비" ? "제7조 제1호" : r.group === "연구수당" ? "제11조" : "제6조 제1호",
		reason: r.group === "연구수당" ? "연구수당은 과제에 참여하는 연구책임자와 연구자(학생연구자 포함)에게만 줄 수 있습니다." : "인건비·학생인건비는 그 과제의 참여연구자로 참여하는 동안에만 줄 수 있습니다.",
		todo: "참여연구자로 등록된 날짜를 확인하세요. 등록 전 기간 몫이면 이 과제 연구비로 줄 수 없습니다.",
	} : undefined,

	// 과제 시작 전·종료 뒤 기간 몫(몇 월분)
	(r, p) => {
		if ((r.group !== "인건비" && r.group !== "학생인건비") || !r.payMonth) return undefined;
		if (p.startDate && r.payMonth < p.startDate.slice(0, 7)) return {
			rule: "LABOR_MONTH", verdict: "불인정", article: r.group === "학생인건비" ? "제7조 제1호" : "제6조 제1호",
			reason: `과제 시작(${p.startDate}) 전 기간(${r.payMonth}) 몫입니다. 인건비는 과제에 참여하는 동안의 몫만 줄 수 있습니다.`,
		};
		if (p.endDate && r.payMonth > p.endDate.slice(0, 7)) return {
			rule: "LABOR_MONTH", verdict: "불인정", article: "제22조 제4항, 제6조 제1호",
			reason: `과제 종료(${p.endDate}) 뒤 기간(${r.payMonth}) 몫입니다. 연구개발기간 밖의 인건비는 줄 수 없습니다.`,
		};
		return undefined;
	},

	// 제39조·제48조 제4항: 교원·공무원 인건비는 현금 계상 불가
	(r, p) => {
		if (r.group !== "인건비" || p.orgType === "영리") return undefined;
		if (r.role === "공무원") return {
			rule: "LABOR_CASH", verdict: "불인정", article: cashArticle(p, 2),
			reason: "국가·지방자치단체가 직접 설치·운영하는 연구기관 소속 공무원의 인건비는 현금으로 계상할 수 없습니다.",
		};
		if (r.role === "강사" && /직장\s*가입자/.test(r.raw)) {
			const notEmployee = /직장\s*가입자\s*(?:가\s*)?(?:는\s*)?(?:아님|아닌|아니|가\s*아)/.test(r.raw);
			return notEmployee ? {
				rule: "LABOR_CASH", verdict: "인정 가능", article: cashArticle(p, 1),
				reason: "고등교육법 제14조의2 강사 중 건강보험 직장가입자가 아닌 사람은 인건비를 현금으로 계상할 수 있습니다.",
				todo: "직장가입자가 아님을 보여 줄 자료(건강보험 자격득실확인서 등)를 남기세요.",
			} : {
				rule: "LABOR_CASH", verdict: "불인정", article: cashArticle(p, 1),
				reason: "건강보험 직장가입자인 강사(원 소속에서 급여를 받는 사람 포함)는 대학 교원으로 보아 인건비를 현금으로 계상할 수 없습니다.",
				todo: "직장가입자가 아닌 강사만 현금 계상이 됩니다. 현물 계상 가능 여부를 확인하세요.",
			};
		}
		if (r.role === "강사") return {
			rule: "LABOR_CASH", verdict: "확인 필요", article: cashArticle(p, 1),
			reason: "대학 교원의 인건비는 현금으로 계상할 수 없습니다. 다만 건강보험 직장가입자가 아닌 강사는 현금으로 계상할 수 있습니다.",
			todo: "그 강사가 건강보험 직장가입자인지 확인하세요.",
		};
		if (r.role === "교원" && /해외\s*대학|외국\s*대학/.test(r.raw)) return undefined; // 현금 계상 금지는 국내 고등교육법 교원
		if (r.role === "교원") return {
			rule: "LABOR_CASH", verdict: "불인정", article: cashArticle(p, 1),
			reason: "대학에 소속된 교원(교수)의 인건비는 현금으로 계상할 수 없습니다. 겸임·초빙교원과 건강보험 직장가입자가 아닌 강사만 예외입니다.",
			todo: "연구개발계획서에 현물로 계상돼 있는지 확인하세요. 겸임·초빙교원은 건강보험 직장가입자여도 현금 계상이 됩니다. 그렇다면 그렇게 적어 다시 넣으세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-01-31) '연구개발기관유형별 인건비 현금 계상범위 문의' · IRIS 조문해석 공식 답변(질의 2025-07-22) '비영리기관(대학) 인건비 현금계산 가능 여부 문의'",
		};
		return undefined;
	},

	// 제65조 제4항 · 제6조 제2호: 영리기관 인건비
	(r, p) => {
		if (r.group !== "인건비" || p.orgType !== "영리") return undefined;
		if (r.role === "연구근접지원인력" && !/능률\s*성과급/.test(r.raw)) return {
			rule: "LABOR_SUPPORT", verdict: "불인정", article: "제6조 제2호",
			reason: "연구근접지원인력의 인건비는 비영리기관만 계상할 수 있습니다.",
		};
		const spec = /전문\s*연구\s*사업자/.test(r.raw);
		const specExpired = spec && /만료/.test(r.raw);
		const specOutside = spec && /협약\s*밖|다른\s*(?:전문\s*연구\s*사업자\s*)?(?:중소\s*)?(?:기업|회사)[^,]{0,20}(?:기존\s*)?근로자/.test(r.raw);
		if (specOutside) return {
			rule: "LABOR_PROFIT_CASH", verdict: "불인정", article: "제65조 제4항 제2호",
			reason: "전문연구사업자 예외는 그 기관에 소속되어 '해당 과제'에 참여하는 참여연구자에게만 적용됩니다. 협약 밖 다른 회사의 근로자에게는 이 예외로 현금 인건비를 줄 수 없습니다.",
			todo: "그 사람을 참여연구자로 협약에 올렸는지, 다른 호(신규 채용·중앙행정기관 인정)에 해당하는지 확인하세요.",
		};
		if (specExpired && /(?:다른|그\s*밖)[^,]{0,25}(?:사유|경우)\s*(?:는\s*)?(?:이\s*)?없|해당\s*(?:사항\s*)?없/.test(r.raw)) return {
			rule: "LABOR_PROFIT_CASH", verdict: "불인정", article: "제65조 제4항 제2호",
			reason: "전문연구사업자 신고 유효기간이 끝난 뒤 기간은 제2호로 현금 인건비를 줄 수 없습니다. 신규 채용·중앙행정기관 인정 등 다른 호에 해당할 때만 가능합니다.",
			todo: "유효기간 갱신 여부와, 다른 호(제1호·제3~6호)에 해당하는 사유가 있는지 확인하세요.",
		};
		if (/자\s*계좌\s*이체/.test(r.raw) && /(?:지급|급여일)[^,]{0,25}(?:전|아직\s*(?:지급\s*)?전|미지급)/.test(r.raw) && !/지급\s*완료|지급했|지급한\s*뒤/.test(r.raw)) return {
			rule: "LABOR_PROFIT_CASH", verdict: "불인정", article: "제22조 제5항",
			reason: "영리기관은 참여연구자에게 인건비를 먼저 지급한 뒤에만 연구비통합관리시스템으로 회사 계좌에 자계좌이체를 할 수 있습니다. 지급 전에 회사 계좌로 옮기면 안 됩니다.",
			todo: "참여연구자에게 급여를 지급한 뒤에 자계좌이체하세요.",
			ref: "혁신법 매뉴얼 '26.7 p.194",
		};
		if (!specExpired && /중앙\s*행정\s*기관(?:의\s*장)?\s*(?:이\s*)?인정|전문\s*연구\s*사업자|국가\s*소유/.test(r.raw) && !/인정\s*(?:을\s*)?(?:받지|없|안)/.test(r.raw)) return {
			rule: "LABOR_PROFIT_CASH", verdict: "인정 가능", article: "제65조 제4항 제2~6호",
			reason: "전문연구사업자 소속이거나 중앙행정기관의 장이 인정한 참여연구자의 인건비는 현금으로 계상할 수 있습니다.",
			todo: "인정 문서(또는 전문연구사업자 신고 유효기간)를 증빙으로 남기세요. 현금 인건비를 늘리거나 줄이려면 사전 승인이 필요합니다(제65조 제8항).",
		};
		if (!r.newHire && /기존\s*(?:직원|인력)|해당\s*(?:사항\s*)?없/.test(r.raw)) return {
			rule: "LABOR_PROFIT_CASH", verdict: "불인정", article: "제65조 제4항",
			reason: "영리기관 기존 인력의 인건비는 신규 채용·전문연구사업자·중앙행정기관 인정 등 제65조 제4항 각 호에 해당하지 않으면 현금으로 계상할 수 없습니다(현물로만 계상).",
			ref: "IRIS 조문해석 공식 답변(질의 2024-12-27) '인건비 전용에서 신규인력 필수 여부 및 신규인력의 기준'",
		};
		if (r.newHire) return {
			rule: "LABOR_PROFIT_CASH", verdict: "인정 가능", article: "제65조 제4항 제1호",
			reason: "중소·중견기업이 새로 채용한 참여연구자(채용일부터 과제 공고일까지 6개월 이내인 연구자 포함)의 인건비는 현금으로 계상할 수 있습니다.",
			todo: "대기업은 중앙행정기관의 장이 인정한 경우만 됩니다(제5호). 현금 인건비는 별지 제3호 서식으로 구분 관리하고, 늘리거나 줄이려면 사전 승인을 받아야 합니다(제65조 제6·8항).",
		};
		return {
			rule: "LABOR_PROFIT_CASH", verdict: "확인 필요", article: "제65조 제4항",
			reason: "영리기관 소속 참여연구자의 인건비는 중소·중견기업의 신규 채용 등 제65조 제4항 각 호에 해당할 때만 현금으로 계상할 수 있습니다.",
			todo: "연구개발계획서에 현금으로 계상된 인력인지 확인하세요. 신규 채용(채용일이 과제 공고일 전 6개월 안이거나 그 뒤)이면 '신규 채용'을 적어 다시 넣으세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2024-12-27) '인건비 전용에서 신규인력 필수 여부 및 신규인력의 기준'",
		};
	},

	// 제7조 제1호: 학생인건비를 주는 기관
	(r, p) => r.group === "학생인건비" && p.orgType === "영리" ? {
		rule: "STUDENT_ORG", verdict: "확인 필요", article: "제7조 제1호",
		reason: "학생인건비 비목은 대학·특정연구기관 등(대학등)과, 학·연 협동과정이나 6개월 이상 연수프로그램을 운영하는 출연연 등이 학생연구자에게 주는 인건비입니다. 영리기관은 여기에 들어 있지 않습니다.",
		todo: "과제 협약의 비목 편성을 확인하세요.",
	} : undefined,

	// 제7조 제2호: 학생연구자 4대보험 기관부담금·퇴직급여충당금
	(r) => r.group === "학생인건비" && /4대\s*보험|사대보험|기관\s*부담금|퇴직\s*(?:급여|충당금)/.test(r.raw.replace(/4대\s*보험\s*(?:가입|직장\s*가입자)|직장\s*가입자[^,)]*/g, "")) && !r.laborContract ? {
		rule: "STUDENT_INSURANCE", verdict: "확인 필요", article: "제7조 제2호",
		reason: "학생연구자의 4대보험 기관부담금·퇴직급여충당금은 근로계약을 맺은 경우에만 학생인건비로 쓸 수 있습니다.",
		todo: "근로계약을 맺었다면 '근로계약'을 적어 다시 넣으세요.",
	} : undefined,

	// 제40조 제1항(대학은 제49조 준용): 학생인건비는 계상률에 따라 계상 — 참여율 0%면 줄 근거가 없다
	(r, p) => r.group === "학생인건비" && r.rate === 0 && (r.amount ?? 0) > 0 && !/4대\s*보험|사대보험|기관\s*부담금|퇴직|회수|반납/.test(r.raw) ? {
		rule: "STUDENT_ZERO", verdict: "확인 필요", article: p.orgType === "대학" ? "제49조(제40조 제1항 준용)" : "제40조 제1항",
		reason: `참여율(학생인건비계상률)이 0%인데 ${won(r.amount!)}이 나갔습니다. 학생인건비는 계상률에 따라 계상하므로 0%면 지급할 근거가 없습니다.`,
		todo: "연구참여확약서의 그 달 계상률을 확인하세요. 0%가 맞다면 지급액을 회수해야 합니다.",
	} : undefined,

	// 제40조 제4항·제10항(대학은 제49조 준용): 학위과정별 최저 기준
	(r, p) => {
		if (r.group !== "학생인건비" || !r.amount || !r.studentLevel || r.studentLevel === "통합") return undefined;
		if (r.date && r.date < STUDENT_BASE_SINCE) return undefined;
		if (/4대\s*보험|사대보험|기관\s*부담금|퇴직/.test(r.raw)) return undefined;
		const base = STUDENT_BASE[r.studentLevel];
		const via = p.orgType === "대학" ? "제49조(제40조 제{n}항 준용)" : "제40조 제{n}항";
		if (r.rate !== undefined && r.rate > 0 && r.rate <= 100 && r.amount >= Math.round(base * 0.1)) {
			const expect = Math.round((base * r.rate) / 100);
			if (r.amount >= expect) return undefined;
			return {
				rule: "STUDENT_MIN", verdict: "확인 필요", article: via.replace("{n}", "4"),
				reason: `기관의 학생인건비 계상기준은 ${r.studentLevel}과정 월 ${won(base)} 이상이어야 합니다. 참여율 ${r.rate}%면 ${won(expect)} 이상인데 이 건은 ${won(r.amount)}입니다.`,
				todo: "한 달 치 전부인지(일할 계산·나눠 지급이 아닌지), 기관 계상기준이 이 금액 이상인지 확인하세요.",
			};
		}
		const min = Math.round(base * 0.1);
		if (r.amount >= min) return undefined;
		const raw = r.raw;
		const sameInstOther = /(?:같은|우리)\s*(?:대학|기관)[^,]{0,20}(?:다른\s*과제|다른\s*계정)[^,]{0,15}학생인건비|다른\s*(?:과제|계정)에서\s*(?:도\s*)?학생인건비/.test(raw) && !/민간|용역|통합\s*관리\s*(?:안|하지)/.test(raw);
		const otherOver90 = /(?:다른|타)\s*(?:대학|기관)[^,]{0,30}(?:9\d|100)\s*%/.test(raw);
		const noneElse = /다른\s*(?:\(?학생\)?\s*)?(?:인건비|지급|계정)[^,]{0,12}없|확약은?\s*이\s*1\s*건뿐|다른\s*지급\s*없|학생인건비는\s*이것뿐/.test(raw);
		const onlyOuter = /(?:다른|타)\s*(?:대학|기관)|민간\s*(?:용역|기업)/.test(raw) && !sameInstOther && !otherOver90;
		const sure = !sameInstOther && !otherOver90 && (noneElse || onlyOuter);
		return {
			rule: "STUDENT_MIN10", verdict: sure ? "불인정" : "확인 필요", article: via.replace("{n}", "10"),
			reason: `학생연구자별 학생인건비 합은 ${r.studentLevel}과정 월 ${won(base)}의 10%(${won(min)}) 이상이 되게 관리해야 합니다. 이 건은 ${won(r.amount)}입니다.`,
			todo: "과제별이 아니라 학생연구자별로 같은 달 모든 과제의 학생인건비를 합쳐 봅니다. 다른 기관이 이미 기준의 90% 이상을 주면 예외입니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-02-13) '학생인건비 최저 계상률 관련 문의'",
		};
	},

	// 제91조 제10항 · 제2조 제14호: 졸업 뒤 학생인건비
	(r) => {
		if (r.group !== "학생인건비" || !r.graduationDate) return undefined;
		const month = monthOf(r);
		if (!month || month <= r.graduationDate.slice(0, 7)) return undefined;
		const next = /진학|상위\s*과정|입학\s*(?:예정|확정)/.test(r.raw) && !/진학\s*(?:을\s*)?(?:안|않|포기|하지)|포기/.test(r.raw);
		return next ? {
			rule: "STUDENT_GRAD", verdict: "확인 필요", article: "제2조 제14호 나목",
			reason: `졸업(${r.graduationDate}) 뒤 몫입니다. 상위 학위과정 진학이 확정돼 같은 과제를 계속하면 첫 학기 시작 전까지는 학생연구자로 봅니다.`,
			todo: "진학 확정 서류와 첫 학기 시작일을 확인하세요. 이전 학위과정 중에 하던 과제를 계속하는 경우만 해당합니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-11-14) '\"학생연구자\" 정의 관련하여 문의드립니다.'",
		} : {
			rule: "STUDENT_GRAD", verdict: "불인정", article: "제91조 제10항, 제2조 제14호",
			reason: `학생인건비는 졸업일이 든 달의 말일까지만 줄 수 있습니다. 졸업 ${r.graduationDate}, 이 건은 ${month} 몫입니다.`,
			todo: "졸업 뒤에도 과제에 참여한다면 학생인건비가 아닌 다른 방법으로 계상해야 하는지 기관에 확인하세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2024-02-27) '졸업일 이후 학생인건비 지급 가능 여부'",
		};
	},

	// 총인건비계상률(총 참여율) 상한
	(r, p) => {
		if ((r.group !== "인건비" && r.group !== "학생인건비") || r.totalRate === undefined) return undefined;
		const lim = rateLimit(r, p);
		if (!lim || r.totalRate <= lim.limit) return undefined;
		return {
			rule: "RATE_OVER", verdict: "확인 필요", article: lim.article,
			reason: `총인건비계상률(총 참여율)은 ${lim.unit} ${lim.limit}%를 넘지 않게 관리해야 합니다. 적어 준 값은 ${r.totalRate}%로 ${Math.round((r.totalRate - lim.limit) * 10) / 10}%p 넘습니다.`,
			todo: "넘는 몫은 인정되지 않을 수 있습니다. 총인건비계상률은 지급 기관과 상관없이 인건비계상률·학생인건비계상률·지급률·미지급인건비계상률을 모두 더한 값입니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-10-29) '학생인건비 월별 총인건비계상률 100퍼센트 초과에 타기관 과제 참여율 포함 여부'",
		};
	},

	// 제26조 제6항: 계상액은 없고 한 사람 몫 비율만 적은 경우(예: '400만원(80%)')
	(r) => {
		if (r.group !== "연구수당" || r.allowanceBase) return undefined;
		const m = /(?:계상\s*(?:액|금액)?\s*(?:의|중)?\s*|\(\s*|몫\s*|비율\s*)(\d{2,3}(?:\.\d+)?)\s*%/.exec(r.raw);
		const share = m ? Number(m[1]) : NaN;
		if (!(share > 70 && share <= 100) || /단독|혼자|참여\s*연구자\s*1\s*명|수정\s*인건비/.test(r.raw)) return undefined;
		return {
			rule: "ALLOWANCE_70", verdict: "확인 필요", article: "제26조 제6항",
			reason: `한 사람에게 연구수당 계상액의 ${share}%를 줬습니다. 참여연구자가 2명 이상이면 한 사람에게 계상액의 70%를 넘게 줄 수 없습니다.`,
			todo: "참여연구자가 혼자였다면 '단독'이라고 적어 다시 넣으세요. 2명 이상이면 한 사람 몫을 계상액의 70% 이하로 맞추세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-04-14) '2인이상 참여연구원의 연구수당 계상액 70퍼센트 초과 지급 불가의 경우 단계기간 여부'",
		};
	},

	// 제26조 제6항: 한 사람에게 연구수당 계상액의 70% 초과 금지
	(r) => {
		if (r.group !== "연구수당" || !r.amount || !r.allowanceBase) return undefined;
		const cap = Math.floor(r.allowanceBase * 0.7);
		if (r.amount <= cap || /단독|혼자|참여\s*연구자\s*1\s*명/.test(r.raw)) return undefined;
		const stage = /단계/.test(r.raw);
		return {
			rule: "ALLOWANCE_70", verdict: stage ? "불인정" : "확인 필요", article: "제26조 제6항", amount: r.amount - cap,
			reason: `참여연구자가 2명 이상이면 한 사람에게 연구수당 계상액의 70%를 넘게 줄 수 없습니다. 계상액 ${won(r.allowanceBase)}의 ${Math.round((r.amount / r.allowanceBase) * 1000) / 10}%입니다.${stage ? "" : " 70%는 단계 전체 계상액으로 봅니다. 적어 준 계상액이 한 연차 몫이면 단계로 합쳐 다시 보세요."}`,
			todo: `한 사람 한도는 ${won(cap)}입니다. 두 사람이 함께 참여한 기간이 없었다면 이 제한은 적용되지 않습니다.`,
			ref: "IRIS 조문해석 공식 답변(질의 2025-04-14) '2인이상 참여연구원의 연구수당 계상액 70퍼센트 초과 지급 불가의 경우 단계기간 여부'",
		};
	},

	// 제11조 · 제26조 제5항: 연구수당은 장려금 — 월급처럼 정기 지급 불가
	(r) => r.group === "연구수당" && /매달|매월|정기\s*(?:적으로|지급)|월급처럼/.test(r.raw) ? {
		rule: "ALLOWANCE_REGULAR", verdict: "불인정", article: "제11조, 제26조 제5항",
		reason: "연구수당은 과제 수행을 장려하는 장려금입니다. 기여도 평가 등 기관 기준에 따라 줘야 하고, 임금처럼 정기적으로 줄 수 없습니다.",
		ref: "혁신법 매뉴얼 '26.7 p.241",
	} : undefined,

	// 제39조 제9항 · 제48조 제7항: 연구근접지원인력 인건비를 직접비·간접비로 나눠 계상 금지
	(r, p) => r.group === "인건비" && r.role === "연구근접지원인력" && /간접비/.test(r.raw) && /직접비/.test(r.raw) && !/육아\s*휴직/.test(r.raw) ? {
		rule: "SUPPORT_SPLIT", verdict: "불인정", article: p.orgType === "정부출연" ? "제39조 제9항" : "제48조 제7항",
		reason: "연구근접지원인력 한 사람의 인건비를 직접비와 간접비로 중복·분할해 계상할 수 없습니다.",
		ref: "혁신법 매뉴얼 '26.7 p.194",
	} : undefined,

	// 제6조 제3호: 참여연구자 4대보험 기관부담금·퇴직급여충당금은 인건비(직접비)에서 — 육아휴직 기간만 간접비
	(r) => r.group === "인건비" && r.indirect && /4대\s*보험|사대보험|기관\s*부담금|퇴직\s*(?:급여|충당금)/.test(r.raw) && !/퇴직\s*정산금/.test(r.raw) && !/육아\s*휴직(?!\s*(?:아님|아닌|아니|이\s*아))/.test(r.raw) && r.role !== "연구근접지원인력" ? {
		rule: "INSURANCE_SOURCE", verdict: "불인정", article: "제6조 제3호",
		reason: "참여연구자의 4대보험 기관부담금·퇴직급여충당금은 인건비에서 계상합니다. 간접비로 줄 수 있는 것은 육아휴직 기간 몫뿐입니다.",
		ref: "혁신법 매뉴얼 '26.7 p.197 Q2",
	} : undefined,

	// 제39조·제48조 제4항 제3호: 비영리기관 과제에서 영리기관 임직원 인건비는 중앙행정기관 인정 때만 현금
	(r, p) => {
		if (r.group !== "인건비" || !p.orgType || p.orgType === "영리") return undefined;
		if (!/(?:중소|중견|대)?\s*기업\s*(?:의\s*)?(?:소속|근로자|직원|임직원)|회사에서\s*급여|영리\s*기관\s*(?:소속|임직원|직원)|주식회사\s*소속/.test(r.raw) || /피부양자/.test(r.raw)) return undefined;
		if (/인정\s*(?:을\s*)?(?:받음|받았|받은)|승인\s*(?:을\s*)?(?:받음|받았|받은)/.test(r.raw) && !/받지/.test(r.raw)) return undefined;
		return {
			rule: "LABOR_CASH", verdict: "불인정", article: cashArticle(p, 3),
			reason: "영리기관 소속 임직원의 인건비는 중앙행정기관의 장이 인정한 경우가 아니면 현금으로 계상할 수 없습니다(소속은 건강보험 직장가입·원 소속 급여로 판단).",
			ref: "IRIS 조문해석 공식 답변(질의 2025-01-31) '연구개발기관유형별 인건비 현금 계상범위 문의'",
		};
	},

	// 인건비 줄에 판정에 필요한 정보가 없을 때 · 대학·출연연 연구책임자 인건비(교원이면 현금 계상 불가)
	(r, p) => {
		if (r.group === "인건비" && !r.role && p.orgType && p.orgType !== "영리" && /연구\s*책임자|책임자|교수님/.test(r.raw)) return {
			rule: "LABOR_CASH", verdict: "확인 필요", article: p.orgType === "대학" ? "제48조 제4항 제1호" : "제39조 제4항 제1호",
			reason: "연구책임자가 대학에 소속된 교원(교수)이면 그 인건비는 현금으로 계상할 수 없습니다(현물로만). 겸임·초빙교원과 직장가입자가 아닌 강사만 예외입니다.",
			todo: "연구책임자의 신분(전임교원·겸임·초빙·강사)을 적어 다시 넣으세요.",
		};
		if ((r.group === "인건비" || r.group === "학생인건비") && !r.payMonth && r.rate === undefined && r.totalRate === undefined && !r.clawback && !/육아|4대|퇴직|기관\s*부담/.test(r.raw)) return {
			rule: "LABOR_INFO", verdict: "확인 필요", article: r.group === "학생인건비" ? "제40조" : "제6조",
			reason: "인건비는 몇 월분인지, 참여율(계상률)이 얼마인지, 받는 사람이 누구(학위과정·신분)인지 알아야 기간·상한·현금 계상 규칙을 볼 수 있습니다.",
			todo: "'10월분 참여율 50% 석사A'처럼 적어 다시 넣으세요.",
		};
		return undefined;
	},

	// 제91조 제2·3항: 확약한 금액·시기대로, 행정업무만 하는 학생은 학생연구자가 아님
	(r) => {
		if (r.group !== "학생인건비" || !r.amount) return undefined;
		const raw = r.raw;
		if (r.confirmAmount && r.amount > r.confirmAmount && !/차등\s*확약|확약\s*변경/.test(raw)) return {
			rule: "STUDENT_CONFIRM", verdict: "불인정", article: "제91조 제2항",
			reason: `학생인건비는 연구참여확약서에 적은 금액대로 줘야 합니다. 확약 ${won(r.confirmAmount)}보다 많은 ${won(r.amount)}입니다.`,
		};
		if (/추가/.test(raw) && /이미\s*지급/.test(raw) && /확약\s*(?:을\s*)?변경\s*(?:없이|안|하지)/.test(raw)) return {
			rule: "STUDENT_CONFIRM", verdict: "불인정", article: "제91조 제2·3항",
			reason: "같은 계정에서 그 달 몫을 이미 줬다면, 확약을 바꾸지 않고 그 달 몫을 더 줄 수 없습니다.",
		};
		if (/행정\s*업무만|연구\s*업무\s*(?:는\s*)?없/.test(raw)) return {
			rule: "STUDENT_STATUS", verdict: "불인정", article: "제2조 제14호, 제7조",
			reason: "구매의뢰·지출결의 같은 행정업무만 맡는 사람은 학생연구자가 아니라 연구지원인력(연구근접지원인력)으로 봐야 합니다.",
		};
		return undefined;
	},

	// 제40조 제2항 · 제91조 제2항 · 제92조: 학생인건비 소급
	(r) => {
		if (r.group !== "학생인건비") return undefined;
		const month = monthOf(r);
		if (r.confirmDate && month && month < r.confirmDate.slice(0, 7)) return {
			rule: "STUDENT_RETRO", verdict: "불인정", article: "제40조 제2항, 제91조 제2항",
			reason: `연구참여확약은 참여 전에 해야 합니다. 확약일(${r.confirmDate}) 전 기간(${month}) 몫을 소급해 줄 수 없습니다.`,
			todo: "참여 사실이 있는데 확약이 늦었다면 기관 연구비 담당 부서·전문기관과 상의하세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2026-01-20) '학생인건비 지급일에 따른 추가 협약 및 소급 가능 검토 요청'",
		};
		return /소급/.test(r.raw) && !/확약\s*(?:을\s*)?소급\s*변경/.test(r.raw) ? {
		rule: "STUDENT_RETRO", verdict: "확인 필요", article: "제40조 제2항, 제91조 제2항, 제92조",
		reason: "학생연구자의 참여시작일을 연구참여확약일보다 앞당겨 소급 등록할 수 없습니다(지급계획을 고쳐도 같습니다). 실제로 참여했는데 확약·지급이 늦어졌다면 빨리 확약하고 지급해야 합니다. 정당한 사유 없이 제때 주지 않는 것은 학생인건비부당회수의 한 종류입니다.",
		todo: "참여시작일과 확약일을 확인하세요. 협약이 늦어졌다는 것은 지급을 미룰 정당한 사유가 아닙니다.",
		ref: "IRIS 조문해석 공식 답변(질의 2026-06-01) '학생인건비 지급계획 수정 시 '참여시작일 소급 불가(확약일 관련)' 규정 적용 여부 문의' · IRIS 조문해석 공식 답변(질의 2026-02-20) '학생인건비(차등지급분) 소급지급 관련 문의'",
		} : undefined;
	},

	// 제40조 제5항(대학은 제49조): 학생연구자 월 총인건비계상률 100% — 원 소속 대학 계상기준·다른 기관 몫 포함
	(r, p) => {
		if (r.group !== "학생인건비" || !r.amount) return undefined;
		const art = p.orgType === "대학" ? "제49조(제40조 제5항 준용)" : "제40조 제5항";
		const ref = "IRIS 조문해석 공식 답변(질의 2025-10-29) '학생인건비 월별 총인건비계상률 100퍼센트 초과에 타기관 과제 참여율 포함 여부'";
		if (r.rate !== undefined && r.otherRate !== undefined && r.rate + r.otherRate > 100) return {
			rule: "STUDENT_TOTAL", verdict: "불인정", article: art,
			reason: `학생연구자의 월 총인건비계상률은 지급 기관과 상관없이 모두 더해 100%를 넘을 수 없습니다. 이 과제 ${r.rate}% + 다른 기관·과제 ${r.otherRate}% = ${r.rate + r.otherRate}%입니다.`, ref,
		};
		if (r.studentCap) {
			const total = r.amount + (r.otherPaid ?? 0);
			if (total > r.studentCap) return {
				rule: "STUDENT_TOTAL", verdict: "불인정", article: art, amount: Math.min(r.amount, total - r.studentCap),
				reason: `학생연구자가 한 달에 받는 학생인건비 합계는 (원 소속 대학) 계상기준 ${won(r.studentCap)}을 넘을 수 없습니다. 이 건 ${won(r.amount)}${r.otherPaid ? ` + 다른 기관·과제 ${won(r.otherPaid)}` : ""} = ${won(total)}입니다.`,
				todo: "다른 기관이 주는 몫을 소속 대학에 알리고, 합계가 계상기준 안이 되게 조정하세요.",
				ref: "IRIS 조문해석 공식 답변(질의 2024-06-05) '통합관리제 타기관 소속 학생연구자 수급 학생인건비 계상기준 문의'",
			};
		}
		return undefined;
	},

	// 제2조 제14호: 학생연구자인가(졸업생·외국 대학·휴학생·수료생)
	(r, p) => {
		if (r.group !== "학생인건비") return undefined;
		const ref = "IRIS 조문해석 공식 답변(질의 2026-01-14) 'D-2-5 비자 유학생의 학생인건비 지급 가능 문의'";
		if (!r.graduationDate && /졸업생|학위\s*(?:취득|소지)/.test(r.raw)) return {
			rule: "STUDENT_STATUS", verdict: "불인정", article: "제2조 제14호",
			reason: "학위를 받은 졸업생은 학생연구자가 아닙니다. 학생인건비를 줄 수 없습니다.", ref,
		};
		if (/(?:외국|해외)\s*대학\s*(?:소속|학생|재학|박사\s*과정|석사\s*과정|학사\s*과정|의\s*학위)|(?:외국|해외)\s*대학[^,]{0,6}과정\s*재학/.test(r.raw)) {
			const hakyeon = /학\s*[·ㆍ]?\s*연\s*협동/.test(r.raw) && !/학\s*[·ㆍ]?\s*연\s*협동\s*(?:과정\s*)?(?:이\s*)?(?:아님|아닌|아니)/.test(r.raw);
			if (hakyeon && p.orgType !== "대학") return undefined;
			return {
			rule: "STUDENT_STATUS", verdict: p.orgType === "대학" || /아님|아닌|아니/.test(r.raw) ? "불인정" : "확인 필요", article: "제2조 제14호, 제7조 제1호 나목",
			reason: "고등교육법을 따르지 않는 외국 대학의 학위과정 학생은 학생연구자가 아닙니다. 출연연 등이 외국 대학과 계약한 학·연 협동과정만 예외입니다.", ref,
			};
		}
		if (/휴학/.test(r.raw) && !r.laborContract && !/참여\s*종료|확약\s*변경/.test(r.raw)) return {
			rule: "STUDENT_STATUS", verdict: /근로\s*계약\s*(?:을\s*)?(?:없|안|미체결|않|맺지)/.test(r.raw) ? "불인정" : "확인 필요", article: "제2조 제14호",
			reason: "휴학생은 근로계약을 맺은 경우에만 학생연구자에 들어갑니다.",
			todo: "근로계약을 맺었다면 '근로계약'을 적어 다시 넣으세요.", ref,
		};
		if (/수료/.test(r.raw) && (!/연구생\s*(?:으로\s*)?(?:등록|학번)|수료\s*등록|수료등록/.test(r.raw) || /(?:연구생|수료)\s*등록\s*(?:을\s*)?(?:안|않|하지|없)/.test(r.raw))) return {
			rule: "STUDENT_STATUS", verdict: /(?:연구생|수료)\s*등록\s*(?:을\s*)?(?:안|않|하지|없)/.test(r.raw) ? "불인정" : "확인 필요", article: "제2조 제14호",
			reason: "수료생은 수료등록제 같은 제도로 학적이 확인될 때 학생연구자로 볼 수 있습니다.",
			todo: "수료 등록(연구생 등록) 여부를 확인하세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2024-02-29) '학사과정 수료생 통합인건비 지급 가능 여부'",
		};
		return undefined;
	},

	// 제15조 제5호 · 제15조의2 · 제69조 제5항: 육아휴직 기간 4대보험·퇴직급여충당금은 간접비(인력지원비)
	(r, p) => {
		if (r.group !== "인건비" || !/육아\s*휴직/.test(r.raw) || !/4대\s*보험|사대보험|기관\s*부담금|퇴직\s*(?:급여|충당금)/.test(r.raw)) return undefined;
		const art = p.orgType === "영리" ? "제69조 제5항, 제15조 제5호" : "제15조의2(제15조 제5호)";
		const period = /(20\d{2})-(\d{2})\s*~/.exec(r.raw);
		if (r.indirect) return period && `${period[1]}-${period[2]}` < "2024-12" ? {
			rule: "PARENTAL_LEAVE", verdict: "불인정", article: "혁신법 시행령 [별표 2](2024-12-31 개정)",
			reason: "육아휴직 기간의 4대보험 기관부담금·퇴직급여충당금을 간접비(인력지원비)로 계상하는 근거는 2024-12-31 시행 시행령 개정으로 생겼습니다. 그 전 기간 몫에는 적용되지 않습니다.",
		} : undefined;
		return {
		rule: "PARENTAL_LEAVE", verdict: /직접비/.test(r.raw) ? "불인정" : "확인 필요", article: art,
		reason: "육아휴직 기간의 4대보험 기관부담금·퇴직급여충당금은 직접비 인건비가 아니라 간접비(인력지원비)로 계상합니다. 과제에 참여하지 않는 휴직 기간 몫만 됩니다.",
		todo: "직접비 인건비로 집행했다면 간접비로 바로잡을 수 있는지 기관에 확인하세요.",
		ref: "IRIS 조문해석 공식 답변(질의 2025-01-02) '국가연구개발과제 참여 연구원 중 육아휴직자 인건비 집행 가능여부에 대해 문의드립니다.'",
		};
	},

	// 제48조 제5항 등: 계상률 분모는 근로계약상 받기로 한 급여 — 그 급여를 넘게 계상하면 안 된다
	(r, p) => {
		if (r.group !== "인건비" || !r.amount) return undefined;
		const lim = rateLimit(r, p);
		const art = lim?.article ?? "제48조 제5항";
		const man = (t?: string) => (t ? Number(t.replace(/,/g, "")) * 10_000 : undefined);
		const agreed = man(/([\d,]+)\s*만\s*원\)?\s*(?:만|밖에)\s*받기로/.exec(r.raw)?.[1]);
		if (agreed && r.amount > agreed) return {
			rule: "LABOR_SALARY_CAP", verdict: "불인정", article: art,
			reason: `계상률 관리는 근로계약·자체규정에 따라 받기로 한 급여를 넘게 계상하지 않게 하는 것입니다. 받기로 한 급여가 ${won(agreed)}인데 ${won(r.amount)}을 계상했습니다(근로시간 단축 등으로 급여가 줄면 분모도 줄어든 금액으로 봅니다).`,
			todo: "실제로 주기로 한 월 급여를 기준으로 계상액을 다시 계산하세요.",
		};
		const salary = man(/(?:근로\s*계약|계약|규정)\s*(?:상)?\s*(?:의\s*)?월\s*급여\s*([\d,]+)\s*만\s*원/.exec(r.raw)?.[1]);
		const other = man(/(?:같은\s*달\s*)?다른\s*(?:국가\s*R&D\s*)?(?:과제|사업)에서\s*([\d,]+)\s*만\s*원/.exec(r.raw)?.[1]);
		if (salary && other && r.amount + other > salary) return {
			rule: "LABOR_SALARY_CAP", verdict: "불인정", article: art, amount: r.amount + other - salary,
			reason: `계상률 분모는 규정상 최대치가 아니라 근로계약·자체규정으로 실제 주기로 한 월 급여(${won(salary)})입니다. 이 건 ${won(r.amount)} + 다른 과제 ${won(other)} = ${won(r.amount + other)}로 월 급여를 넘습니다.`,
			todo: "다른 과제 몫을 합쳐 월 급여(총인건비계상률 100%) 안으로 조정하세요.",
		};
		const paid = man(/지급\s*합계\s*([\d,]+)\s*만\s*원/.exec(r.raw)?.[1]);
		if (salary && paid && paid < salary && /인데/.test(r.raw)) return {
			rule: "LABOR_SALARY_CAP", verdict: "확인 필요", article: art,
			reason: `근로계약상 월 급여(${won(salary)})보다 적게 주어도 총인건비계상률이 100% 이하면 위배는 아니지만, 정산에서 지급의무 금액과 다르게 적용한 부분을 볼 수 있고 입증 책임은 기관에 있습니다.`,
			todo: "지급 금액이 근로계약과 다른 이유를 설명할 자료를 갖추세요.",
		};
		return undefined;
	},

	// 제48조 제5항 등: 다른 과제(위탁·공동연구 포함) 계상률과 합쳐 100%(출연연 130%) 초과 금지
	(r, p) => {
		if (r.group !== "인건비" || r.rate === undefined || r.otherRate === undefined) return undefined;
		const lim = rateLimit(r, p);
		if (!lim || lim.unit !== "월" || r.rate + r.otherRate <= lim.limit) return undefined;
		return {
			rule: "RATE_OVER", verdict: "불인정", article: lim.article,
			reason: `총인건비계상률은 위탁과제·다른 공동연구 과제를 포함해 모두 더해 월 ${lim.limit}% 이하로 관리해야 합니다. 이 과제 ${r.rate}% + 다른 과제 ${r.otherRate}% = ${r.rate + r.otherRate}%입니다.`,
			todo: "다른 과제 계상률을 합친 값이 넘지 않게 이 과제 계상률을 낮추세요.",
		};
	},

	// 제6조 제3호: 주민세 종업원분은 4대보험이 아니다
	(r) => r.group === "인건비" && !r.indirect && /주민세\s*종업원분/.test(r.raw) ? {
		rule: "INSURANCE_SOURCE", verdict: "불인정", article: "제6조 제3호",
		reason: "주민세 종업원분은 지방세법상 세금이며 4대보험 기관부담금이 아닙니다. 직접비 인건비로 계상할 수 없고, 간접비(기관 공통 비용)로 처리하는 것이 바람직합니다.",
		todo: "간접비의 연구지원 비용으로 옮길 수 있는지 기관 담당 부서에 확인하세요.",
	} : undefined,

	// 제26조 제4항·제1항 제3호: 미지급인건비는 연구개발비가 아닌 재원으로 받는 급여 기준
	(r) => /미지급\s*인건비/.test(r.raw) && /(?:기본\s*사업|국가\s*R&D)[^,]{0,12}(?:에서|으로)[^,]{0,10}(?:100\s*%|전액)/.test(r.raw) && /(?:민간|연구개발비가\s*아닌)\s*재원[^,]{0,6}없/.test(r.raw) ? {
		rule: "UNPAID_LABOR", verdict: "불인정", article: "제26조 제1항 제3호, 제4항",
		reason: "미지급인건비는 연구개발비(출연연 기본사업 포함)가 아닌 재원으로 급여를 받는 기간에만 계상할 수 있습니다. 국가R&D 재원으로 급여를 전액 받으면 미지급인건비를 계상할 수 없습니다.",
		todo: "연구개발비가 아닌 재원에서 받는 급여가 있는지 확인하고, 없으면 미지급인건비를 계상하지 마세요.",
	} : undefined,

	// 제26조 제7항 제1호: 연구수당은 정산에서 인정된 수정인건비의 20%까지
	(r) => {
		if (r.group !== "연구수당" || !r.amount) return undefined;
		const m = /(?:실제\s*)?(?:사용|인정)[^,]{0,10}수정인건비\s*([\d,]+)\s*만\s*원/.exec(r.raw);
		if (!m) return undefined;
		const used = Number(m[1].replace(/,/g, "")) * 10_000;
		const cap = Math.floor(used * 0.2);
		return r.amount > cap ? {
			rule: "ALLOWANCE_20", verdict: "불인정", article: "제26조 제7항 제1호", amount: r.amount - cap,
			reason: `정산에서 적정하게 쓴 것으로 인정된 수정인건비(${won(used)})의 20%(${won(cap)})를 넘는 금액은 연구수당으로 쓸 수 없습니다. 이 건은 ${won(r.amount)}입니다.`,
			todo: "계상액이 아니라 실제 사용·인정된 수정인건비를 기준으로 연구수당을 다시 계산하세요.",
		} : undefined;
	},

	// 제2조 제14호 나목: 진학 확정자 특례는 이전 학위과정에서 하던 과제를 계속하는 사람만
	(r) => r.group === "학생인건비" && /입학\s*(?:예정|확정)/.test(r.raw) && /(?:이전|전)\s*학위\s*과정[^,]{0,12}(?:수행|하던|한)[^,]{0,8}과제\s*(?:가\s*)?(?:없|안)/.test(r.raw) ? {
		rule: "STUDENT_STATUS", verdict: "불인정", article: "제2조 제14호 나목",
		reason: "진학이 확정된 졸업생을 학생연구자로 보는 특례는 졸업 뒤에도 이전 학위과정 중 수행하던 과제를 계속하는 사람에게만 적용됩니다. 이전 과정에서 한 과제가 없으면 학생인건비를 줄 수 없습니다.",
		todo: "그 사람이 이전 학위과정에서 이 과제를 해 왔는지 확인하세요. 아니면 다른 방식(근로계약 등)으로 참여하는지 기관에 확인하세요.",
	} : undefined,

	// 제2조 제14호 · 제91조: 학적이 있는 학생연구자는 통합관리기관에서 학생인건비로 준다
	(r) => r.group === "인건비" && /(?:박사|석사|학사)\s*과정|학생\s*연구자|대학원생/.test(r.raw) && /통합\s*관리\s*기관/.test(r.raw) && /내부\s*인건비/.test(r.raw) && /별도\s*(?:의\s*)?근로\s*계약\s*(?:은\s*|이\s*)?(?:없|안|미)/.test(r.raw) ? {
		rule: "STUDENT_STATUS", verdict: "불인정", article: "제2조 제14호, 제7조 제1호",
		reason: "학적이 있으면 교내 연구원으로 임용돼도 학생연구자입니다. 학생인건비통합관리기관은 학생인건비(통합관리계정)로 줘야 하며, 내부인건비로 주는 것은 맞지 않습니다. 학위과정과 별도의 근로계약·업무 구분이 있을 때만 예외를 검토할 수 있습니다.",
		todo: "학위과정과 별도 근로계약·업무 구분이 있는지 확인하세요. 없으면 학생인건비로 바꿔 지급하세요.",
	} : undefined,

	// 제91조 제2항: 확약한 시기에 확약한 금액을 준다 — 사후 확약·늦은 보전 금지
	(r) => r.group === "학생인건비" && /사후\s*확약|확약\s*월이?\s*지난\s*뒤|확약월에\s*(?:안|않|못)/.test(r.raw) ? {
		rule: "STUDENT_RETRO", verdict: "불인정", article: "제91조 제2항",
		reason: "학생인건비는 확약한 금액을 확약한 시기에 줘야 합니다. 참여 뒤 확약해 소급 지급하는 것, 확약월에 안 주고 늦게 주는 것은 모두 안 됩니다.",
		todo: "확약일과 지급일을 확인하세요. 불가피한 사정이면 기관·전문기관과 상의하세요.",
	} : undefined,

	// 제91조 제1·2항: 계정책임자가 연구를 못 하면 그 계정에서 확약·지급할 수 없다
	(r) => {
		if (r.group !== "학생인건비") return undefined;
		const m = /(?:계정|연구)\s*책임자[^,]{0,25}(육아\s*휴직|사망|퇴직|해임|징계|직위\s*해제)/.exec(r.raw);
		if (!m) return undefined;
		const evDate = /(\d{4}-\d{2})(?:-\d{2})?[^,]{0,6}$/.exec(m[0].replace(/[^,]*계정\s*책임자/, (x) => x).replace(/\s*(?:육아\s*휴직|사망|퇴직|해임|징계|직위\s*해제).*$/, ""))?.[1] ?? /(\d{4}-\d{2})/.exec(m[0])?.[1];
		const month = monthOf(r);
		if (m[1] === "사망" && evDate && month && month <= evDate) return undefined; // 사망한 달 몫까지는 확약대로 지급 가능
		const stop = /사망|(?:육아\s*휴직|퇴직|해임)[^,]{0,12}(?:연구[^,]{0,6}(?:안|않|못)|수행\s*안)|새\s*확약\s*없/.test(r.raw);
		return stop ? {
			rule: "STUDENT_ACCOUNT", verdict: "불인정", article: "제91조 제2항, 제95조",
			reason: "계정책임자가 육아휴직·사망 등으로 연구를 하지 않으면 학생연구자와 확약할 수 없어 그 계정에서 줄 수 없습니다. 잔액을 다른 계정으로 옮기고 그 계정책임자가 새로 확약해야 합니다.",
			todo: "계정 잔액 이관 여부와 새 계정책임자의 확약을 확인하세요.",
		} : {
			rule: "STUDENT_ACCOUNT", verdict: "확인 필요", article: "제91조 제1·2항",
			reason: "계정책임자의 신분 변동(징계·직위해제 등)이 있으면 그 계정에서 확약·지급을 계속할 수 있는지는 기관이 정한 기준에 따릅니다.",
			todo: "계정책임자가 연구를 수행하는지, 계정이 유지되는지 기관에 확인하세요.",
		};
	},

	// 제6조 제1호: 육아휴직 중인 사람은 과제에 참여하지 않는 기간이라 인건비를 계상할 수 없다
	(r) => r.group === "인건비" && !r.indirect && /육아\s*휴직\s*(?:중|기간)/.test(r.raw) && !/육아\s*휴직\s*(?:아님|아닌|아니)/.test(r.raw) && !/4대\s*보험|사대보험|기관\s*부담금|퇴직\s*(?:급여|충당금)/.test(r.raw) ? {
		rule: "LABOR_MONTH", verdict: "불인정", article: "제6조 제1호",
		reason: "육아휴직자를 과제 참여인력으로 등록해 인건비를 계상할 수 없습니다. 휴직 기간은 과제에 참여하는 기간이 아닙니다.",
		todo: "휴직 기간 동안의 참여인력 변경(책임자 변경 등) 절차는 전문기관에 확인하세요.",
	} : undefined,

	// 제65조 제4항 제6호: 영리기관이 외부·겸직 인력에게 현금 인건비를 주려면 중앙행정기관 인정이 있어야 한다
	(r, p) => {
		if (r.group !== "인건비" || p.orgType !== "영리" || !/인정\s*(?:이|을)?\s*(?:받지\s*않|없|안\s*받)/.test(r.raw)) return undefined;
		const prof = /전임\s*교원/.test(r.raw) && /(?:대학|원\s*소속)에서\s*급여/.test(r.raw);
		const outer = /근로\s*계약\s*(?:이|은|을)?\s*(?:없|안|미체결)/.test(r.raw) && /외부\s*인건비|다른\s*(?:대학|기관)/.test(r.raw);
		const moved = /채용\s*뒤\s*다른\s*업무[^,]{0,10}(?:하다|했)[^,]{0,25}투입/.test(r.raw);
		return prof || outer || moved ? {
			rule: "LABOR_PROFIT_CASH", verdict: "불인정", article: "제65조 제4항 제6호",
			reason: prof ? "원 소속(대학)에서 급여를 받는 전임교원은 현금 인건비 계상이 원칙적으로 안 됩니다. 영리기관 과제에서 현금으로 계상하려면 중앙행정기관의 장(전문기관)의 인정이 필요합니다."
				: outer ? "'신규로 채용하는 참여연구자'는 영리기관과 새로 근로계약을 맺은 신규 입사자입니다. 외부 참여연구자에게 현금 인건비를 주려면 중앙행정기관의 장의 인정이 있어야 합니다."
				: "채용일이 과제기간 안이어도 채용 시점과 실제 참여 시점이 크게 다르면 이 과제를 위해 신규 채용한 참여연구자로 보기 어렵습니다. 현금 계상하려면 중앙행정기관의 장의 인정이 필요합니다.",
			todo: "중앙행정기관(전문기관)의 현금 계상 인정 문서가 있는지 확인하세요. 없으면 현물로 계상하세요.",
		} : undefined;
	},

	// 제65조 제4항 · 제6조 제3호: 영리기관은 현금으로 인건비를 계상한 사람의 육아휴직 기간 비용만 간접비로 계상할 수 있다
	(r, p) => p.orgType === "영리" && r.group === "인건비" && r.indirect && /육아\s*휴직/.test(r.raw) && /인건비[^,]{0,6}(?:는|은)?\s*현물/.test(r.raw) ? {
		rule: "PARENTAL_LEAVE", verdict: "불인정", article: "제69조 제5항, 제15조 제5호",
		reason: "영리기관은 현금으로 인건비를 계상한 참여연구자·연구지원인력의 육아휴직 기간 4대보험 기관부담금·퇴직급여충당금만 간접비로 계상할 수 있습니다. 인건비를 현물로 계상한 사람은 해당하지 않습니다.",
		ref: "혁신법 매뉴얼 '26.7 p.197",
	} : undefined,

	// 제39조 제5항 · 제57조: 전문생산기술연구소 수탁과제 계상률 합은 연 100% 이하
	(r) => {
		if (r.group !== "인건비" || !/전문\s*생산\s*기술\s*연구소/.test(r.raw)) return undefined;
		const m = /(?:계상률|참여율)\s*합\s*연?\s*(\d+(?:\.\d+)?)\s*%/.exec(r.raw);
		return m && Number(m[1]) > 100 ? {
			rule: "RATE_OVER", verdict: "불인정", article: "제39조 제5항, 제57조",
			reason: `전문생산기술연구소는 출연연 기준을 준용하지만 수탁사업 계상률은 연 100%를 넘을 수 없고, 기본사업이 없으면 사실상 총인건비계상률 연 100%를 넘길 수 없습니다. 적어 준 값은 연 ${m[1]}%입니다.`,
			todo: "수탁과제 계상률의 합을 연 100% 이하로 조정하세요.",
		} : undefined;
	},

	// 제26조 제8항: 단계 연구수당 잔액은 다음 단계로 넘길 수 없다
	(r) => r.group === "연구수당" && /단계\s*(?:의\s*)?연구수당\s*잔액[^,]{0,12}(?:2단계|다음\s*단계|\d단계)[^,]{0,8}(?:지급|사용)/.test(r.raw) ? {
		rule: "ALLOWANCE_CARRY", verdict: "불인정", article: "제26조 제8항",
		reason: "해당 단계의 연구수당을 다음 단계의 연구수당에 포함해 사용할 수 없습니다. 잔액은 다음 단계로 넘길 수 없습니다.",
		todo: "다음 단계 연구수당은 그 단계 계상액 안에서만 지급하세요.",
	} : undefined,

	// 제26조 제2항: 연구수당은 단계 시작 때 계상한 금액보다 증액할 수 없다
	(r) => {
		if (r.group !== "연구수당" || !r.amount || !/증액[^,]{0,10}사전\s*승인\s*(?:은\s*)?(?:없|안|미)/.test(r.raw)) return undefined;
		const m = /(?:시작\s*때|시작\s*시점|처음)[^,]{0,10}계상한\s*(?:연구수당\s*)?([\d,]+)\s*만\s*원/.exec(r.raw);
		const base = m ? Number(m[1].replace(/,/g, "")) * 10_000 : undefined;
		return base && r.amount > base ? {
			rule: "ALLOWANCE_UP", verdict: "불인정", article: "제26조 제2항", amount: r.amount - base,
			reason: `연구수당은 과제(단계)가 시작되는 시점에 계상한 금액(${won(base)})보다 늘려 계상할 수 없습니다. 연구비 총액 증액·기관 추가 때만 사전승인으로 증액할 수 있습니다.`,
		} : undefined;
	},

	// 제26조 제6항: 중도 퇴직으로 1명이 되어도 전체 연구기간에 2명 이상이었으면 70% 상한 적용
	(r) => r.group === "연구수당" && /계상액\s*100\s*%/.test(r.raw) && /(?:참여했다가|참여하다)\s*중도\s*퇴직/.test(r.raw) ? {
		rule: "ALLOWANCE_70", verdict: "불인정", article: "제26조 제6항",
		reason: "중도 퇴직으로 뒤에 1명이 수행해도 전체 연구기간에 참여연구자가 2명 이상이었으면 한 사람에게 연구수당 계상액의 70%를 넘겨 줄 수 없습니다.",
		todo: "두 사람이 같은 시점에 참여한 적이 없다면 그 근거를 따로 남기세요(1인 수행 과제로 보는 경우).",
	} : undefined,
	(r) => r.group === "연구수당" && /이월금[^,]{0,10}합산[^,]{0,6}예산[^,]{0,20}70\s*%/.test(r.raw) ? {
		rule: "ALLOWANCE_70", verdict: "불인정", article: "제26조 제6항",
		reason: "70% 상한은 과제(단계)에 계상된 연구수당 계상액 기준입니다. 연차 이월금을 더해 총예산을 잡으면 이월금이 중복 반영되므로 안 됩니다.",
	} : undefined,

	// 제26조의2 제1항 · 제11조의2: 보안수당은 보안과제에만
	(r) => r.group === "연구수당" || /보안\s*수당/.test(r.raw) ? (/보안\s*수당/.test(r.raw) && /보안\s*과제(?:로)?\s*(?:분류\s*)?(?:되지\s*)?(?:않|아니|아님)/.test(r.raw) ? {
		rule: "SCOPE", verdict: "불인정", article: "제26조의2 제1항, 제11조의2",
		reason: "보안수당은 시행령 제45조에 따른 보안과제를 수행하는 참여연구자·연구근접지원인력에게만 계상할 수 있습니다.",
	} : undefined) : undefined,

	// 제91조의2: 통합관리계정으로 받은 학생인건비 잔액은 학생인건비로만 쓴다
	(r) => r.group !== "학생인건비" && r.group !== "인건비" && /학생인건비\s*통합\s*관리[^,]{0,20}잔액(?:으로|에서)\s*(?:지출|사용|결제)/.test(r.raw) ? {
		rule: "STUDENT_ACCOUNT", verdict: "불인정", article: "제91조의2",
		reason: "학생인건비통합관리계정으로 받은 학생인건비 잔액은 학생인건비로만 쓸 수 있고, 연구재료비 같은 다른 비목 지출에 쓸 수 없습니다.",
		todo: "다른 재원으로 결제하고, 통합관리계정 잔액은 학생연구자 확약·지급에만 쓰세요.",
	} : undefined,

	// 시행령 별표 2: 연구시설·장비를 자체 제작할 때 기관 내부 인력 인건비는 연구시설·장비비가 아니다
	(r) => /(?:연구)?\s*(?:시설|장비)[^,]{0,8}자체\s*제작[^,]{0,10}인건비/.test(r.raw) ? {
		rule: "EQUIP_INTERNAL_LABOR", verdict: "불인정", article: "혁신법 시행령 [별표 2]",
		reason: "연구시설·장비를 자체 제작할 때 드는 기관 내부 인력의 인건비는 연구시설·장비비 사용용도로 계상할 수 없습니다.",
		todo: "내부 인력 인건비는 인건비 비목(참여연구자로 참여한 경우)으로 계상하세요.",
	} : undefined,

	// 판정에 필요한 사실(학적·신분·인사명령·확약 사정)이 비어 있어 확인이 필요한 경우
	(r, p) => {
		const raw = r.raw;
		const out: Finding[] = [];
		const lacksNo = (re: RegExp) => !re.test(raw);
		if (r.group === "학생인건비" && /졸업\s*유예|학사\s*유예|(?:재학|수료)[^,]{0,8}등록\s*여부\s*미확인|학적[^,]{0,10}미확인/.test(raw)) out.push({
			rule: "STUDENT_STATUS", verdict: "확인 필요", article: "제2조 제14호",
			reason: "졸업유예·일반연구생 같은 상태가 학칙상 학위과정 재학생·근로계약 휴학생·등록 수료연구생 중 하나로 인정되는지에 따라 학생연구자 여부가 달라집니다. 학적이 유효한지는 기관 학적 부서가 판단합니다.",
			todo: "학적 부서에서 재학·수료등록 여부를 확인하세요.",
		});
		if (r.group === "학생인건비" && /(?:해외|국외)[^,]{0,10}(?:인턴|파견|연수)/.test(raw)) out.push({
			rule: "STUDENT_CONFIRM", verdict: "확인 필요", article: "제91조 제2·3항",
			reason: "소재지가 아니라 확약한 연구를 실제로 수행할 수 있는지가 기준입니다. 수행하면 지급할 수 있고, 개인 사정으로 못 하면 확약을 먼저 변경해 그 기간을 빼고 지급하지 않을 수 있습니다.",
			todo: "해외 체류 기간에 확약한 연구를 계속했는지 확인하세요.",
		});
		if (r.group === "학생인건비" && /협약\s*지연[^,]{0,25}(?:확약|지급)[^,]{0,10}(?:늦|미룸|미뤘|미루)/.test(raw)) out.push({
			rule: "STUDENT_RETRO", verdict: "확인 필요", article: "제91조 제2항, 제92조",
			reason: "계정 잔액이 있으면 협약 지연은 확약·지급을 미룰 정당한 사유가 아닙니다. 참여 사실이 있으면 빨리 확약하고 지급해야 하며, 정당한 사유 없는 지연은 학생인건비부당회수의 한 종류입니다.",
			todo: "참여 시작일, 확약일, 계정 잔액을 확인하세요.",
		});
		if (r.group === "인건비" && p.orgType === "대학" && /비전임\s*교원|연구\s*교수|산학\s*협력\s*교수/.test(raw) && /직장\s*가입자|겸직|겸임|초빙/.test(raw) && r.role !== "교원" && r.role !== "공무원") out.push({
			rule: "LABOR_CASH", verdict: "확인 필요", article: "제48조 제4항 제1호",
			reason: "대학 교원은 현금 인건비 계상이 안 되지만 고등교육법 제17조 겸임·초빙교원과 직장가입자가 아닌 강사는 예외입니다. 자체 규정의 연구교수·산학협력교수가 여기에 해당하는지는 소관 부처 판단 사항입니다.",
			todo: "신분(겸임·초빙 여부)과 건강보험 직장가입 여부, 겸직 급여를 확인하세요.",
		});
		if (r.group === "인건비" && r.role === "연구근접지원인력" && /인사\s*명령\s*없/.test(raw)) out.push({
			rule: "LABOR_INFO", verdict: "확인 필요", article: "제6조 제2호",
			reason: "연구부서 소속 연구근접지원인력 인건비는 직접비로 쓸 수 있습니다. 인사명령이 없어도 연구부서 소속임을 증명하면 가능하지만, 증명 방법과 인정 기준은 전문기관에 확인해야 합니다.",
			todo: "연구부서 소속임을 보여 줄 자료를 갖추고 전문기관에 확인하세요.",
		});
		if (r.group === "인건비" && /기관\s*계좌에서\s*급여\s*(?:를\s*)?먼저\s*지급/.test(raw)) out.push({
			rule: "PAYMENT", verdict: "확인 필요", article: "제22조 제5항",
			reason: "여러 과제 인건비는 별도 계정에 이체·계정대체한 뒤 지급하는 방식으로 관리할 수 있습니다. 기관 계좌에서 먼저 지급하고 과제 몫을 나중에 보전하는 방식이 되는지는 명시돼 있지 않습니다.",
			todo: "별도 계정에 이체·계정대체한 뒤 지급하는 절차인지 기관에 확인하세요.",
		});
		if (/4대\s*보험|기관\s*부담금|퇴직\s*(?:급여|충당금)/.test(raw) && /다른\s*과제[^,]{0,12}(?:몫|분)[^,]{0,12}부담/.test(raw)) out.push({
			rule: "INSURANCE_SOURCE", verdict: "확인 필요", article: "제6조 제3호",
			reason: "4대보험 기관부담금·퇴직급여충당금은 인건비계상률에 연동해 계상할 필요는 없지만, 실제 소요액을 넘지 않았음을 소명할 자료를 갖춰야 합니다. 다른 과제 몫까지 이 과제에서 부담하면 과다 계상이 될 수 있습니다.",
			todo: "과제별 실소요액 산출 자료를 갖추고 전문기관과 협의하세요.",
		});
		if (r.group === "인건비" && /(?:연구\s*연가|해외\s*파견)[^,]{0,12}(?:중|파견)/.test(raw) && lacksNo(/참여\s*(?:를\s*)?(?:입증|증빙)\s*(?:자료\s*)?(?:있|갖)/) && /자료\s*없/.test(raw)) out.push({
			rule: "LABOR_INFO", verdict: "확인 필요", article: "제6조 제1호",
			reason: "파견 중 과제 수행을 따로 제한하지는 않지만, 파견 중에도 참여가 가능한지와 이를 입증할 수 있는지를 따져 인건비를 쓰는 것이 바람직합니다.",
			todo: "파견 기간의 과제 참여를 보여 줄 자료(업무 기록 등)를 갖추세요.",
		});
		if (r.group === "연구수당" && /기여도\s*평가\s*점수\s*같[^,]*,?\s*내부\s*근거로\s*차등|(?:해임|징계)/.test(raw)) out.push({
			rule: "ALLOWANCE_REGULAR", verdict: "확인 필요", article: "제26조 제5항",
			reason: "연구수당은 참여연구자 전부를 대상으로 한 기여도 평가 등 합리적 기준을 마련해 그 기준대로 줘야 합니다. 평가 점수가 같은데 차등 지급했거나 해임·징계된 사람에게 주는 것이 적정한지는 부처·전문기관이 판단합니다.",
			todo: "기여도 평가 기준과 평가 결과 자료를 갖추세요.",
		});
		if (r.group === "연구수당" && /공무직원|연구\s*지원\s*업무|홍보|행정\s*업무/.test(raw) && !/참여\s*연구자로\s*등록/.test(raw)) out.push({
			rule: "LABOR_UNREGISTERED", verdict: "확인 필요", article: "제11조",
			reason: "연구수당은 과제를 직접 수행하는 참여연구자에게 줍니다. 연구지원 업무를 하는 인력은 연구지원인력이며, 그 사람이 참여연구자인지는 전문기관에 확인해야 합니다.",
			todo: "참여연구자로 등록돼 있는지 확인하세요.",
		});
		if (/미지급\s*인건비[^,]{0,30}증액[^,]{0,10}통보/.test(raw)) out.push({
			rule: "UNPAID_LABOR", verdict: "확인 필요", article: "제26조 제3·4항",
			reason: "미지급인건비는 통보성 협약변경으로 늘릴 수 있습니다. 다만 실제 참여 정도를 반영해야 하며, 정산 때 총인건비계상률 등을 받아 참여 정도에 맞게 계상했는지 검토할 수 있습니다.",
			todo: "참여 정도(미지급인건비계상률) 산출 근거를 갖추세요.",
		});

		if (r.group === "학생인건비" && /국가\s*R&D\s*(?:가\s*)?아닌\s*(?:민간\s*)?과제\s*준비/.test(raw)) out.push({
			rule: "STUDENT_ACCOUNT", verdict: "확인 필요", article: "제91조 제8항",
			reason: "신규·후속 과제를 준비하는 학생연구자에게 통합관리계정에서 학생인건비를 줄 수 있다는 규정은 국가R&D 과제를 전제로 합니다. 국가R&D가 아닌 과제 준비라도 기존 국가R&D와 연관된 연구면 기관장 판단으로 인정할 수 있습니다.",
			todo: "준비 중인 과제가 기존 국가R&D와 연관되는지, 기관장 판단 근거가 있는지 확인하세요.",
		});
		if (r.group === "학생인건비" && /군사\s*훈련|훈련\s*소집|입영/.test(raw)) out.push({
			rule: "STUDENT_CONFIRM", verdict: "확인 필요", article: "제91조 제2항",
			reason: "혁신법은 훈련 기간 중 지급을 막지 않지만, 기관·소속 직장의 내부규정이나 병무 관련 외부 규정이 금지하는지 확인해야 합니다(일할 계산은 필요 없습니다).",
			todo: "기관 내부규정과 병무 관련 규정을 확인하세요.",
		});
		if (r.group === "학생인건비" && /학생인건비\s*계상률\s*0\s*%/.test(raw) && /(?:다른\s*과제|합)[^,]{0,20}(?:[1-9]\d?)\s*%/.test(raw) && !/100\s*%/.test(raw)) out.push({
			rule: "STUDENT_TOTAL", verdict: "확인 필요", article: "제40조 제1·5항",
			reason: "학생연구자에게 현금 학생인건비를 주라는 것은 의무가 아닌 권고입니다. 매뉴얼은 총 100% 미만이면 0% 참여를 원칙상 안 된다고 보며, 전문기관마다 달리 적용합니다.",
			todo: "전문기관에 0% 참여 허용 여부를 확인하세요.",
		});
		if (r.group === "인건비" && p.orgType !== "영리" && /영리\s*기관\s*대표/.test(raw) && /현금/.test(raw) && !/인정\s*(?:을\s*)?받/.test(raw)) out.push({
			rule: "LABOR_CASH", verdict: "확인 필요", article: cashArticle(p, 3),
			reason: "영리기관 대표도 외부 참여연구자로 참여할 수 있지만, 영리기관 소속 임직원의 인건비를 현금으로 계상하려면 중앙행정기관의 장의 인정이 있어야 합니다.",
			todo: "중앙행정기관(전문기관)의 현금 계상 인정이 있는지 확인하세요.",
		});
		if (r.group === "인건비" && p.orgType === "영리" && /신규\s*인력\s*대체/.test(raw) && /(?:다른\s*업무\s*하던|기존)\s*직원/.test(raw)) out.push({
			rule: "LABOR_PROFIT_CASH", verdict: "확인 필요", article: "제65조 제4항 제1호",
			reason: "공고일 전 6개월 안에 채용된 기존 직원을 나중에 신규인력 대체로 배정하는 것은 규정 취지에 맞지 않는 것으로 보입니다.",
			todo: "소관 부처·전문기관과 협의하세요.",
		});
		if (/퇴직\s*(?:급여|충당금)/.test(raw) && /1\s*년\s*이상\s*근속[^,]{0,10}(?:미확정|불확실|아직)/.test(raw)) out.push({
			rule: "INSURANCE_SOURCE", verdict: "확인 필요", article: "제6조 제3호",
			reason: "참여 기간 동안의 퇴직급여충당금은 과제별로 계상할 수 있습니다. 다만 근속이 1년 미만으로 끝나면 충당금을 반납해야 할 수 있습니다.",
			todo: "근속 1년 충족 여부를 전문기관에 문의하세요.",
		});
		if (r.group === "연구수당" && /단계[^,]{0,12}\d\s*개\s*연차/.test(raw) && /1\s*연차[^,]{0,10}전액/.test(raw)) out.push({
			rule: "ALLOWANCE_REGULAR", verdict: "확인 필요", article: "제26조 제7항 제2호",
			reason: "연구수당지급비율과 직접비사용비율의 비교(20%p 초과분 불인정)는 연차가 아니라 단계 단위로 적용합니다. 여러 연차를 합해 기준을 지키도록 관리해야 합니다.",
			todo: "단계 전체 기준으로 연구수당 지급비율을 계산하세요.",
		});
		if (/적용\s*제외\s*사업/.test(raw) && /제\s*9\s*~\s*18\s*조|혁신법\s*제3조/.test(raw)) out.push({
			rule: "SCOPE", verdict: "확인 필요", article: "혁신법 제3조 제1호",
			reason: "혁신법 제3조 제1호 사업은 제9~18조를 적용받지 않아 연구비 사용 기준(고시)의 적용 대상이 아닙니다. 국가계약법이나 소관 부처 자체 지침에 따라 관리합니다.",
			todo: "소관 부처의 관리 지침을 확인하세요.",
		});
		return out.length ? out : undefined;
	},
];

// ── 리뷰(gemini-neon)에서 나온 판정 구멍 ──
/** 규칙 심각도 — 클수록 중대하다. 한 줄에 불인정이 여럿일 때 '먼저 할 일'로 올릴 대표 사유를 고르는 데 쓴다. 없는 규칙은 0. */
export const RULE_WEIGHT: Record<string, number> = {
	NO_END: 50, STUDENT_ZERO: 55,
	LABOR_CLAWBACK: 100, STUDENT_ACCOUNT: 95, DUAL_PAY: 90, DUPLICATE: 90, UNPAID_LABOR: 85, STUDENT_CONFIRM: 85, STUDENT_RETRO: 85,
	RATE_SINGLE: 80, RATE_OVER: 80, RATE_SUM: 80, STUDENT_TOTAL: 80, LABOR_SALARY_CAP: 75, LABOR_CASH: 75, LABOR_PROFIT_CASH: 75, LABOR_SUPPORT: 75, SUPPORT_SPLIT: 75, INSURANCE_SOURCE: 70,
	LABOR_UNREGISTERED: 70, LABOR_MONTH: 70, STUDENT_GRAD: 70, STUDENT_STATUS: 70, STUDENT_ORG: 60, STUDENT_MIN: 60, STUDENT_MIN10: 60, STUDENT_INSURANCE: 60,
	ALLOWANCE_70: 65, ALLOWANCE_20: 60, ALLOWANCE_REGULAR: 65, ALLOWANCE_CARRY: 60, ALLOWANCE_UP: 60, ALLOWANCE_SOLE: 55,
	ALCOHOL: 60, PERSONAL: 58, VAT: 55, INTERNAL_TX: 55, UNRELATED: 55, TUITION: 55, STIPEND: 55, TRAINING_REFUND: 55, FOREIGN_INVITE: 55, EXPERT_INTERNAL: 55,
	TRIP_DAY_MEAL: 50, TRIP_MEAL: 50, MEETING_MEAL: 50, WEEKDAY_LUNCH: 50, OVERTIME_MEAL: 45, TRIP_NONPARTICIPANT: 45, TRIP_DOCS: 45, TRAVEL_RULE: 45, DISPATCH: 45,
	SW_DEADLINE: 45, SW_TERM: 45, EQUIP_DEADLINE: 45, EQUIP_LARGE: 45, EQUIP_INTERNAL_LABOR: 45, PERIOD: 45, PERIOD_SPAN: 45, BEFORE_START: 45,
	INNOV_300: 40, INNOV_50: 40, INNOV_EXPERT: 40, INNOV_NOT_YET: 40, INNOV_OVERSEAS: 40, INNOV_PAY: 40, INNOV_PILOT: 40, INNOV_PROFIT: 40,
	IP_FILING: 40, LAB_PERSONAL: 40, PROFIT_LABOFFICE: 40, LAB_COMFORT: 30, UNIT_PRICE: 35, SPLIT_PAY: 35, VOUCHER: 35,
	ALBA_UNREGISTERED: 40, TAXI_HOME: 35, BUSINESS_CLASS: 30, RELATED_PARTY: 30, COMMON_UTILITY: 30,
	PAYMENT: 20, FOREIGN_CURRENCY: 15, NO_EVIDENCE: 10, DATE_GUESSED: 5, NO_DATE: 5, SCOPE: 5, INDIRECT: 5, UNCLASSIFIED: 5, LABOR_INFO: 5, MEAL_UNKNOWN: 5,
};

const reviewRules: Rule[] = [
	// 12/9 Gemini 재평가(docs/reviews/gemini-neon-review-2.md §5)에서 나온 누락
	// 제26조 제1항: 연구수당은 수정인건비의 20% 범위
	(r) => {
		if (r.group !== "연구수당") return undefined;
		const m = /수정\s*인건비\s*(?:의|대비)?\s*(\d{1,3}(?:\.\d+)?)\s*%/.exec(r.raw);
		return m && Number(m[1]) > 20 ? {
			rule: "ALLOWANCE_20", verdict: "불인정", article: "제26조 제1항",
			reason: `연구수당은 수정인건비의 20% 범위에서만 계상할 수 있습니다. 적어 준 비율은 ${m[1]}%입니다.`,
			todo: "수정인건비의 20% 이내로 계상액을 줄이세요.",
		} : undefined;
	},
	// 제26조 제6항: 참여연구자 2명 이상이면 한 사람에게 계상액의 70% 초과 지급 금지
	(r) => {
		if (r.group !== "연구수당") return undefined;
		const share = /(\d{1,3})\s*%\s*(?:배분|지급|몫)|(?:배분|지급)[^\d,]{0,6}(\d{1,3})\s*%/.exec(r.raw);
		const pct = share ? Number(share[1] ?? share[2]) : undefined;
		const many = /(?:참여\s*(?:연구자|연구원)|연구원|인원)[^\d,]{0,6}(\d+)\s*명/.exec(r.raw) ?? /(\d+)\s*명\s*중/.exec(r.raw);
		if (pct === undefined || pct <= 70 || !many || Number(many[1]) < 2 || /단독|1\s*명\s*(?:과제|수행)/.test(r.raw)) return undefined;
		return {
			rule: "ALLOWANCE_70", verdict: "불인정", article: "제26조 제6항",
			reason: `참여연구자가 2명 이상이면 한 사람에게 연구수당 계상액의 70%를 넘겨 줄 수 없습니다. 이 건은 ${many[1]}명 중 한 사람에게 ${pct}%입니다.`,
			todo: "한 사람 몫을 계상액의 70% 이하로 다시 나누세요.",
		};
	},
	// 제26조 제5항: 기여도 평가 등 합리적 기준에 따라 지급
	(r) => r.group === "연구수당" && /기여도\s*평가\s*(?:없이|없음|안\s*하|하지\s*않|미실시)|평가\s*없이|균등\s*배분/.test(r.raw) ? {
		rule: "ALLOWANCE_REGULAR", verdict: "확인 필요", article: "제26조 제5항",
		reason: "연구수당은 참여연구자 전부를 대상으로 한 기여도 평가 등 합리적인 기준을 마련해 그 기준에 따라 줘야 합니다. 평가 없이 나눴다면 그 기준이 있는지부터 봐야 합니다.",
		todo: "기관의 연구수당 지급 기준과 기여도 평가 결과를 갖추세요.",
	} : undefined,
	(r) => r.group === "연구수당" && /인건비\s*(?:집행\s*액|집행|계상\s*액)?\s*0\s*원|인건비\s*(?:없이|없음)/.test(r.raw) ? {
		rule: "ALLOWANCE_20", verdict: "확인 필요", article: "제26조 제1항",
		reason: "연구수당은 수정인건비(인건비·학생인건비 등의 합)의 20% 범위에서 계상합니다. 인건비가 0원이면 계상 기준이 되는 수정인건비가 있는지부터 확인해야 합니다.",
		todo: "현물 인건비·학생인건비를 포함한 수정인건비 산출 내역을 확인하세요.",
	} : undefined,
	// 제21조 제1항: 직접비는 과제 수행에 필요한 금액만 — 동반 가족 비용, 개인 휴가 연장분
	(r) => r.category === "출장비" && /배우자|가족|자녀|부모/.test(r.raw) && /동반|함께|같이|포함/.test(r.raw) ? {
		rule: "TRIP_PERSONAL", verdict: "확인 필요", article: "제21조 제1항",
		reason: "직접비는 과제 수행에 필요한 금액만 계상합니다. 동반한 가족 몫(항공권·숙박 등)은 연구개발비로 쓸 수 없습니다.",
		todo: "가족 몫을 빼고 참여연구자 본인 몫만 계상했는지 확인하세요. 섞여 결제됐다면 가족 몫은 자체 부담으로 돌리세요.",
	} : undefined,
	(r) => r.category === "출장비" && /(?:개인|사적)\s*(?:휴가|여행|일정)|휴가[^,]{0,8}연장|연장\s*체류/.test(r.raw) ? {
		rule: "TRIP_PERSONAL", verdict: "불인정", article: "제21조 제1항",
		reason: "출장 일정에 개인 휴가를 덧붙인 기간의 숙박·체재 비용은 과제 수행에 필요한 금액이 아니어서 연구개발비로 쓸 수 없습니다.",
		todo: "휴가 연장분은 자체 부담으로 돌리고, 출장 명령 기간 안의 비용만 계상하세요.",
	} : undefined,
	// 제66조 제1항: 영리기관이 이미 보유한 연구시설·장비는 현물로(구입가 20% 내) 계상
	(r, p) => p.orgType === "영리" && /(?:자사|자체|기존|회사)\s*(?:보유|소유)/.test(r.raw) && /장비|시설|기기/.test(r.raw) && /임차료|사용료|임대료|렌탈/.test(r.raw) ? {
		rule: "PROFIT_OWN_EQUIP", verdict: "확인 필요", article: "제66조 제1항",
		reason: "영리기관이 과제 시작 전부터 보유했거나 자체재원으로 구입한 연구시설·장비는 구입가의 20% 안에서 현물로 계상해야 합니다. 자기 장비에 현금 임차료를 내는 방식은 맞지 않을 수 있습니다.",
		todo: "현물 계상(구입가 20% 이내, 구입 완료일이 과제 시작일 5년 이내) 요건으로 다시 계상하세요.",
	} : undefined,
	// 제22조 제5항: 간편결제는 연구비카드 연동인지 확인
	(r) => r.payment === "간편결제" ? {
		rule: "PAYMENT", verdict: "확인 필요", article: "제22조 제5항",
		reason: "직접비는 연구비카드나 계좌이체로 써야 합니다. 제로페이·카카오페이 같은 간편결제는 연구비카드가 연결된 결제인지에 따라 달라집니다.",
		todo: "간편결제에 연결된 수단이 연구비카드인지 확인하고 매출전표를 갖추세요.",
	} : undefined,
	// 제48조 제5항 등: 한 줄의 인건비계상률(참여율) 자체가 상한을 넘을 때 — 총인건비계상률은 이보다 작을 수 없다
	(r, p) => {
		if ((r.group !== "인건비" && r.group !== "학생인건비") || r.rate === undefined || r.totalRate !== undefined) return undefined;
		const lim = rateLimit(r, p);
		if (!lim) {
			if (r.rate <= 100) return undefined;
			return {
				rule: "RATE_SINGLE", verdict: "확인 필요", article: "제48조 제5항, 제39조 제5항, 제65조 제7항",
				reason: `이 과제 하나의 계상률(참여율)이 ${r.rate}%입니다. 총인건비계상률은 이 과제 몫보다 작을 수 없고, 대학·영리·비영리는 월 100%를 넘지 않게 관리해야 합니다(정부출연은 연평균 130%까지).`,
				todo: "기관 유형(대학·정부출연·영리·기타비영리)을 적어 다시 넣으세요. 참여율이 100%를 넘으면 넘는 몫은 인정되지 않을 수 있습니다.",
			};
		}
		if (r.rate <= lim.limit) return undefined;
		return {
			rule: "RATE_SINGLE", verdict: lim.unit === "월" ? "불인정" : "확인 필요", article: lim.article,
			reason: `이 과제 하나의 계상률(참여율)이 ${r.rate}%로 ${lim.unit} 상한 ${lim.limit}%를 넘습니다. 총인건비계상률(다른 과제 몫을 더한 값)은 이보다 작을 수 없으므로 상한을 넘는 몫은 계상할 수 없습니다.`,
			todo: `넘는 ${Math.round((r.rate - lim.limit) * 10) / 10}%p 몫을 빼고 상한 안에서 다시 계상하세요.`,
		};
	},

	// 제10조 제8호: 연구인력 지원비는 교육·훈련, 학회·세미나 참가비, 야근(특근) 식대 — 귀가 교통비는 열거돼 있지 않다
	(r) => {
		if (!/택시|교통비|대리\s*운전|버스|지하철|귀가\s*비|차비/.test(r.raw) || !/귀가|퇴근|귀택/.test(r.raw) || /출장|파견/.test(r.raw)) return undefined;
		return {
			rule: "TAXI_HOME", verdict: "확인 필요", article: "제10조 제8호",
			reason: "연구인력 지원비의 용도는 '교육ㆍ훈련 비용, 학회ㆍ세미나 참가비 또는 야근(특근) 식대'입니다. 야근 뒤 귀가 택시비·교통비는 여기에 적혀 있지 않습니다.",
			todo: "단순 야근 귀가 교통비는 직접 근거가 없으니 기관 자체규정(야근 교통비 지급 규정)과 연구비 담당 부서를 확인하세요. 야근 식대는 따로 계상할 수 있습니다.",
		};
	},

	// 제7조 제1호·제10조 제11호: 과제 미참여 학생·사람의 알바·보조 수당
	(r) => {
		if (!/알바|아르바이트|보조\s*수당|보조\s*인력\s*수당/.test(r.raw) || r.group === "학생인건비" || r.group === "인건비") return undefined;
		if (!/미참여|참여\s*(?:안|않|하지)|비\s*참여|학부\s*연구생|학부생|대학원생|학생/.test(r.raw)) return undefined;
		return {
			rule: "ALBA_UNREGISTERED", verdict: "확인 필요", article: "제7조 제1호, 제10조 제11호",
			reason: "과제에 참여하지 않는 학생에게 알바비를 주려면 두 길 중 하나여야 합니다. 학생연구자로 참여연구자 등록과 연구참여확약을 하고 학생인건비(제7조 제1호)로 주거나, 단순 업무라면 '일용직 … 활용비'(제10조 제11호)로 계상해야 합니다. 연구재료비로는 줄 수 없습니다.",
			todo: "어느 쪽인지 정하세요. 학생인건비면 등록·확약일 이후 몫만, 일용직이면 근로계약·근무 기록과 과제와의 직접 관련성을 남기세요.",
		};
	},

	// 제25조 제14항 제6호: 출장비 중 식비가 포함된 출장일의 참여연구자 식대
	(r) => {
		if (r.category === "연구인력 지원비" || !(r.isMeal || /식대|식사|저녁|점심|조식|중식|석식/.test(r.raw))) return undefined;
		if (!(/일비/.test(r.raw) || /출장\s*(?:중|일)/.test(r.raw))) return undefined;
		if (/외부\s*(?:인|인사|전문가|손님|심사|자문)/.test(r.raw) && !/연구원|참여\s*연구자/.test(r.raw)) return undefined;
		if (r.category === "출장비" && /출장비에\s*식비(?:가)?\s*포함/.test(r.raw) && !/일비|숙박/.test(r.raw)) return undefined; // 기존 TRIP_DAY_MEAL(불인정)
		const explicit = /출장비에\s*식비(?:가)?\s*포함|식비\s*포함/.test(r.raw);
		return {
			rule: "TRIP_DAY_MEAL", verdict: explicit ? "불인정" : "확인 필요", article: "제25조 제14항 제6호",
			reason: explicit ? "출장비에 식비가 포함된 출장일의 참여연구자 식대는 계상할 수 없습니다. 같은 끼니를 두 번 계상하게 됩니다." : "'출장비 중 식비가 포함된 출장일의 참여연구자 및 연구근접지원인력의 식대'는 계상할 수 없습니다. 출장 중 일비를 받는다면 그 안에 식비가 들어 있는지에 따라 식대를 따로 쓰면 중복 계상이 됩니다.",
			todo: "자체 여비규정이 일비·식비를 따로 두는지, 이 끼니가 출장비 식비에서 빠졌는지 확인하세요. 참여연구자만 참석한 식사는 회의비로도 쓸 수 없습니다(제25조 제4항).",
		};
	},

	// 제25조 제6항·제10조 제4호: 출장비는 참여연구자·연구근접지원인력 기준
	(r) => {
		if (r.category !== "출장비" || !/미\s*참여\s*(?:연구원|연구자|학생|인력|자)|비\s*참여\s*(?:연구원|연구자|학생|인력|자)|참여\s*(?:하지\s*)?(?:안|않)\s*(?:는|은)\s*(?:연구원|연구자|학생|사람)|과제\s*참여\s*안/.test(r.raw)) return undefined;
		return {
			rule: "TRIP_NONPARTICIPANT", verdict: "확인 필요", article: "제25조 제6항, 제10조 제4호",
			reason: "출장비는 '연구개발과제 수행을 위한 국내외 출장 비용'(제10조 제4호)이고 여비 계상 기준은 참여연구자·연구근접지원인력을 기준으로 정해져 있습니다(제25조 제6항). 과제에 참여하지 않는 사람의 출장 여비는 과제 수행과의 관련성이 문제가 됩니다.",
			todo: "그 사람이 참여연구자로 등록돼 있는지(등록 전이면 등록일 이후 출장인지), 아니면 과제 수행에 직접 필요한 출장이었는지 확인하세요. 학회 참가비 성격이면 제25조 제14항 제1호도 보세요.",
		};
	},

	// 제26조 제6항: 연구수당 한 사람 70% 상한 — 단독 100% 배분
	(r) => {
		if (r.group !== "연구수당") return undefined;
		if (/단독\s*(?:과제|참여)|참여\s*연구자(?:가|는)?\s*(?:1|한)\s*명|1\s*인\s*과제|혼자\s*(?:참여|수행)/.test(r.raw)) return undefined;
		if (!/(?:단독|혼자|한\s*(?:사람|명)|1\s*명|연구책임자\s*(?:에게|만))[^,)]{0,12}(?:100\s*%|전액|몰아)|100\s*%\s*(?:를\s*)?(?:단독|몰아)/.test(r.raw)) return undefined;
		if (r.allowanceBase && r.amount && r.amount > Math.floor(r.allowanceBase * 0.7)) return undefined; // ALLOWANCE_70이 이미 본다
		return {
			rule: "ALLOWANCE_SOLE", verdict: "확인 필요", article: "제26조 제6항",
			reason: "'참여연구자가 2명 이상인 경우에 한 명의 참여연구자에게 해당 연구개발과제의 연구수당 계상액의 70퍼센트를 초과하여 연구수당을 지급하여서는 아니 된다.' 한 사람에게 100%를 줬다면 참여연구자가 한 명뿐일 때만 가능합니다.",
			todo: "그 과제(단계)에 참여연구자가 2명 이상이었는지 확인하세요. 한 명뿐이면 '참여연구자 1명'이라고 적어 다시 넣으세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-04-14) '2인이상 참여연구원의 연구수당 계상액 70퍼센트 초과 지급 불가의 경우 단계기간 여부'",
		};
	},

	// 제25조 제6항 제2호: 출장비 계상 기준(자체규정 또는 공무원 여비 규정) — 비즈니스석
	(r) => {
		if (r.category !== "출장비" || !/비즈니스\s*(?:석|클래스)|일등석|퍼스트\s*클래스|business\s*class|first\s*class/i.test(r.raw)) return undefined;
		return {
			rule: "BUSINESS_CLASS", verdict: "확인 필요", article: "제25조 제6항 제2호",
			reason: "출장비는 연구개발기관의 자체규정 또는 「공무원 여비 규정」 중 선택해 계상합니다. 고시에는 좌석 등급 기준이 없고, 그 규정이 정한 항공 좌석 등급(직급별)을 넘으면 넘는 몫은 계상할 수 없습니다.",
			todo: "기관 여비규정(또는 공무원 여비 규정)에서 이 출장자 직급이 비즈니스석 대상인지, 상위 등급 차액을 자비로 처리했는지 확인하세요. 국외 출장계획서·결과보고서도 필요합니다(제25조 제8항).",
		};
	},

	// 고시에 특수관계인 거래를 따로 막는 조항은 없다 — 제21조 제1항(과제 수행에 필요한 금액)과 기관 자체규정으로 본다
	(r) => {
		if (!/(?:배우자|부인|아내|남편|가족|친인척|친족|형제|자매|자녀|아들|딸|부모)\s*(?:명의|소유|운영|가족\s*회사|이\s*대표|가\s*대표|의?\s*(?:회사|업체|업))|(?:배우자|가족|친인척)\s*(?:명의\s*)?(?:회사|업체)/.test(r.raw) || /무관|관계\s*없/.test(r.raw)) return undefined;
		return {
			rule: "RELATED_PARTY", verdict: "확인 필요", article: "제21조 제1항",
			reason: "연구책임자·참여연구자의 가족이 운영하는 업체와의 거래는 고시에 따로 금지하는 조항은 없지만, 직접비는 '해당 연구개발과제 수행에 필요한 금액'만 계상할 수 있고 기관 자체규정(이해충돌·수의계약 제한)과 전문기관 점검에서 문제가 됩니다.",
			todo: "기관 자체규정(이해충돌 방지·계약 규정)에 따른 계약 절차(경쟁 입찰·견적 비교)와 가격의 적정성을 증빙으로 남기고, 연구비 담당 부서·전문기관에 확인하세요.",
		};
	},

	// 제21조 제2항 · 제10조 제11호: 기관 공통 공공요금은 간접비 성격
	(r) => {
		if (r.indirect || !/전기\s*요금|전기료|수도\s*요금|수도료|가스\s*요금|가스료|난방비|관리비|공공\s*요금/.test(r.raw) || !/공통|공용|기관\s*(?:전체|공통)|사무실|건물\s*전체|연구실\s*전체|학과|본부/.test(r.raw)) return undefined;
		if (/과제\s*전용|전용\s*(?:계량기|연구실)|별도\s*계량기/.test(r.raw)) return undefined;
		return {
			rule: "COMMON_UTILITY", verdict: "확인 필요", article: "제21조 제2항, 제10조 제11호",
			reason: "여러 연구개발과제에 공통으로 드는 비용은 간접비로 계상합니다(제21조 제2항). 직접비의 공공요금은 '연구개발과제와 직접 관련있는' 경우(제10조 제11호)만 가능합니다. 기관·사무실 공통 전기요금 등은 이 요건에 맞기 어렵습니다.",
			todo: "과제 전용 장비·연구실 계량기 등으로 이 과제 몫을 따로 가를 수 있는지 확인하세요. 아니면 간접비(연구지원비)로 처리하세요.",
		};
	},

	// 제71조: 줄에 '과제 시작일(YYYY-MM-DD) 이전'이라고 적었는데 과제 정보에는 시작일이 없을 때
	(r, p) => {
		if (p.startDate || !r.date) return undefined;
		const m = /시작일\s*\(?\s*(\d{4}-\d{2}-\d{2})\s*\)?\s*(?:이전|전|보다\s*앞)/.exec(r.raw);
		if (!m || r.date >= m[1]) return undefined;
		return {
			rule: "BEFORE_START", verdict: "확인 필요", article: "제71조",
			reason: `과제 시작일(${m[1]}) 이전 지출입니다. 연구개발비의 사용일은 과제 계정에서 돈이 나간 날입니다. 협약·지급이 늦어진 경우에만 중앙행정기관의 장이 인정할 수 있습니다.`,
			todo: "협약 체결·연구개발비 지급이 늦어진 사정이 있으면 기관 자체재원 사용 인정(제71조 제2항) 절차를 확인하세요. 아니면 이 과제로 계상할 수 없습니다.",
		};
	},
];

const rules: Rule[] = [
	// 범위 밖: 보안수당·위탁·국제공동·연구개발부담비
	(r) => r.group === "범위 밖" ? {
		rule: "SCOPE", verdict: "확인 필요", article: "제11조의2·제12조·제13조·제14조",
		reason: "보안수당·위탁연구개발비·국제공동연구개발비·연구개발부담비는 이 점검의 판정 범위 밖입니다.",
		todo: "기관 연구비 담당 부서에 확인하세요.",
	} : undefined,

	// 비목을 알 수 없음
	(r) => !r.category && !r.alcohol && !r.indirect ? {
		rule: "UNCLASSIFIED", verdict: "확인 필요", article: "제5조·제9조·제10조",
		reason: "적요만으로 비목(용도)을 알 수 없습니다.",
		todo: "'[회의비]'처럼 비목을 적어 다시 넣으면 판정합니다.",
	} : undefined,

	// 날짜를 읽지 못함 → 기간 규칙을 볼 수 없다
	(r) => !r.date ? {
		rule: "NO_DATE", verdict: "확인 필요", article: "제22조 제4항",
		reason: "날짜를 읽지 못했습니다. 종료일 전 사용·계약 기한 같은 기간 규칙을 볼 수 없습니다.",
		todo: "'2026-11-20'처럼 연·월·일을 적어 다시 넣으세요.",
	} : undefined,

	// 연도를 추정한 날짜 · 종료일을 넘는 사용 기간 · 외화 금액
	(r, p) => {
		const out: Finding[] = [];
		if (r.dateGuessed) out.push({ rule: "DATE_GUESSED", verdict: "확인 필요", article: "제22조 제4항", reason: `연도 없이 적은 날짜를 과제 기간으로 ${r.date}로 추정했습니다. 다른 해라면 기간 판정이 달라집니다.`, todo: "연도를 적어 다시 넣으세요." });
		if (r.spanEnd && p.endDate && r.spanEnd > p.endDate) out.push({ rule: "PERIOD_SPAN", verdict: "확인 필요", article: "제22조 제4항", reason: `사용 기간(~${r.spanEnd})이 과제 종료일(${p.endDate})을 넘습니다. 종료일 뒤 기간 몫은 계상할 수 없습니다.`, todo: "종료일 뒤 몫을 나눠 빼세요." });
		if (r.foreignOnly) out.push({ rule: "FOREIGN_CURRENCY", verdict: "확인 필요", article: "제22조 제2항", reason: "외화로만 적혀 있어 원화 금액을 알 수 없습니다. 실제 결제된 원화 금액(카드 매출전표)으로 계상합니다.", todo: "원화 결제 금액을 적어 다시 넣으세요." });
		if (/상품권|기프티콘|기프트\s*카드|모바일\s*쿠폰/.test(r.pos)) out.push({ rule: "VOUCHER", verdict: "확인 필요", article: "제22조 제2항", reason: "상품권 같은 현금성 물품은 누구에게 왜 줬는지(지급 대장·수령 확인)가 기관 자체규정에 맞아야 합니다.", todo: "지급 대상·사유·수령 확인 자료를 갖추세요." });
		return out;
	},

	// 영수증·증빙 분실
	(r) => /영수증\s*(?:을\s*)?(?:분실|잃어|없음|없어|못\s*받)|증빙\s*(?:을\s*)?(?:분실|없음|없어)/.test(r.raw) ? {
		rule: "NO_EVIDENCE", verdict: "확인 필요", article: "제22조 제2항",
		reason: "연구개발비 사용을 입증할 증명자료를 갖춰야 합니다. 영수증이 없으면 카드 매출전표·계좌이체 확인증·거래명세서 같은 대체 증빙이 있어야 합니다.",
		todo: "카드사·거래처에서 매출전표나 거래명세서를 다시 받으세요.",
	} : undefined,

	// 제25조 제14항 제4호: 학위과정 비용(등록금·수업료)은 어느 비목으로도
	(r) => /등록금|수업료/.test(r.pos) && !isLabor(r) ? {
		rule: "TUITION", verdict: "불인정", article: "제25조 제14항 제4호",
		reason: "참여연구자의 학위과정에 필요한 비용(등록금·수업료)은 연구개발비로 계상할 수 없습니다.",
	} : undefined,

	// 사용용도에 없는 장학금
	(r) => r.category === "장학금" ? {
		rule: "STIPEND", verdict: "불인정", article: "제5조~제17조의2, 제15조의2 제2호",
		reason: "연구개발비 사용용도에 장학금은 없습니다. 학생연구자에게 주는 우수학생장학금·근로장학금은 인력지원비로도 쓸 수 없습니다.",
		todo: "학생연구자에게 주는 돈이면 학생인건비(연구참여확약)로 지급해야 합니다.",
	} : undefined,

	// 제21조 제1항: 과제 수행과 상관없는 개인·사적 비용. 확실한 것(담배·경조사비·주차위반 과태료·안마의자·마사지·네일·미용실·헬스장 이용권)만 불인정,
	// 연구 자료·대상일 수 있는 것(벌금·과태료·자녀·안마기·헬스장)은 확인 필요. 앞이 한글이면 다른 낱말의 일부로 보고 건너뛴다(천안마트·썸네일·다자녀·점안마취제). 간접비 줄은 직접비 조항이라 건너뛴다.
	(r) => {
		if (isLabor(r) || r.indirect) return undefined;
		if (/(?<![가-힣])(?:담배(?!\s*(?:연기|독성|흡입))|조의금|부의금|축의금|경조사비?|경조비|안마의자|마사지|네일\s*아트|네일샵|미용실|주차\s*위반\s*과태료|자녀\s*(?:학원|학비|교육비|양육비|용돈|등록금)|헬스장\s*(?:회원권|이용권|이용료))/.test(r.pos) && !/표준\s*담배|연구\s*(?:대상|자료)/.test(r.pos)) return {
			rule: "PERSONAL", verdict: "불인정", article: "제21조 제1항",
			reason: "직접비는 해당 연구개발과제 수행에 필요한 금액만 계상할 수 있습니다. 담배·경조사비·벌과금·안마·미용 같은 개인·사적 비용은 연구개발과제 수행에 필요한 비용이 아닙니다.",
			todo: "연구개발과 직접 관련이 있는 비용이라면 그 관련성을 적어 다시 넣으세요. 개인 비용이면 자체재원으로 처리하세요.",
		};
		if (/(?<![가-힣])(?:과태료|범칙금|벌금|속도\s*위반|주차\s*위반|자녀|안마(?=의자|기|방|시술|사|샵|\s|$)|헬스장)/.test(r.pos)) return {
			rule: "PERSONAL", verdict: "확인 필요", article: "제21조 제1항",
			reason: "벌과금·자녀 관련 비용·안마·헬스장처럼 개인·사적 비용으로 보일 수 있는 낱말이 있습니다. 연구개발과제 수행에 필요한 비용(연구 자료·실험 대상·장소 등)이면 쓸 수 있지만, 개인 비용이면 쓸 수 없습니다.",
			todo: "연구개발과 직접 관련이 있다면 그 관련성(예: '법학 연구 분석 자료')을 적어 다시 넣으세요. 개인 비용이면 자체재원으로 처리하세요.",
		};
		return undefined;
	},

	// 제21조 제4항 제2호: 주류 등 유흥성 비용
	(r) => r.alcohol ? {
		rule: "ALCOHOL", verdict: "불인정", article: "제21조 제4항 제2호",
		reason: "주류 등 유흥성 비용은 연구개발비로 계상할 수 없습니다. 식사에 술이 섞였다면 술값만이 아니라 그 식비 전액을 불인정하는 것이 타당하다는 공식 해석이 있습니다.",
		todo: "그 결제 전액을 자체재원으로 처리하세요. 불인정 범위는 정산하는 전문기관에 확인하세요.",
		ref: "IRIS 조문해석 공식 답변(질의 2024-05-30) '회의비 및 야근식대 관련 문의사항'",
	} : undefined,

	// 제21조 제4항 제1호: 환급받을 수 있는 부가가치세 — '부가세 포함'이라고 적힌 줄만 판정한다(나머지는 증빙 칸에서 안내)
	(r, p) => {
		const raw = r.raw;
		if (!r.amount || /면세|매출\s*세액/.test(raw)) return undefined;
		if (isLabor(r) && /부가\s*(?:가치)?\s*세|VAT|세금\s*계산서/i.test(raw)) return {
			rule: "VAT", verdict: "불인정", article: "제6조, 제21조 제4항 제1호",
			reason: "인건비는 참여연구자 개인에게 주는 급여라 세금계산서·부가가치세가 붙을 수 없습니다. 회사 계좌로 부가세를 얹어 준 것은 인건비로 볼 수 없습니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2024-10-24) '타기관(영리기업) 지급 외부인건비 부가세 가능 여부'",
		};
		const included = /(?:부가\s*(?:가치)?\s*세|VAT)\s*(?:[\d,.]+\s*(?:만|천)?\s*원?)?\s*(?:포함|포함됨|포함된)|포함[^,]{0,6}(?:부가\s*(?:가치)?\s*세|VAT)|VAT\s*incl/i.test(raw)
			|| (/공급\s*가액/.test(raw) && /(?:부가세|부가가치세|VAT)\s*[:：]?\s*[\d,]/i.test(raw));
		const taxable = p.orgType === "영리" || /과세\s*(?:과제|사업)|환급\s*(?:받는|대상)/.test(raw);
		if (!included || !taxable || /환급\s*(?:받지|안|불가|대상\s*아)/.test(raw)) return undefined;
		const vat = /(?:부가\s*(?:가치)?\s*세|VAT)\s*(\d[\d,]*(?:\.\d+)?\s*(?:억|천만|백만|십만|만|천)?\s*원?)/i.exec(raw);
		const amt = vat ? (parseAmount(vat[1]) ?? Math.floor(r.amount / 11)) : Math.floor(r.amount / 11);
		return {
			rule: "VAT", verdict: "불인정", article: "제21조 제4항 제1호", amount: amt,
			reason: `환급받을 수 있는 부가가치세는 실제로 환급받지 않았어도 계상할 수 없습니다. 이 건의 부가세 ${won(amt)}은 연구개발비에서 빼야 합니다.`,
			todo: "공급가액만 연구개발비로 쓰세요. 면세 사업이거나 환급 대상이 아니면 그 사실을 적어 다시 넣으세요.",
		};
	},

	// 제22조 제5항: 법인 명의 카드는 '연구비카드를 발급받기 전'에 쓴 것만 연구비카드로 본다 → 발급 전 결제인지 확인
	(r) => r.payment === "법인카드" && !r.indirect ? {
		rule: "PAYMENT", verdict: "확인 필요", article: "제22조 제5항",
		reason: "직접비는 연구비카드나 계좌이체로 써야 합니다. 법인 명의 카드는 '연구비카드를 발급받기 전'에 쓴 것만 연구비카드를 쓴 것으로 봅니다.",
		todo: "이 결제가 연구비카드 발급 전인지 확인하세요. 발급 뒤라면 연구비카드나 계좌이체로 썼어야 하므로 증빙과 사유를 갖춰 전문기관에 확인하세요.",
	} : undefined,

	// 제22조 제5항: 연구비카드·계좌이체만(직접비). 출장비 개인카드는 기관 자체규정이 있으면 예외로 인정된다.
	(r) => {
		if (r.payment !== "현금" && r.payment !== "개인카드") return undefined;
		if (r.category === "출장비" && r.payment === "개인카드") return /자체\s*규정/.test(r.raw) && !/규정\s*(?:이\s*)?없/.test(r.raw) ? undefined : {
			rule: "PAYMENT", verdict: "확인 필요", article: "제22조 제5항",
			reason: "출장비는 기관이 자체규정에 개인카드 사용 절차를 둔 경우 예외적으로 개인카드 사용이 인정됩니다.",
			todo: "기관 자체규정에 출장 개인카드 사용 근거가 있는지 확인하세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2024-07-08) '출장 시 개인카드 및 법인카드 결제 관련 문의'",
		};
		// 시행령 제24조 제2항 단서: 연구개발비카드 사용이나 계좌이체가 불가능한 경우(해외 업체 현금 송금 등)는 현금을 쓸 수 있다 → 사유가 적혀 있으면 불인정이 아니라 소명 확인
		if (r.payment === "현금" && /카드\s*(?:사용|결제)?\s*(?:이\s*|가\s*)?(?:불가|안\s*됨|안\s*돼|못\s*(?:써|씀|쓰))|카드를\s*(?:쓸|사용할)\s*수\s*없/.test(r.pos)) return {
			rule: "PAYMENT", verdict: "확인 필요", article: "제22조 제5항, 시행령 제24조 제2항",
			reason: "연구비카드 사용이나 계좌이체가 불가능한 경우에는 현금 등으로 지출할 수 있는 예외가 있습니다(예: 해외 업체에 현금 송금). 불가능했던 사유를 소명해야 합니다.",
			todo: "카드·계좌이체를 쓸 수 없었던 사유와 송금·결제 증빙(송금 영수증, 업체 안내)을 갖추세요.",
		};
		return {
		rule: "PAYMENT", verdict: "불인정", article: "제22조 제5항",
		reason: `직접비는 연구비카드(발급 전에는 법인 명의 카드) 또는 계좌이체로 써야 합니다. 이 건은 ${r.payment}입니다.`,
		todo: "외국 물품 수입처럼 카드·계좌이체를 쓸 수 없었던 경우에만 예외입니다. 그 사유를 소명 자료로 남기세요.",
		};
	},

	// 제22조 제4항: 연구개발기간 종료일 이전 사용
	(r, p) => {
		if (!p.endDate || !r.date || r.date <= p.endDate) return undefined;
		const text = r.raw;
		if (r.group === "연구수당") {
			if (!p.reportDate) return {
				rule: "PERIOD", verdict: "확인 필요", article: "제22조 제4항 제2호",
				reason: `과제 종료일(${p.endDate}) 뒤 지급이지만, 연구수당은 사용실적 보고일까지 줄 수 있습니다.`,
				todo: "사용실적 보고일을 적어 다시 넣으세요.",
			};
			return r.date <= p.reportDate
				? { rule: "PERIOD", verdict: "인정 가능", article: "제22조 제4항 제2호", reason: `연구수당은 사용실적 보고일(${p.reportDate})까지 줄 수 있습니다.` }
				: { rule: "PERIOD", verdict: "불인정", article: "제22조 제4항 제2호", reason: `연구수당은 사용실적 보고일(${p.reportDate})까지 줘야 합니다. 이 건은 ${r.date}입니다.` };
		}
		if (r.group === "인건비" && r.indirect && /퇴직\s*정산금/.test(text)) return {
			rule: "PERIOD", verdict: "인정 가능", article: "제6조 제3호",
			reason: "참여기간 4대보험 기관부담금은 직접비 인건비가 원칙이지만, 퇴직정산금처럼 과제기간 안에 산출하기 어려워 직접비로 쓰지 못한 금액은 간접비(기관공통경비)나 기관 자체 재원으로 부담합니다.",
		};
		if (r.group === "인건비" && !r.indirect && /퇴직\s*(?:급여\s*)?충당금/.test(text) && /참여\s*(?:기간\s*)?분|참여\s*기간\s*중/.test(text)) return {
			rule: "PERIOD", verdict: p.reportDate && r.date <= p.reportDate ? "인정 가능" : "확인 필요", article: "제22조 제4항 제3호",
			reason: "참여 기간 중 퇴직금 지급 요건이 충족됐으면 지출원인행위가 끝난 것으로 볼 수 있어, 과제 종료 뒤에도 사용실적 보고일까지 참여기간분 퇴직급여충당금을 적립할 수 있습니다. 인건비계상률 0% 과제는 불가합니다.",
			todo: p.reportDate ? undefined : "사용실적 보고일을 적어 다시 넣으세요.",
		};
		if ((r.group === "인건비" || r.group === "학생인건비") && r.payMonth) {
			if (r.payMonth > p.endDate.slice(0, 7)) return undefined; // LABOR_MONTH가 판정
			return {
				rule: "PERIOD", verdict: "확인 필요", article: "제22조 제4항 제3호",
				reason: `과제기간 안(${r.payMonth}) 몫을 종료일(${p.endDate}) 뒤에 준 것입니다. 종료일 이전에 지출원인행위를 한 금액은 사용실적 보고일까지 쓸 수 있습니다.`,
				todo: p.reportDate ? (r.date <= p.reportDate ? `보고일(${p.reportDate}) 이전입니다. 급여 지급일 규정·근무 기간을 증빙으로 남기세요.` : `보고일(${p.reportDate})도 지났습니다.`) : "사용실적 보고일 이전인지 확인하세요.",
			};
		}
		if (/발간|보고서\s*(?:인쇄|제본|출력)|평가|정산\s*수수료|공공요금|전기요금|제세공과금|세금|공과금|시험\s*분석\s*결과서/.test(text)) return {
			rule: "PERIOD", verdict: "확인 필요", article: "제22조 제4항 제1호",
			reason: `과제 종료일(${p.endDate}) 뒤 지출이지만, 보고서 발간·평가·정산 수수료·공공요금·제세공과금은 사용실적 보고일까지 쓸 수 있습니다.`,
			todo: p.reportDate ? (r.date <= p.reportDate ? `보고일(${p.reportDate}) 이전이라 인정될 수 있습니다.` : `보고일(${p.reportDate})도 지났습니다.`) : "사용실적 보고일을 확인하세요.",
		};
		if (/논문\s*게재료|게재료|APC|저술|출판/.test(text)) return {
			rule: "PERIOD", verdict: "확인 필요", article: "제22조 제4항 제4호",
			reason: `논문게재료·저술출판 비용은 중앙행정기관의 장이 인정하면 종료일부터 2년 뒤까지 쓸 수 있습니다.`,
			todo: "종료일로부터 2년 안에 연구비통합관리시스템에 실제 사용금액을 입력해야 합니다(제80조 제3항).",
		};
		if (r.invoiceDate && r.invoiceDate > p.endDate) return {
			rule: "PERIOD", verdict: "확인 필요", article: "제22조 제4항 제3호",
			reason: `세금계산서 작성일(${r.invoiceDate})이 종료일 뒤입니다. 작성일은 용역 제공 완료 시기를 뜻하므로 과제기간 안에 목적을 마치지 않은 것으로 볼 여지가 있습니다.`,
			todo: "용역이 과제기간 안에 끝났다는 자료를 갖추고 전문기관에 확인하세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-02-03) '연구개발기간 종료일이후 사용 가능한 비용'",
		};
		const cause = [r.contractDate, r.actionDate].filter((d): d is string => !!d && d <= p.endDate!).sort()[0];
		if (cause || (r.category === "소프트웨어 활용비" && /후불|사용분/.test(text))) return {
			rule: "PERIOD", verdict: "인정 가능", article: "제22조 제4항 제3호",
			reason: cause
				? `지급은 종료일 뒤지만 지출원인행위(계약·내부결재·완료)가 ${cause}로 종료일 이전이라 사용실적 보고일까지 쓸 수 있습니다.`
				: "연구개발기간 중 사용한 소프트웨어의 후불 사용액은 사용실적 보고일까지 낼 수 있습니다.",
			todo: "계약서·내부결재·완료 확인 자료로 날짜를 증명하세요.",
		};
		return {
			rule: "PERIOD", verdict: "불인정", article: "제22조 제4항",
			reason: `연구개발비는 과제 종료일(${p.endDate}) 이전에 써야 합니다. 이 건은 ${r.date}입니다.`,
			todo: isLabor(r) ? "과제기간 안 근무 몫이면 '12월분'처럼 몇 월분인지 적어 다시 넣으세요." : "종료일 이전에 계약(지출원인행위)했다면 계약일을 적어 다시 넣으세요.",
		};
	},

	// 제71조: 연구개발기간 시작 전
	(r, p) => p.startDate && r.date && r.date < p.startDate ? {
		rule: "BEFORE_START", verdict: "확인 필요", article: "제71조",
		reason: `과제 시작일(${p.startDate}) 이전 지출입니다. 연구개발비의 사용일은 과제 계정에서 돈이 나간 날입니다. 협약·지급이 늦어진 경우에만 중앙행정기관의 장이 인정할 수 있습니다.`,
		todo: "과제 기간 안에 실제로 쓴 사실(예: 학회 참가)을 입증할 수 있으면 사용일 조정을 전문기관과 협의하세요.",
		ref: "IRIS 조문해석 공식 답변(질의 2025-05-20) '학회 참가 등록비 결제시점에 관한 문의'",
	} : undefined,

	// 제25조 제9항·제11항: 소프트웨어·정액제 클라우드 사용계약 기한(종료 2개월 전)
	(r, p) => {
		const sw = r.category === "소프트웨어 활용비";
		const cloud = r.category === "클라우드컴퓨팅서비스 활용비";
		if (!(sw || (cloud && /정액|구독|연간|약정|월정액/.test(r.raw))) || !p.endDate || r.indirect) return undefined;
		const basis = r.contractDate ?? r.date;
		if (!basis || /후불/.test(r.raw)) return undefined;
		const limit = minusMonths(p.endDate, 2);
		if (basis <= limit) {
			const over = r.contractEnd && r.contractEnd > p.endDate;
			const perpetual = /영구/.test(r.raw) && /(?:월|연)\s*단위|구독/.test(r.raw);
			if (!over && !perpetual) return undefined;
			const proven = /최소\s*(?:계약\s*)?단위/.test(r.raw) && /소명|자료|증빙/.test(r.raw) && !/(?:월|연)\s*단위\s*(?:계약|구독)?\s*도\s*(?:가능|있)/.test(r.raw);
			return {
				rule: "SW_TERM", verdict: proven ? "인정 가능" : "확인 필요", article: "제25조 제10항",
				reason: perpetual && !over
					? "더 짧은 계약 단위(월·연 구독)를 고를 수 있는데 영구 사용권을 샀습니다. 과제기간을 넘는 부분은 최소화해야 하고, 영구 구매가 더 합리적이면 그 사유를 소명해야 합니다."
					: `사용계약 기간(~${r.contractEnd})이 과제 종료일(${p.endDate})을 넘습니다. 그 기간이 '최소 계약 단위'임을 소명할 때만 계약금액 전부를 계상할 수 있습니다.`,
				todo: proven ? "최소 계약 단위 소명 자료를 증빙에 붙이세요." : "월 단위 등 더 짧은 계약을 고를 수 있었는지 확인하고, 아니면 최소 단위 소명 자료를 갖추세요.",
				ref: "IRIS 조문해석 공식 답변(질의 2024-10-14) '소프트웨어 연구개발기간을 초과한 사용 금액' · 2025-05-26 '연구활동비 사용기준 - 소프트웨어 활용비'",
			};
		}
		if (!r.contractDate) return {
			rule: "SW_DEADLINE", verdict: "확인 필요", article: cloud ? "제25조 제11항(제9항 준용)" : "제25조 제9항 제3호",
			reason: `${cloud ? "정액제 클라우드" : "소프트웨어"} 사용계약은 과제 종료일 2개월 전(${limit})까지 체결해야 합니다. 계약일이 적혀 있지 않습니다. 지출일 ${basis}만 보면 기한을 넘었지만, 그 전에 맺은 계약의 사용료를 이번에 낸 것이라면 기한 안일 수 있습니다.`,
			todo: `계약서에서 계약 날짜를 확인해 '계약일 2026-09-01'처럼 적어 다시 넣으세요. 계약일이 ${limit} 이전이면 인정 가능하고, 그 뒤면 불인정입니다. 단계로 나뉜 과제는 그 단계의 종료일이 기준이고, 법 제4조 사업이거나 재난 등으로 인정받은 경우는 기한이 다릅니다(제9항 제1·2호).`,
			ref: "IRIS 조문해석 공식 답변(질의 2025-06-24) '소프트웨어 사용계약기간 … 단계로 구분된 경우 연구개발기간 기준'",
		};
		return {
			rule: "SW_DEADLINE", verdict: "불인정", article: cloud ? "제25조 제11항(제9항 준용)" : "제25조 제9항 제3호",
			reason: `${cloud ? "정액제 클라우드" : "소프트웨어"} 사용계약은 과제 종료일 2개월 전(${limit})까지 체결해야 합니다. 계약일 ${basis}로 늦습니다.`,
			todo: `계약을 더 일찍 했다면 '계약 날짜'를 적어 다시 넣으세요. 단계로 나뉜 과제는 그 단계의 종료일이 기준입니다. 법 제4조 사업이거나 재난 등으로 인정받은 경우는 기한이 다릅니다(제9항 제1·2호).`,
			ref: "IRIS 조문해석 공식 답변(질의 2025-06-24) '소프트웨어 사용계약기간 … 단계로 구분된 경우 연구개발기간 기준'",
		};
	},

	// 과제 종료일을 모르면 '종료 2개월 전' 기한(소프트웨어·정액 클라우드·장비)을 판정할 수 없다 → 통과로 두지 않는다
	(r, p) => {
		if (p.endDate || r.indirect) return undefined;
		const sw = r.category === "소프트웨어 활용비" || (r.category === "클라우드컴퓨팅서비스 활용비" && /정액|구독|연간|약정|월정액/.test(r.raw));
		const equip = r.category === "연구시설·장비비" && !/유지\s*보수|수리|교체\s*부품|사용료|이용료/.test(r.raw);
		if (!sw && !equip) return undefined;
		return {
			rule: "NO_END", verdict: "확인 필요", article: sw ? "제25조 제9항" : "제23조 제6항 제4호",
			reason: `${sw ? "소프트웨어·정액제 클라우드 사용계약" : "연구시설·장비 구입·설치"}은 과제 종료일 2개월 전까지 마쳐야 합니다. 과제 종료일을 몰라 이 기한을 판정하지 못했습니다.`,
			todo: "첫 줄에 '과제 종료 2026-12-31, 대학'처럼 과제 종료일과 기관 유형을 적어 다시 넣으세요.",
		};
	},

	// 제23조 제6항 제4호: 연구시설·장비 구입·설치 완료 기한(종료 2개월 전)
	(r, p) => {
		if (r.category !== "연구시설·장비비" || !p.endDate || r.indirect) return undefined;
		if (/유지\s*보수|수리|교체\s*부품|이미\s*(?:과제에\s*)?(?:쓰|사용)/.test(r.raw)) return undefined;
		if (/사용료|이용료/.test(r.raw) && !/임차\s*계약|구입|구매/.test(r.raw)) return undefined;
		const basis = r.installDate ?? r.date;
		if (!basis) return undefined;
		const limit = minusMonths(p.endDate, 2);
		if (basis <= limit) return undefined;
		if (/감염병|재난|재해/.test(r.raw)) return {
			rule: "EQUIP_DEADLINE", verdict: "확인 필요", article: "제23조 제6항",
			reason: `도입 기한(${limit})을 넘었습니다. 감염병·재난으로 늦어진 경우 따로 정한 기준이 있지만 그 사유를 입증하고 전문기관이 인정해야 합니다.`,
		};
		return {
			rule: "EQUIP_DEADLINE", verdict: "불인정", article: "제23조 제6항 제4호",
			reason: `연구시설·장비는 과제 종료일 2개월 전(${limit})까지 구입·설치를 마쳐야 계상할 수 있습니다. ${r.installDate ? "설치일" : "설치일이 없어 지출일"} ${basis}로 늦습니다.`,
			todo: "장비 구축이 주목적인 과제 등으로 인정받았다면 기한이 다릅니다(제6항 제1~3호).",
		};
	},

	// 제23조 제3·4항, 제73조 제1항 제5호 가·나목: 3천만 원(부가세·부대비용 포함) 이상 장비의 사전승인
	(r) => {
		if (r.category !== "연구시설·장비비" || !r.amount || r.indirect) return undefined;
		const size = Math.max(r.amount, r.sharedTotal ?? 0, r.planAmount ?? 0);
		if (size < 30_000_000) return undefined;
		const raw = r.raw;
		const approved = /(?:사전\s*)?승인\s*(?:을\s*)?(?:받음|받았|받은|완료)/.test(raw) && !/승인\s*(?:을\s*)?(?:받지|안\s*받|없|미)/.test(raw);
		const notApproved = /승인\s*(?:을\s*)?(?:받지|안\s*받|없|미)/.test(raw);
		const inPlan = /계획(?:서)?(?:에|상)?\s*(?:있던|있는|반영|포함)|계획된/.test(raw) && !/계획(?:서)?에\s*(?:없|미반영)/.test(raw);
		const notInPlan = /계획(?:서)?에\s*(?:없|미반영)|계획\s*외/.test(raw);
		const itemChange = /대신\s*다른\s*품목|품목\s*(?:을\s*)?(?:바꿔|변경)|다른\s*품목/.test(raw);
		const change = r.planAmount ? Math.abs(r.amount - r.planAmount) / r.planAmount : 0;
		const big = size >= 100_000_000 ? " 1억 원 이상이면 「국가연구개발 시설·장비의 관리 등에 관한 표준지침」의 심의 절차도 따라야 합니다." : "";
		if (approved) return undefined;
		const needs = notInPlan ? "원래계획에 없던 3천만 원 이상 장비를 새로 사거나 빌리는 것(가목)"
			: itemChange ? "원래계획에 반영된 3천만 원 이상 장비를 다른 품목으로 바꾸는 것(나목)"
			: change > 0.2 ? `원래계획 금액(${won(r.planAmount!)})에서 ${Math.round(change * 100)}% 증감한 것(나목, 20% 이내만 예외)`
			: "";
		if (needs) return {
			rule: "EQUIP_LARGE", verdict: notApproved ? "불인정" : "확인 필요", article: "제73조 제1항 제5호",
			reason: `${needs}은 중앙행정기관의 장의 사전 승인 대상입니다.${r.sharedTotal ? ` 3천만 원은 이 과제 몫이 아니라 전체 구축(구입·임차) 비용 ${won(r.sharedTotal)}으로 판단합니다.` : ""}${big}`,
			todo: notApproved ? "사전 승인 없이 산 장비는 인정받기 어렵습니다. 전문기관과 바로 상의하세요." : "사전 승인 문서가 있는지 확인하세요.",
		};
		if (inPlan) return undefined;
		return {
			rule: "EQUIP_LARGE", verdict: "확인 필요", article: size >= 100_000_000 ? "제23조 제3항·제4항, 제73조 제1항 제5호" : "제23조 제4항, 제73조 제1항 제5호",
			reason: `3천만 원 이상 장비는 ZEUS에서 공동활용 가능 장비를 먼저 확인해야 하고, 원래 계획에 없던 장비면 중앙행정기관의 장의 사전 승인이 필요합니다.${big}`,
			todo: "연구개발계획서에 반영된 장비인지(또는 사전 승인 문서) 적어 다시 넣으세요.",
		};
	},

	// 제25조 제4항 · 제25조의2 제6항: 참여연구자만 참석한 회의의 식비
	(r) => {
		if (r.category !== "회의비" || !r.isMeal) return undefined;
		if (r.participantsOnly === true) {
			if (r.viaInnovation && r.date && r.date >= INNOVATION_EFFECTIVE) return {
				rule: "MEETING_MEAL", verdict: "인정 가능", article: "제25조의2 제6항",
				reason: "참여연구자만 참석한 회의 식비는 회의비로는 안 되지만, 연구혁신비로는 쓸 수 있습니다.",
			};
			return {
				rule: "MEETING_MEAL", verdict: "불인정", article: "제25조 제4항",
				reason: "해당 과제의 참여연구자만 참석한 회의에는 회의비 중 식비를 계상할 수 없습니다. 참여연구자는 그 연차에 과제에 참여한 모든 연구자를 말합니다. 같은 소속이라도 그 연차 과제에 참여하지 않은 사람이 함께했다면 식비를 쓸 수 있습니다.",
				ref: "IRIS 조문해석 공식 답변(질의 2026-05-27) '연구혁신비 및 회의비 문의'(혁신법 매뉴얼 '26.7 p.237 Q14 인용)",
				todo: r.date && r.date >= INNOVATION_EFFECTIVE ? "연구혁신비가 편성돼 있다면 연구혁신비로 바꿔 쓸 수 있습니다(제25조의2 제6항)." : "외부 참석자가 있었다면 참석자 명단과 함께 다시 넣으세요.",
			};
		}
		if (r.participantsOnly === undefined) return {
			rule: "MEETING_MEAL", verdict: "확인 필요", article: "제25조 제4항",
			reason: "회의 식비는 참여연구자만 참석했다면 회의비로 쓸 수 없습니다(회의장 임차료는 내부 인원만이어도 됩니다). 참석자 구성이 적혀 있지 않습니다.",
			todo: "'외부 2명 포함', '과제 미참여자 포함' 또는 '참여연구자만'을 적어 다시 넣으세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-06-20) '회의비(회의장 임차료) 집행 관련'",
		};
		return undefined;
	},

	// 제25조 제14항 제6호: 평일 점심 식대(연구인력 지원비)
	(r) => {
		if (r.category !== "연구인력 지원비" || !r.isMeal) return undefined;
		const holiday = (r.date && FIXED_HOLIDAYS.has(r.date.slice(5))) || /공휴일|휴일|연휴|한글날|추석|설날|설\s*연휴|광복절|개천절|성탄절|크리스마스|어린이날|현충일|삼일절|대체\s*공휴일|선거일/.test(r.raw);
		if (r.mealTime === "점심" && holiday) return { rule: "WEEKDAY_LUNCH", verdict: "확인 필요", article: "제25조 제14항 제6호", reason: "평일 점심 식대는 안 되지만 공휴일이면 해당하지 않습니다. 공휴일 근무와 과제 수행을 입증할 자료가 필요합니다.", todo: "그날 근무·과제 수행 기록을 남기세요." };
		if (r.mealTime === "점심" && r.weekday !== undefined && r.weekday >= 1 && r.weekday <= 5) return {
			rule: "WEEKDAY_LUNCH", verdict: "불인정", article: "제25조 제14항 제6호",
			reason: `평일(${dayName(r.weekday)}요일) 점심 식대는 연구인력 지원비로 계상할 수 없습니다.`,
			todo: "공휴일이었다면 그 사실을 적어 두세요. 회의를 겸했다면 회의비로, 외부 참석자와 함께 다시 넣으세요.",
		};
		if (r.mealTime === "저녁" && /확인\s*서류\s*(?:가\s*)?(?:없|미)|초과\s*근무(?:가|는)?\s*(?:아니|아님|없)/.test(r.raw)) return {
			rule: "OVERTIME_MEAL", verdict: "불인정", article: "제10조 제8호",
			reason: "야근(특근) 식대는 초과근무내역 확인서류를 증빙으로 내야 합니다. 초과근무가 아니거나 서류가 없으면 쓸 수 없습니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-07-22) '야근/특근 식대 사용을 위한 초과근무내역 확인서류'",
		};
		if (r.mealTime === "저녁") return {
			rule: "OVERTIME_MEAL", verdict: "인정 가능", article: "제10조 제8호",
			reason: "연구개발과제 수행을 위한 야근(특근) 식대는 연구인력 지원비로 쓸 수 있습니다.",
			todo: "초과근무내역 확인서류가 증빙으로 필요합니다. 1인 한도·인정 시간은 기관 자체규정을 따릅니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-07-22) '야근/특근 식대 사용을 위한 초과근무내역 확인서류'",
		};
		if (r.mealTime === undefined) return {
			rule: "MEAL_UNKNOWN", verdict: "확인 필요", article: "제25조 제14항 제6호",
			reason: "식대가 점심인지 야근 식대인지 적혀 있지 않습니다. 평일 점심 식대는 계상할 수 없고, 야근 식대는 쓸 수 있습니다.",
			todo: "'점심' 또는 '야근'을 적어 다시 넣으세요.",
		};
		return undefined;
	},

	// 제25조 제14항 제2·4호: 종신 학회비·학위과정 비용
	(r) => r.category === "연구인력 지원비" && /종신|평생\s*회원|평생\s*회비|학위\s*과정\s*(?:비용|등록)/.test(r.pos) ? {
		rule: "STAFF_EXCLUDED", verdict: "불인정", article: /종신|평생/.test(r.pos) ? "제25조 제14항 제2호" : "제25조 제14항 제4호",
		reason: /종신|평생/.test(r.pos) ? "참여연구자의 종신 학회비는 연구인력 지원비로 계상할 수 없습니다." : "참여연구자의 학위과정에 필요한 비용은 연구인력 지원비로 계상할 수 없습니다.",
	} : undefined,

	// 제21조 제4항 제5호 · 제50조 제1항 · 제41조 제1항(제58조): 내부자에게 준 전문가 활용비
	(r, p) => {
		const paidToPerson = r.category === "그 밖의 비용" && /사례비|일용직|답례|수당/.test(r.raw);
		if (paidToPerson && /참여\s*(?:연구자|연구원)/.test(r.raw) && r.recipientInternal) return {
			rule: "EXPERT_INTERNAL", verdict: "불인정", article: "제21조 제4항 제5호",
			reason: "그 과제의 참여연구자에게 주는 사례비·일용직 활용비는 연구개발기관 내부에서 생기는 비용이라 계상할 수 없습니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2023-06-15) '연구활동비 일용직 활용비 지급 관련 문의'",
		};
		if (r.category !== "외부 전문기술 활용비" || !/자문|강사|원고|전문가/.test(r.raw)) return undefined;
		if (/참여\s*(?:연구자|연구원)/.test(r.raw) && r.recipientInternal) return {
			rule: "EXPERT_INTERNAL", verdict: "불인정", article: "제21조 제4항 제5호",
			reason: "그 과제의 참여연구자에게는 기관 유형과 상관없이 전문가 활용비(자문료·강사료·원고료)를 계상할 수 없습니다. 참여연구자가 속한 영리기관의 다른 직원도 마찬가지입니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-11-04) '국가연구개발혁신법 매뉴얼_연구활동비(전문가활용비) 해석 문의'",
		};
		const art = p.orgType === "대학" ? "제50조 제1항" : p.orgType === "영리" ? "제21조 제4항 제5호(혁신법 매뉴얼)" : "제41조 제1항(기타비영리는 제58조)";
		const who = p.orgType === "대학" ? "참여연구자와 같은 연구실" : p.orgType === "영리" ? "참여연구자와 같은 기관(회사)" : "참여연구자와 같은 최소단위 부서";
		if (!p.orgType) return r.recipientInternal === true ? {
			rule: "EXPERT_INTERNAL", verdict: "확인 필요", article: "제21조 제4항 제5호, 제41조·제50조",
			reason: "같은 기관 사람에게 준 전문가 활용비는 기관 유형에 따라 막힙니다(대학: 같은 연구실, 출연연·기타비영리: 같은 부서, 영리: 같은 회사).",
			todo: "기관 유형(대학·출연연·영리)을 적어 다시 넣으세요.",
		} : undefined;
		if (r.recipientInternal === true) return {
			rule: "EXPERT_INTERNAL", verdict: "불인정", article: art,
			reason: `${who} 사람에게는 전문가 활용비(자문료·강사료·원고료)를 계상할 수 없습니다.`,
			ref: p.orgType === "영리" ? "IRIS 조문해석 공식 답변(질의 2025-03-24) '전문가 활용비 지급 및 최소단위 부서 문의'" : p.orgType === "기타비영리" ? "IRIS 조문해석 공식 답변(질의 2025-06-30) '전문가 활용비 집행 관련 여부 확인 요청'" : undefined,
		};
		if (p.orgType === "대학" && /같은\s*학과|동일\s*학과|같은\s*과\s/.test(r.raw)) return {
			rule: "EXPERT_INTERNAL", verdict: "확인 필요", article: art,
			reason: "같은 학과 사람입니다. 참여연구자와 같은 연구실이거나 그 과제의 참여연구자이면 전문가 활용비를 계상할 수 없습니다.",
			todo: "받는 사람이 참여연구자와 다른 연구실이고 과제에 참여하지 않았는지 확인하세요.",
		};
		if (r.recipientInternal === undefined) return {
			rule: "EXPERT_INTERNAL", verdict: "확인 필요", article: art,
			reason: `받는 사람이 참여연구자이거나 ${who} 사람이면 전문가 활용비를 계상할 수 없습니다. 받는 사람이 적혀 있지 않습니다.`,
			todo: "'외부 전문가' 또는 소속을 적어 다시 넣으세요.",
		};
		return undefined;
	},

	// 제25조의2 · 제10조의2 · 부칙: 연구혁신비
	(r, p) => {
		if (!r.viaInnovation) return undefined;
		const out: Finding[] = [];
		const caseNote = " 건은 참여연구자별 카드매출전표·세금계산서 한 장 기준이고, 성격이 같은 거래를 나눠 결제해도 한 건으로 봅니다.";
		if (p.orgType === "영리") out.push({
			rule: "INNOV_PROFIT", verdict: "불인정", article: "혁신법 시행령 [별표 2] 비고 2의3",
			reason: "연구혁신비는 영리기관에는 적용하지 않습니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2026-05-21) '연구혁신비 계상 시 현물 포함여부 및 적용기관 확인'",
		});
		if (r.date && r.date < INNOVATION_EFFECTIVE) out.push({
			rule: "INNOV_NOT_YET", verdict: "불인정", article: "부칙(제2026-38호) 제1조",
			reason: `연구혁신비 규정은 ${INNOVATION_EFFECTIVE}부터 시행됩니다. 이 건은 ${r.date}입니다.`,
		});
		if (r.overseas) out.push({ rule: "INNOV_OVERSEAS", verdict: "불인정", article: "제25조의2 제3항 제4호", reason: "국외에서 쓰는 비용은 연구혁신비로 계상할 수 없습니다." });
		if (/인건비|급여|수당|사례비|인센티브/.test(r.raw)) out.push({ rule: "INNOV_PAY", verdict: "불인정", article: "제25조의2 제3항 제3호", reason: "인건비이거나 인건비 성격의 비용은 연구혁신비로 계상할 수 없습니다." });
		if (r.category === "외부 전문기술 활용비") out.push({ rule: "INNOV_EXPERT", verdict: "불인정", article: "제10조의2", reason: "외부 전문기술 활용비는 연구혁신비의 사용용도에서 빠져 있습니다." });
		if (r.amount && r.group === "연구재료비" && r.amount > 3_000_000) out.push({ rule: "INNOV_300", verdict: "불인정", article: "제25조의2 제3항 제1호", reason: `연구재료비 용도로는 건별 300만 원을 넘으면 연구혁신비로 계상할 수 없습니다(이 건 ${won(r.amount)}).${caseNote}`, ref: "IRIS 조문해석 공식 답변(질의 2026-05-19) '연구혁신비 공통 사용기준 관련 질의드립니다.'" });
		if (r.amount && r.group === "연구활동비" && r.amount > 500_000) out.push({ rule: "INNOV_50", verdict: "불인정", article: "제25조의2 제3항 제2호", reason: `연구활동비 용도로는 건별 50만 원을 넘으면 연구혁신비로 계상할 수 없습니다(이 건 ${won(r.amount)}).${caseNote}`, ref: "IRIS 조문해석 공식 답변(질의 2026-05-19) '연구혁신비 공통 사용기준 관련 질의드립니다.'" });
		if (!out.length && r.date && r.date < "2027-01-01") out.push({
			rule: "INNOV_PILOT", verdict: "확인 필요", article: "제25조의2",
			reason: "건별 한도 안입니다. 다만 2026년에는 시범 적용 사업만 연구혁신비를 계상할 수 있고, 2027년부터 비영리기관 과제를 중심으로 전면 계상됩니다.",
			todo: "이 과제가 시범 적용 대상인지 소관 전문기관 안내를 확인하세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2026-07-07) '연구혁신비 적용 관련'(혁신법 매뉴얼 '26.7 p.252 Q5 인용)",
		});
		if (!out.length) out.push({
			rule: "INNOV_OK", verdict: "인정 가능", article: "제25조의2",
			reason: "연구혁신비 한도(건별 300만 원/50만 원, 국외·인건비성 제외) 안입니다.",
			todo: "연구비통합관리시스템에 사용목적과 거래내역을 입력하면 증명자료를 갖춘 것으로 볼 수 있습니다(제25조의2 제5항). 과제 전체 한도(재료비+활동비의 10%, 연차 평균 5천만 원)는 따로 확인하세요.",
		});
		return out;
	},

	// 제21조 제1항: 과제와 관련 없는 비용 · 제21조 제4항 제3호: 중복 계상
	(r) => {
		const raw = r.raw;
		if (/다른\s*(?:국가\s*R&D\s*)?과제에(?:도|서도)?\s*(?:이미\s*)?(?:정산|계상|사용|청구)|이중\s*(?:정산|계상)|중복\s*(?:정산|계상)|같은\s*영수증/.test(r.pos)) return {
			rule: "DUPLICATE", verdict: "불인정", article: "제21조 제4항 제3호",
			reason: "같은 비용을 두 번 이상(다른 과제와 겹쳐, 현금·현물로, 직접비·간접비로) 계상할 수 없습니다.",
		};
		if (/과제(?:와|와는|에)?\s*(?:관련(?:이)?\s*없|무관|직접\s*관련(?:이)?\s*없)|과제\s*외\s*(?:용도|목적)|관련\s*없는\s*분야/.test(raw) && !/무관하지\s*않|관련\s*있/.test(raw)) return {
			rule: "UNRELATED", verdict: "불인정", article: r.category === "연구인력 지원비" ? "제25조 제14항 제3호" : "제21조 제1항",
			reason: "직접비는 해당 연구개발과제 수행에 필요한 금액만 계상할 수 있습니다. 과제와 관련 없는 비용은 쓸 수 없습니다.",
		};
		return undefined;
	},

	// 제25조 제8항: 국외 출장 계획서·결과보고서
	(r) => r.category === "출장비" && r.overseas && /결과\s*보고서\s*(?:가\s*|는\s*)?(?:없|미제출|미작성|안\s*냄|작성\s*안)|출장\s*계획서\s*(?:가\s*|는\s*)?(?:없|미)/.test(r.raw) ? {
		rule: "TRIP_DOCS", verdict: "불인정", article: "제25조 제8항",
		reason: "국외 출장비는 쓰기 전에 출장계획서를, 쓴 뒤에 출장결과보고서를 갖춰야 합니다.",
	} : undefined,

	// 제25조 제14항 제5·6호: 환급 가능한 교육비, 출장일 식대
	(r) => {
		if (r.category === "출장비" && r.isMeal && /출장비에\s*식비(?:가)?\s*포함/.test(r.raw) && !/일비|숙박/.test(r.raw)) return {
			rule: "TRIP_DAY_MEAL", verdict: "불인정", article: "제25조 제14항 제6호, 제25조 제7항",
			reason: "출장비에 식비가 이미 들어 있는 출장일의 식대를 따로 쓰면 같은 끼니를 두 번 계상하게 됩니다.",
		};
		if (r.category !== "연구인력 지원비") return undefined;
		if (/고용\s*보험[^,]{0,12}환급|환급\s*(?:가능|대상)/.test(r.raw) && !/환급\s*(?:대상\s*)?(?:아님|아닌|불가)/.test(r.raw)) return {
			rule: "TRAINING_REFUND", verdict: "불인정", article: "제25조 제14항 제5호",
			reason: "고용보험법 등에 따라 환급받을 수 있는 교육비는 기관 사정으로 환급 신청을 못 했어도 연구인력 지원비로 계상할 수 없습니다.",
		};
		if (r.isMeal && /출장비에\s*식비(?:가)?\s*포함|출장일|출장\s*중/.test(r.raw)) return {
			rule: "TRIP_DAY_MEAL", verdict: "불인정", article: "제25조 제14항 제6호",
			reason: "출장비에 식비가 포함된 출장일의 식대는 연구인력 지원비로 계상할 수 없습니다.",
		};
		return undefined;
	},

	// 제25조 제15항: 해외연구자 유치 지원비(6개월 이상 국내 거주 + 중앙행정기관 인정)
	(r) => {
		if (!/해외\s*연구자\s*유치|유치\s*지원비/.test(r.raw)) return undefined;
		const months = /(\d+)\s*개월/.exec(r.raw);
		if (months && Number(months[1]) < 6) return {
			rule: "FOREIGN_INVITE", verdict: "불인정", article: "제25조 제15항 제1호",
			reason: `해외연구자 유치 지원비는 대상자가 과제(단계) 기간 중 6개월 이상 국내에 거주하며 참여해야 합니다. 이 건은 ${months[1]}개월입니다.`,
		};
		if (/인정\s*(?:을\s*)?(?:받지|없|안\s*받|미)/.test(r.raw)) return { rule: "FOREIGN_INVITE", verdict: "불인정", article: "제25조 제15항", reason: "해외연구자 유치 지원비는 중앙행정기관의 장의 인정을 받은 경우에만 계상할 수 있습니다." };
		return undefined;
	},

	// 제10조 제7호 · 제68조 제4항: 연구실운영비로 쓸 수 없는 것(인건비성 선물·영리기관 소모성 비용)
	(r, p) => {
		if (r.category !== "연구실운영비" || r.indirect) return undefined;
		if (/상품권|선물|명절|격려금|회식|경조/.test(r.raw)) return {
			rule: "LAB_PERSONAL", verdict: "불인정", article: "제10조 제7호",
			reason: "연구실운영비는 사무용 기기·사무용품·연구실 운영 소모품·냉난방·청결 유지 비용입니다. 구성원 선물·상품권 같은 인건비성 비용은 쓸 수 없습니다.",
			ref: "혁신법 매뉴얼 '26.7 p.227",
		};
		if (p.orgType === "영리" && /커피|생수|음료|다과|탕비|간식|소모품|소모성/.test(r.raw)) return {
			rule: "PROFIT_LABOFFICE", verdict: "불인정", article: "제68조 제4항",
			reason: "영리기관은 연구실운영비 중 연구실 운영에 필요한 소모성 비용을 계상할 수 없습니다.",
		};
		return undefined;
	},

	// 제10조 제1호: 지식재산권 출원·등록·유지 비용은 직접비가 아니라 간접비(성과활용지원비)
	(r) => !r.indirect && /특허\s*(?:출원|등록|유지)|출원\s*(?:비용|수수료|료)|등록\s*(?:비용|료)|연차료|변리사/.test(r.raw) && !/조사|분석|전략/.test(r.raw) ? {
		rule: "IP_FILING", verdict: "불인정", article: "제10조 제1호",
		reason: "직접비의 지식재산 창출 활동비는 특허 정보 조사·분석, 특허 확보 전략 수립 같은 비용입니다. 지식재산권 출원·등록·유지 비용은 간접비(성과활용지원비)로 써야 합니다.",
		ref: "혁신법 매뉴얼 '26.7 p.236 Q9",
	} : undefined,

	// 제25조 제7항: 출장 중 제공된 식사(기내식은 '25.4 매뉴얼 개정부터)
	(r) => {
		if (r.category !== "출장비") return undefined;
		const raw = r.raw;
		const inflight = /기내식/.test(raw);
		if (!(inflight || /(?:식사|점심|저녁|중식|석식|조식|만찬|오찬)[^,]{0,12}(?:제공|대접|주최\s*측)|식대\s*제공|조식\s*포함|회의비로\s*결제/.test(raw))) return undefined;
		const notDeducted = /(?:차감|공제)\s*(?:하지\s*)?(?:안|않|없)|빼지\s*않|차감\s*안/.test(raw);
		if (!notDeducted && /차감|공제|뺌|빼고/.test(raw)) return undefined;
		const tripStart = (/출발\s*(\d{4}-\d{2}-\d{2})/.exec(raw)?.[1]) ?? r.date;
		if (inflight && tripStart && tripStart < "2025-04-14") return undefined; // 기내식 차감은 2025-04-14 배포 매뉴얼부터
		const split = !inflight || /식비\s*(?:가\s*|를\s*)?(?:따로\s*)?구분|식비\s*1\s*일|식비\s*\d/.test(raw);
		if (notDeducted && split) return {
			rule: "TRIP_MEAL", verdict: "불인정", article: "제25조 제7항",
			reason: inflight ? "자체 여비규정이 일비 안에 식비를 따로 두면, 항공료에 든 기내식만큼 식비를 빼고 계상해야 합니다." : "출장지에서 식사를 제공받았거나 그 끼니를 따로 결제했다면 그만큼 출장비에서 빼고 계상해야 합니다.",
			ref: inflight ? "IRIS 조문해석 공식 답변(질의 2025-04-22) '출장비 중 식비 차감 관련 질의'" : undefined,
		};
		return {
			rule: "TRIP_MEAL", verdict: "확인 필요", article: "제25조 제7항",
			reason: "출장 중 식사를 제공받았다면(기내식 포함) 그만큼 출장비에서 빼고 계상해야 합니다.",
			todo: "식비를 뺐는지, 자체 여비규정이 일비 안에 식비를 따로 두는지 적어 다시 넣으세요.",
		};
	},

	// 제25조 제6항: 공무원(군위탁생 포함)은 공무원 여비 규정, 파견·전보·주거 지원비는 중앙행정기관 인정
	(r) => {
		if (r.category !== "출장비") return undefined;
		const raw = r.raw;
		if (/파견|전보|주거/.test(raw)) {
			if (/인정\s*(?:을\s*)?(?:받음|받았|받은)/.test(raw) && !/받지/.test(raw)) return undefined;
			return {
				rule: "DISPATCH", verdict: /인정\s*(?:을\s*)?(?:받지|없|안\s*받|미)/.test(raw) ? "불인정" : "확인 필요", article: "제25조 제6항",
				reason: "과제 수행을 위한 파견·전보 인력의 파견·전보·주거 지원 비용은 중앙행정기관의 장(출연연 기본사업은 기관장)의 인정을 받아야 출장비로 계상할 수 있습니다.",
				ref: "IRIS 조문해석 공식 답변(질의 2023-02-16) '혁신법 181페이지 파견 관련 비용을 연구활동비(출장비)로 계상할 수 있는 지 문의드립니다.'",
			};
		}
		if (/군\s*위탁|공무원/.test(raw) && /자체\s*(?:여비\s*)?규정/.test(raw) && !/공무원\s*여비\s*규정\s*(?:적용|에\s*따라|으로)/.test(raw)) return {
			rule: "TRAVEL_RULE", verdict: "불인정", article: "제25조 제6항",
			reason: "공무원(군위탁생 포함)인 참여연구자의 출장비는 공무원 여비 규정에 따라 계상해야 합니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2024-03-14) '군위탁생 여비 규정 적용 기준'",
		};
		return undefined;
	},

	// 제21조 제3항: 자체규정 단가 — 국가R&D 단가가 그 밖의 사업 단가보다 높으면 안 된다
	(r) => {
		if (!r.otherUnit) return undefined;
		const national = r.unitPrice ?? (r.amount && r.attendees ? Math.round(r.amount / r.attendees) : undefined);
		if (!national || national <= r.otherUnit) return undefined;
		return {
			rule: "UNIT_PRICE", verdict: "불인정", article: "제21조 제3항",
			amount: r.amount ? Math.min(r.amount, Math.round((national - r.otherUnit) * (r.attendees ?? Math.max(1, Math.round(r.amount / national))))) : undefined,
			reason: `자체규정으로 정한 금액은 국가연구개발사업에 적용하는 금액이 그 밖의 사업보다 높아서는 안 됩니다. 이 건 단가 ${won(national)}이 그 밖의 사업 단가 ${won(r.otherUnit)}보다 높습니다.`,
			todo: "그 밖의 사업 단가를 넘는 부분은 연구개발비로 쓸 수 없습니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2024-12-19) '회의비 기준 단가' · 2024-12-12 '강사(자문)료 지급기준'",
		};
	},

	// 제21조 제4항 제5호: 연구개발기관 내부 · 한 과제를 수행하는 기관 사이의 비용
	(r) => {
		if (isLabor(r) || (r.category === "회의비" && r.isMeal) || r.indirect) return undefined;
		const raw = r.raw;
		const consortium = /(?:공동|위탁|주관)\s*(?:연구\s*)?(?:개발\s*)?기관|참여\s*기관/.test(raw) && /용역|자문|분석|업체|직원|연구원|대금|에게|사용료|임차/.test(raw);
		if (/같은\s*법인|동일\s*법인|계열\s*(?:회사|사)|대표자가\s*같은|최대\s*주주가\s*같은/.test(raw) && !(/인정\s*(?:을\s*)?(?:받음|받았|받은)/.test(raw) && !/받지/.test(raw))) return {
			rule: "INTERNAL_TX", verdict: "불인정", article: /계열|대표자|최대\s*주주/.test(raw) ? "제21조 제4항 제6호" : "제21조 제4항 제5호",
			reason: /계열|대표자|최대\s*주주/.test(raw) ? "법인이 나뉘어 있어도 인적·물적 구분이 분명하지 않은 계열사 사이의 비용은 계상할 수 없습니다." : "같은 법인 안(다른 사업장 포함)의 거래는 내부거래라 계상할 수 없습니다. 단독 판매처 등으로 중앙행정기관의 장이 인정한 경우만 예외입니다.",
			ref: "혁신법 매뉴얼 '26.7 p.186~187",
		};
		const internal = /같은\s*(?:대학|기관|회사)|기관\s*내부|학교\s*(?:소유|직영)|기관\s*소유|교내|내부\s*(?:연구\s*)?공간|자체\s*분석|내부\s*거래|계정\s*대체/.test(raw);
		if (!consortium && !internal) return undefined;
		if (r.category === "외부 전문기술 활용비" && !consortium && /자문|강사|원고/.test(raw)) return undefined; // EXPERT_INTERNAL이 본다
		if (consortium && /(?:협약|위탁|과제)[^,]{0,10}(?:종료|끝난|끝나)|겹치지\s*않/.test(raw)) return undefined;
		const art = "제21조 제4항 제5호";
		if (/별도\s*(?:의\s*)?사업자/.test(raw)) return { rule: "INTERNAL_TX", verdict: "인정 가능", article: `${art} 가목`, reason: "같은 대학 안이라도 별도 사업자가 운영하는 회의장·숙박시설 등 부대시설 비용은 쓸 수 있습니다." };
		if (/ZEUS\s*(?:에\s*)?등록/.test(raw) && !/미등록/.test(raw)) return { rule: "INTERNAL_TX", verdict: "인정 가능", article: `${art} 나목 1)`, reason: "비영리기관이 공동활용하려고 구축한 연구시설·장비 사용료는 기관 내부 비용이어도 계상할 수 있습니다." };
		if (/시험\s*분석\s*결과서/.test(raw)) return /발행\s*(?:안|않|하지)|미발행|결과서\s*없/.test(raw)
			? { rule: "INTERNAL_TX", verdict: "불인정", article: `${art} 나목 2) 가)`, reason: "기관 내부 분석 비용은 자체 분석기관이 인정하는 시험분석결과서를 발행하고 계정대체한 경우에만 계상할 수 있습니다." }
			: { rule: "INTERNAL_TX", verdict: "인정 가능", article: `${art} 나목 2) 가)`, reason: "자체 분석기관이 시험분석결과서를 발행한 내부 분석 비용은 계상할 수 있습니다." };
		if (/인정\s*(?:을\s*)?(?:받음|받았|받은)/.test(raw) && !/받지/.test(raw)) return { rule: "INTERNAL_TX", verdict: "인정 가능", article: `${art} 나목 4)`, reason: "정당한 사유로 중앙행정기관의 장이 인정한 내부 비용은 계상할 수 있습니다." };
		if (consortium) return {
			rule: "INTERNAL_TX", verdict: "불인정", article: art,
			reason: "하나의 연구개발과제를 수행하는 연구개발기관(주관·공동·위탁) 사이에 생긴 비용은 계상할 수 없습니다. 경쟁입찰로 골랐어도 마찬가지입니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2024-03-08) '공동연구개발기관이나 위탁연구개발기관이 주관연구개발기관의 위탁이나 용역을 수행해도 되는지 여부'",
		};
		const denied = /인정\s*(?:을\s*)?(?:받지|없|안\s*받|미)/.test(raw);
		return {
			rule: "INTERNAL_TX", verdict: denied ? "불인정" : "확인 필요", article: art,
			reason: /ZEUS\s*미등록/.test(raw)
				? "ZEUS에 등록되지 않은 공동활용 장비 사용료의 내부거래 예외는 2025-12-31까지만 한시로 적용됐습니다. 그 뒤로는 정당한 사유로 중앙행정기관의 장의 인정을 받아야 합니다."
				: "연구개발기관 내부에서 생긴 비용(기관 소유 시설 사용료·내부 임차료 등)은 원칙적으로 계상할 수 없습니다. 별도 사업자 부대시설, ZEUS 등록 공동활용장비, 자체 분석기관 시험분석결과서, 중앙행정기관 인정만 예외입니다.",
			todo: denied ? undefined : "위 예외에 해당하는지 확인하세요.",
			ref: /ZEUS/.test(raw) ? "IRIS 조문해석 공식 답변(질의 2025-10-10) '비영리기관 공동활용 연구시설·장비 사용료 계상 관련'" : "IRIS 조문해석 공식 답변(질의 2023-07-19) '제21조(연구개발비 공통 계상기준) 문의 드립니다.(대학내 부대시설 결제 관련 문의)'",
		};
	},

	// 제21조 제1항 · 제68조 제4항: 연구실 냉난방·청결 기기, 영리기관 연구실운영비
	(r, p) => {
		if (r.category !== "연구실운영비" || r.indirect) return undefined;
		const raw = r.raw;
		if (p.orgType === "영리" && /사무용|PC|노트북|컴퓨터|모니터|프린터|냉난방|에어컨|정수기|공기\s*청정기|청소기|가습기|제습기/.test(raw)) {
			if (/(?:활용|관리)\s*계획(?:서)?\s*(?:을\s*)?(?:첨부|있)/.test(raw) && !/(?:활용|관리)\s*계획(?:서)?\s*(?:이\s*)?(?:없|미)/.test(raw)) return undefined;
			return {
				rule: "PROFIT_LABOFFICE", verdict: /(?:활용|관리)\s*계획(?:서)?\s*(?:이\s*)?(?:없|미)/.test(raw) ? "불인정" : "확인 필요", article: "제68조 제4항",
				reason: "영리기관은 사무용 기기·사무용 소프트웨어·연구실 냉난방·청결 유지 비용을, 협약 때 '연구실운영비 활용·관리계획'(별지 제4호)을 연구개발계획서에 붙인 경우에만 계상할 수 있습니다.",
				ref: "IRIS 조문해석 공식 답변(질의 2024-06-25) '영리기관의 연구실운영비 활용'",
			};
		}
		if (/정수기|공기\s*청정기|냉난방|에어컨|가습기|제습기|청소기/.test(raw)) return {
			rule: "LAB_COMFORT", verdict: /요건\s*(?:이\s*)?없|필요\s*없|관련\s*없/.test(raw) ? "불인정" : "확인 필요", article: "제21조 제1항",
			reason: "연구실 냉난방·청결 유지 기기 비용은 과제에 항온·항습이나 무균·무진 환경이 필요한 경우 등 과제와 직접 관련될 때만 직접비로 쓸 수 있습니다. 아니면 간접비로 씁니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-04-18) '연구실 운영비 문의 (정수기 렌탈료)'",
		};
		return undefined;
	},

	// 제87조·제96조 · 제90조 제3항: 학생인건비 통합관리계정의 돈
	(r) => {
		const raw = r.raw;
		const misuse = /통합\s*관리/.test(raw) && (/(?:잔액|이자)[^,]{0,10}(?:으로|를|을)?[^,]{0,10}(?:지출|사용|옮겨|결제)/.test(raw) || /과제\s*계정으로[^,]{0,12}(?:역\s*)?이체|역\s*이체/.test(raw)) && !(r.group === "학생인건비" && !/과제\s*계정으로|역\s*이체/.test(raw));
		if (misuse) return {
			rule: "STUDENT_ACCOUNT", verdict: "불인정", article: /이자/.test(raw) ? "제75조 제2항, 제96조" : "제87조, 제90조",
			reason: "학생인건비 통합관리계정의 돈(잔액·이자)은 학생인건비로만 써야 합니다. 다른 비목 지출에 쓸 수 없습니다.",
			ref: /이자/.test(raw) ? "IRIS 조문해석 공식 답변(질의 2026-03-26) '학생인건비통합관리기관의 학생인건비 이자 사용 문의'" : "IRIS 조문해석 공식 답변(질의 2024-04-15) '학생인건비계정으로 이체받은 학생인건비 잔액 비목 변경 가능 여부 문의'",
		};
		if (r.group === "학생인건비" && /통합\s*관리/.test(raw) && /(?:연구\s*개발\s*)?과제\s*계정\s*(?:\(직접비\))?\s*에서\s*지급/.test(raw)) return {
			rule: "STUDENT_ACCOUNT", verdict: "불인정", article: "제89조, 제90조",
			reason: "학생인건비통합관리 대상 과제로 확약했다면 학생인건비는 통합관리계정에서 줘야 하고, 연구개발과제 계정에서 직접 줄 수 없습니다.",
		};
		if (r.group === "학생인건비" && /통합\s*관리\s*계정으로\s*이체/.test(raw) && /학생\s*연구자[^,]{0,10}(?:없|등록\s*없)|학생\s*연구자\s*참여\s*등록\s*없/.test(raw)) return {
			rule: "STUDENT_ACCOUNT", verdict: "불인정", article: "제90조 제3항",
			reason: "통합관리계정으로 이체한 학생인건비는 그 단계에 등록된 학생연구자가 있을 때만 사용한 연구개발비로 봅니다.",
			ref: "IRIS 조문해석 공식 답변(질의 2026-02-23) '학생인건비통합관리'",
		};
		return undefined;
	},

	...laborRules,
	...reviewRules,
];

/** 여러 줄을 묶어 보는 규칙: 같은 사람·같은 달 */
export function crossFindings(rows: Row[], p: Project): Map<number, Finding[]> {
	const out = new Map<number, Finding[]>();
	const add = (no: number, f: Finding) => out.set(no, [...(out.get(no) ?? []), f]);
	// 같은 날 같은 적요·같은 결제수단이 여러 줄이면 분할 결제(쪼개기)일 수 있다
	const byDay = new Map<string, Row[]>();
	for (const r of rows) if (r.date && r.item && !r.approvalNo && !isLabor(r)) { const k = `${r.date}|${r.item.replace(/\s|\d+차|\(\d+\/\d+\)/g, "")}|${r.payment ?? ""}`; byDay.set(k, [...(byDay.get(k) ?? []), r]); }
	for (const [, rs] of byDay) if (rs.length > 1) for (const r of rs) add(r.no, {
		rule: "SPLIT_PAY", verdict: "확인 필요", article: r.viaInnovation ? "제25조의2 제3항" : "제22조 제2항",
		reason: `같은 날 같은 적요가 ${rs.map((x) => x.no).join("·")}번 줄에 나뉘어 있습니다. 한도(연구혁신비 건별 한도, 기관 결재 한도)를 피하려고 나눠 결제한 것이면 한 건으로 봅니다.`,
		todo: "따로 산 별개 거래라면 그 사실을 적어 두세요.",
		ref: r.viaInnovation ? "IRIS 조문해석 공식 답변(질의 2026-05-19) '연구혁신비 공통 사용기준 관련 질의드립니다.'" : undefined,
	});
	// 같은 카드 승인번호가 두 줄 이상이면 같은 비용을 두 번 올린 것일 수 있다(제21조 제4항 제3호)
	const byApproval = new Map<string, Row[]>();
	for (const r of rows) if (r.approvalNo) byApproval.set(r.approvalNo, [...(byApproval.get(r.approvalNo) ?? []), r]);
	for (const [no, rs] of byApproval) if (rs.length > 1) for (const r of rs.slice(1)) add(r.no, {
		rule: "DUPLICATE", verdict: rs.every((x) => x.amount === rs[0].amount) ? "불인정" : "확인 필요", article: "제21조 제4항 제3호",
		reason: `같은 승인번호(${no})가 ${rs.map((x) => x.no).join("·")}번 줄에 두 번 이상 있습니다. 같은 비용을 두 번 계상할 수 없습니다.`,
		todo: "부분 취소·분할 결제였다면 그 사실과 금액을 적어 다시 넣으세요.",
	});
	// 같은 사람: 신분 표기까지 같아야 한다('석사A' ≠ '연구원A'). 다만 같은 글자의 줄에 졸업·입학·신분 변동·'같은 사람'이 적혀 있으면 한 사람으로 본다.
	const bare = (k: string) => /([A-Z]|\d{1,2})$/.exec(k)?.[1] ?? k;
	const SAME = /입학|졸업|진학|신분\s*변동|같은\s*사람|동일인/;
	const byLetter = new Map<string, Row[]>();
	for (const r of rows) {
		if ((r.group !== "인건비" && r.group !== "학생인건비") || !r.personKey) continue;
		const month = monthOf(r);
		if (month) byLetter.set(`${bare(r.personKey)}|${month}`, [...(byLetter.get(`${bare(r.personKey)}|${month}`) ?? []), r]);
	}
	const groups = new Map<string, Row[]>();
	for (const [lk, rs] of byLetter) {
		const merge = rs.some((r) => SAME.test(r.raw));
		for (const r of rs) {
			const k = merge ? lk : `${r.personKey}|${lk.split("|")[1]}`;
			groups.set(k, [...(groups.get(k) ?? []), r]);
		}
	}
	// 같은 달 같은 연구근접지원인력의 인건비가 직접비·간접비로 나뉘면 안 된다
	const supp = new Map<string, Row[]>();
	for (const r of rows) {
		if (r.group !== "인건비" || r.role !== "연구근접지원인력") continue;
		const nm = /연구\s*근접\s*지원\s*인력\s*([A-Za-z가-힣])/.exec(r.raw)?.[1] ?? r.personKey;
		const month = monthOf(r);
		if (!nm || !month) continue;
		supp.set(`${nm}|${month}`, [...(supp.get(`${nm}|${month}`) ?? []), r]);
	}
	for (const [, rs] of supp) if (rs.some((x) => x.indirect) && rs.some((x) => !x.indirect)) for (const r of rs) add(r.no, {
		rule: "SUPPORT_SPLIT", verdict: "불인정", article: p.orgType === "정부출연" ? "제39조 제9항" : "제48조 제7항",
		reason: `같은 연구근접지원인력의 같은 달 인건비가 직접비와 간접비 두 줄(${rs.map((x) => x.no).join("·")}번)에 나뉘어 있습니다. 같은 참여기간에 직접비와 간접비로 중복·분할·교차 계상할 수 없습니다.`,
		ref: "혁신법 매뉴얼 '26.7 p.194",
	});
	// 같은 학생연구자의 같은 달 학생인건비 합계는 가장 높은 계상기준을 넘을 수 없다
	const stu = new Map<string, Row[]>();
	for (const r of rows) {
		if (r.group !== "학생인건비" || !r.personKey || !r.amount) continue;
		const month = monthOf(r);
		if (month) stu.set(`${r.personKey}|${month}`, [...(stu.get(`${r.personKey}|${month}`) ?? []), r]);
	}
	for (const [, rs] of stu) {
		if (rs.length < 2) continue;
		const caps = rs.map((x) => x.studentCap ?? (x.studentLevel && x.studentLevel !== "통합" ? STUDENT_BASE[x.studentLevel] : undefined)).filter((c): c is number => !!c);
		if (!caps.length) continue;
		const cap = Math.max(...caps);
		const total = rs.reduce((s, x) => s + x.amount!, 0);
		if (total > cap) for (const r of rs) add(r.no, {
			rule: "STUDENT_TOTAL", verdict: "불인정", article: p.orgType === "대학" ? "제49조(제40조 제5항 준용)" : "제40조 제5항",
			reason: `같은 학생연구자의 같은 달 학생인건비가 ${rs.map((x) => x.no).join("·")}번 줄에 나뉘어 합계 ${won(total)}입니다. 학적이 둘이어도 국가연구자번호 기준으로 관리하므로 더 높은 계상기준(${won(cap)}) 안에서 100% 이내로만 줄 수 있습니다.`,
			todo: "같은 사람의 학적별 지급액을 합쳐 계상기준 안으로 조정하세요.",
		});
	}
	for (const [k, rs] of groups) {
		const month = k.split("|")[1];
		const label = [...new Set(rs.map((x) => x.person ?? x.personKey!))].join("/");
		const nos = `${rs.map((x) => x.no).join("·")}번 줄`;
		if (rs.some((r) => r.group === "인건비") && rs.some((r) => r.group === "학생인건비")) {
			const change = rs.some((r) => /입학|졸업|진학|신분\s*변동/.test(r.raw));
			for (const r of rs) add(r.no, {
				rule: "DUAL_PAY", verdict: change ? "확인 필요" : "불인정", article: "제21조 제4항 제4호",
				reason: `${label}에게 ${month} 몫으로 인건비와 학생인건비가 함께 나갔습니다(${nos}). 한 과제에서 같은 사람에게 같은 기간 둘 다 계상할 수 없습니다.`,
				todo: change ? "입학·졸업 등 신분 변동이 있는 달이면 예외입니다. 변동일 기준으로 나눠 계산했는지 확인하세요." : "입학·졸업 등 신분 변동이 있었다면 그 날짜를 적어 다시 넣으세요.",
			});
		}
		const rated = rs.filter((r) => r.rate !== undefined);
		const lim = rated.length >= 2 ? rateLimit(rated[0], p) : undefined;
		const sum = rated.reduce((s, r) => s + r.rate!, 0);
		if (lim && lim.unit === "월" && sum > lim.limit) for (const r of rated) add(r.no, {
			rule: "RATE_SUM", verdict: "확인 필요", article: lim.article,
			reason: `${label}의 ${month} 참여율을 여러 줄 합치면 ${sum}%입니다(${nos}). 월 ${lim.limit}%를 넘지 않게 관리해야 합니다.`,
			todo: "넘는 몫은 인정되지 않을 수 있습니다. 과제별로 나눠 다시 확인하세요.",
			ref: "IRIS 조문해석 공식 답변(질의 2025-10-29) '학생인건비 월별 총인건비계상률 100퍼센트 초과에 타기관 과제 참여율 포함 여부'",
		});
	}
	return out;
}

function evidenceFor(r: Row, p: Project): string[] {
	switch (r.group) {
		case "인건비": return [
			"급여 지급 명세(급여대장) · 본인 계좌이체 확인증",
			"참여율(인건비계상률)을 연구비통합관리시스템에 입력한 내역(해당 회계연도 종료일까지)",
			...(r.otherOrg ? ["소속 기관의 과제 참여 확인 서류, 소속 기관에 인건비 금액 통보(제39조 제10항·제48조 제8항·제65조 제9항)"] : []),
		];
		case "학생인건비": return [
			"학생연구자 본인 개인 계좌이체 확인증",
			"학생연구자 연구참여확약서(학기·학년 단위, 근로계약을 맺었으면 생략 가능, 제40조 제2항)",
		];
		case "연구수당": return [
			"기여도 평가 등 기관의 연구수당 지급 기준과 평가 결과(제26조 제5항)",
			"한 사람 몫이 계상액의 70% 이하인지(참여연구자 2명 이상일 때, 제26조 제6항) · 수정인건비의 20% 이내 계상(제26조 제1항)",
		];
	}
	const ev = ["카드 매출전표 또는 계좌이체 확인증 · 영수증(제22조 제2항)"];
	switch (r.category) {
		case "회의비":
			ev.push(r.amount !== undefined && r.amount <= 100_000
				? "회의 목적·일시·장소·내용·참석자 명단이 적힌 자료(10만 원 이하라 내부결재문서·회의록 대신 가능, 제25조 제5항)"
				: "내부결재문서 또는 회의록 중 하나 + 영수증(제25조 제5항)");
			break;
		case "출장비":
			ev.push(r.overseas ? "국외 출장계획서(사전) · 출장결과보고서(사후)(제25조 제8항)" : "출장 명령·여비 정산 자료(기관 자체규정 또는 「공무원 여비 규정」, 제25조 제6항)");
			break;
		case "연구재료비":
			ev.push("자체규정에 따른 구매·검수 자료(제22조 제3항)");
			break;
		case "연구시설·장비비":
			ev.push("자체규정에 따른 구매·검수 자료(제22조 제3항) · 설치(납품) 완료 확인");
			break;
		case "소프트웨어 활용비":
		case "클라우드컴퓨팅서비스 활용비":
			ev.push("사용계약서(계약일·계약기간이 보이게). 계약기간이 과제기간을 넘으면 '최소 계약 단위' 소명 자료(제25조 제10항)");
			break;
		case "외부 전문기술 활용비":
			ev.push("자체규정에 따른 지급 근거(자문·강의 결과물, 지급 기준), 직접비의 40% 범위 확인(제25조 제2항)");
			break;
		case "연구인력 지원비":
			if (r.isMeal) ev.push("초과근무내역 확인서류 · 기관 자체규정의 식대 기준");
			break;
	}
	if (p.orgType === "영리" && r.amount) ev.push("부가세 공제 여부가 보이는 세금계산서 또는 영수증");
	return ev;
}

/** 직접비에만 적용되는 규칙 — 간접비로 쓴 줄에서는 뺀다 */
const DIRECT_ONLY = new Set(["PAYMENT", "MEETING_MEAL", "WEEKDAY_LUNCH", "MEAL_UNKNOWN", "OVERTIME_MEAL", "SW_DEADLINE", "SW_TERM", "EQUIP_DEADLINE", "EQUIP_LARGE", "EXPERT_INTERNAL", "LAB_COMFORT", "PROFIT_LABOFFICE", "TRAVEL_RULE", "STAFF_EXCLUDED", "UNCLASSIFIED"]);

export function judgeRow(r: Row, p: Project, extra: Finding[] = []): RowResult {
	let findings = [...rules.flatMap((rule) => {
		const f = rule(r, p);
		return f === undefined ? [] : Array.isArray(f) ? f : [f];
	}), ...extra];
	if (r.indirect && !isLabor(r)) {
		findings = findings.filter((f) => !DIRECT_ONLY.has(f.rule));
		if (!findings.some((f) => f.verdict !== "인정 가능")) findings.push({
			rule: "INDIRECT", verdict: "확인 필요", article: "제5조 제2항",
			reason: "간접비로 쓴 비용은 이 점검의 범위 밖입니다(직접비 규칙만 봅니다). 간접비는 기관 자체규정과 기관 유형별 간접비 사용기준(제43·51·59·69조)을 따릅니다.",
			todo: "기관 간접비 담당 부서의 기준으로 확인하세요.",
		});
	}
	const verdict = findings.reduce<Verdict>((v, f) => (RANK[f.verdict] > RANK[v] ? f.verdict : v), "인정 가능");
	const showEvidence = r.category && r.group !== "범위 밖" && verdict !== "불인정";
	return { row: r, verdict, findings, evidence: showEvidence ? evidenceFor(r, p) : [] };
}

export const RULE_LIST = [
	"주류·유흥성 비용(제21조 제4항 제2호)",
	"영리기관의 환급 가능 부가세(제21조 제4항 제1호)",
	"연구비카드·계좌이체 원칙, 법인카드는 연구비카드 발급 전만(제22조 제5항)",
	"개인·사적 비용(담배·경조사비·벌과금·자녀 비용·안마): 과제 수행에 필요한 금액만(제21조 제1항)",
	"종료일 뒤 지출과 예외(제22조 제4항), 시작일 전 지출(제71조)",
	"소프트웨어·정액 클라우드 계약 기한: 종료 2개월 전(제25조 제9·11항)",
	"장비 구입·설치 기한: 종료 2개월 전(제23조 제6항), 3천만·1억 원 이상 장비(제23조·제73조)",
	"참여연구자만 참석한 회의 식비(제25조 제4항, 연구혁신비 예외 제25조의2 제6항)",
	"평일 점심 식대·야근 식대(제25조 제14항 제6호, 제10조 제8호)",
	"종신 학회비·학위과정 비용(제25조 제14항 제2·4호)",
	"같은 연구실(부서) 사람에게 준 전문가 활용비(제50조·제41조)",
	"연구혁신비: 시행일(2026-06-11)·건별 300만/50만 원·국외·인건비성·외부 전문기술(제25조의2, 제10조의2)",
	"출장 중 제공 식사 차감(제25조 제7항)",
	"인건비부당회수: 돌려받기·공동 계좌·교수 계좌(제33조 제2항, 제92조)",
	"참여연구자 아닌 사람·과제기간 밖 몫의 인건비(제6조·제7조·제11조)",
	"교원·공무원 인건비 현금 계상 금지, 영리기관 현금 인건비 조건, 연구근접지원인력(제39·48·57·65조, 제6조 제2호)",
	"학생인건비: 학위과정별 최저 기준(학사 130만·석사 220만·박사 300만 원 × 참여율), 졸업한 달까지, 4대보험은 근로계약 때만(제40조, 제91조 제10항, 제7조)",
	"같은 사람에게 같은 달 인건비+학생인건비(제21조 제4항 제4호), 총인건비계상률 상한(제39·40·48·65조)",
	"연구수당: 사용실적 보고일까지, 한 사람 70% 상한(단계 기준)(제22조 제4항 제2호, 제26조 제6항)",
	"학생연구자 자격(졸업생·외국 대학·휴학생·수료생)과 학생인건비 소급(제2조 제14호, 제40조 제2항, 제92조)",
	"육아휴직 기간 4대보험·퇴직급여충당금은 간접비(제15조 제5호, 제15조의2, 제69조 제5항)",
	"비목별 필요 증빙(제22조 제2·3항, 제25조 제5·8·10항, 제26조 제5항, 제40조 제2항)",
];
