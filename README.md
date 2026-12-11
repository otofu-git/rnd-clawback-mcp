# 연구비 환수 위험 찾기 — MCP 서버

국가연구개발사업 연구비 지출 내역을 정산 전에 점검한다. 건마다 불인정 / 확인 필요 / 인정 가능 판정, 근거 조항, 할 일, 필요 증빙을 돌려준다.
판정은 규칙(코드)이 한다. 같은 입력이면 같은 결과와 같은 지문이 나온다. 입력은 저장하지 않는다.

- 도구 6개(Streamable HTTP, `POST /mcp`, 모두 읽기 전용): `check_structured`(AI가 정리한 입력을 판정) · `check_expenses`(글을 직접 읽어 점검) · `cite_article` · `find_rulings` · `rule_guide` · `check_rule_updates`
- HTTP: `POST /api/check.json {text}` → 결과 글(JSON 문자열) · `POST /api/check {text}` · `GET /api/cite?ref=` · `GET /health`
- 포트 8000. `node src/node-server.ts`(Node 24)

## 근거 자료
- 과학기술정보통신부고시 제2026-38호 「국가연구개발사업 연구개발비 사용 기준」, 「국가연구개발혁신법」·시행령(국가법령정보센터). 법령은 저작권법 제7조에 따라 보호 대상이 아니다.
- 공식 해석 749건(`data/rnd/precedents.json`): IRIS 조문해석 공식 답변과 혁신법 매뉴얼 '26.7 Q&A의 결론을 우리 말로 요약한 것. 원문은 싣지 않고 날짜·제목만 출처로 단다.
- `check_rule_updates`만 국가법령정보센터 공개 연혁 화면을 읽는다(12시간 캐시). 이용자 입력은 밖으로 보내지 않는다.
