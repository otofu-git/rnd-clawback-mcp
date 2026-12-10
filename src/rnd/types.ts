export type OrgType = "대학" | "정부출연" | "기타비영리" | "영리";
export type Payment = "연구비카드" | "법인카드" | "계좌이체" | "현금" | "개인카드" | "간편결제";
export type Verdict = "불인정" | "확인 필요" | "인정 가능";
export type MealTime = "점심" | "저녁";

/** 과제 정보: 글 전체에서 읽는다. */
export interface Project {
	startDate?: string; // YYYY-MM-DD
	endDate?: string;
	reportDate?: string; // 사용실적 보고일
	orgType?: OrgType;
}

/** 지출 한 건. 모든 칸은 이용자 글에서 코드가 읽은 값이다. */
export interface Row {
	no: number;
	raw: string;
	date?: string;
	amount?: number;
	item: string; // 날짜·금액·인원 등을 뺀 나머지 글(적요)
	category?: string; // 비목(용도)
	group?: string; // 인건비 · 학생인건비 · 연구수당 · 연구재료비 · 연구활동비 · 연구시설·장비비 · 범위 밖
	categorySource: "explicit" | "keyword" | "none";
	payment?: Payment;
	attendees?: number;
	participantsOnly?: boolean; // 참여연구자만 참석했나
	contractDate?: string;
	installDate?: string;
	overseas: boolean;
	mealTime?: MealTime;
	isMeal: boolean;
	viaInnovation: boolean; // 연구혁신비로 쓴 지출
	recipientInternal?: boolean; // 전문가 활용비를 받은 사람이 참여연구자·같은 연구실인가
	alcohol: boolean;
	weekday?: number; // 0=일 … 6=토
	indirect: boolean; // 간접비로 쓴 지출
	pos: string; // 부정된 말(… 아님 · … 없음)을 지운 글 — '있다'를 찾는 규칙은 이것으로 본다
	dateGuessed: boolean; // 연도 없는 날짜의 연도를 과제 기간으로 추정했나
	approvalNo?: string; // 카드 승인번호(같은 번호 두 줄 = 중복 계상 의심)
	spanEnd?: string; // 'A ~ B'로 적은 사용 기간의 끝(계약 기간 아님)
	foreignOnly: boolean; // 외화로만 적힌 금액
	contractEnd?: string; // 사용·임차 계약 기간의 끝
	actionDate?: string; // 지출원인행위(등록·완료) 날짜
	invoiceDate?: string; // 세금계산서 작성일
	confirmDate?: string; // 학생연구자 연구참여확약일
	confirmAmount?: number; // 연구참여확약 금액
	sharedTotal?: number; // 여러 과제가 나눠 산 전체 금액
	planAmount?: number; // 원래 계획 금액
	unitPrice?: number; // 1인당·시간당 단가
	otherUnit?: number; // 그 밖의 사업(교내 등)의 같은 용도 단가
	studentCap?: number; // 학생인건비 계상기준(원 소속 대학 우선)
	otherPaid?: number; // 같은 달 다른 기관·과제에서 받은 금액
	otherRate?: number; // 다른 기관·과제의 계상률 %
	// ── 인건비·학생인건비·연구수당 줄에서 읽는 칸 ──
	person?: string; // 받는 사람 표시('연구원A', '김OO', 지급처)
	personKey?: string; // 같은 사람끼리 묶는 열쇠
	role?: Role;
	studentLevel?: StudentLevel;
	rate?: number; // 이 과제 참여율(계상률·지급률) %
	totalRate?: number; // 총 참여율(총인건비계상률) %
	payMonth?: string; // 'YYYY-MM' 몇 월분인지
	graduationDate?: string;
	allowanceBase?: number; // 연구수당 계상액
	clawback: boolean; // 돌려받기·공동 계좌·교수 계좌
	unregistered: boolean; // 참여연구자로 등록 안 됨
	newHire: boolean; // 신규 채용
	otherOrg: boolean; // 다른 기관 소속
	laborContract: boolean; // 근로계약
}

export type Role = "교원" | "강사" | "겸임·초빙" | "공무원" | "연구근접지원인력" | "학생연구자";
export type StudentLevel = "학사" | "석사" | "박사" | "통합";

export interface Finding {
	rule: string;
	verdict: Verdict;
	article: string; // 예: "제25조 제9항 제3호"
	reason: string;
	todo?: string;
	ref?: string; // 같은 쟁점의 공식 해석(IRIS 조문해석 답변 등)
	amount?: number; // 불인정이 금액 일부에만 걸릴 때 그 금액(부가세분·초과분)
}

export interface RowResult {
	row: Row;
	verdict: Verdict;
	findings: Finding[];
	evidence: string[];
}

/** 먼저 할 일 한 가지: 같은 할 일을 가진 줄 번호를 묶는다 */
export interface Action { rows: number[]; verdict: Verdict; article: string; todo: string; item?: string; amount?: number }
/** 증빙 한 가지와 그것이 필요한 줄 번호 */
export interface ChecklistItem { text: string; rows: number[] }

export interface CheckResult {
	kind: "result" | "need_input";
	project: Project;
	rows: RowResult[];
	notes: string[];
	display: string;
	fingerprint?: string;
	counts: Record<Verdict, number>;
	disallowedAmount: number;
	actions?: Action[];
	checklist?: ChecklistItem[];
	questions?: string[];
	cancelled?: string[];
	/** 금액은 있지만 날짜·비목·결제수단이 하나도 없어 지출로 읽기 어려운 줄(판정하지 않음) */
	unclear?: string[];
	/** 질문만 들어왔을 때 질문과 가까운 공식 해석·조문(키워드 검색, 같은 질문이면 같은 결과) */
	answers?: QuestionHits;
	/** 줄마다 막히는 금액(줄 전체 또는 부가세분·초과분) */
	disallowedByRow?: Record<number, number>;
	/** 판정별 금액: 불인정(막히는 부분) · 확인 필요 · 인정 가능 · 합계. 금액을 못 읽은 줄은 noAmount로 센다 */
	amounts?: { total: number; disallowed: number; check: number; allowed: number; noAmount: number };
}

export interface QuestionHits {
	rulings: { source: string; expect: string; article?: string; basis: string; stale?: boolean; match: number }[];
	articles: { label: string; title: string; cite: string; excerpt: string; match: number }[];
}
