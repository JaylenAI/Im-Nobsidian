# Im-Nobsidian Roadmap

> Last updated: 2026-12-22

## Current State (v0.25.0 — 완벽 동기화 계획 P0 ~ P30)

v0.12 ~ v0.22 — 「Notion API 의 한계 말고는 모두 동기화」 계획(P0 ~ P19)을 차례로 냈다. 단계마다 자동 시험 · 실 Notion 탐침
회귀 · 모든 OS CI 를 거쳤다.

| 버전    | 단계      | 내용                                                                                                           |
| ------- | --------- | -------------------------------------------------------------------------------------------------------------- |
| v0.12.0 | P0 ~ P2   | HTML 블록 ↔ `.html` · 긴 제목 · 읽기 전용 속성 되돌리기 · pull 마다 삭제 감지(ADR-042 ~ 044)                   |
| v0.13.0 | P3 ~ P4   | DB 속성 · 보기 양방향(ADR-045 · 046)                                                                           |
| v0.14.0 | P5        | 페이지 ↔ DB 이동이 같은 Notion 페이지를 옮김(ADR-047)                                                          |
| v0.15.0 | P6 ~ P7   | 제목 · 블록 링크 · 연결 보기 · 줄 단위 합치기 · 끊긴 쓰기 재개 · 상태 DB 다시 잇기(ADR-048 · 049)              |
| v0.16.0 | P8 ~ P10  | 플러그인 · CLI 같은 설정 · NFD · 대소문자 이름 · Obsidian 전용 파일 · 큰 볼트(ADR-050 ~ 052)                   |
| v0.17.0 | P11       | Obsidian 모바일(ADR-053)                                                                                       |
| v0.17.1 | P12       | 문서 · 설정과 코드 맞추기 · 전체 회귀 · 최종 판정                                                              |
| v0.18.0 | P13       | 폴더 첨부 왕복 · 삭제 전파 · 이름만 적은 임베드를 볼트 전체에서 찾기 · 받은 파일 이름(ADR-054)                 |
| v0.19.0 | P14       | 같은 push · 중첩 블록의 제목 링크 · 상태 DB 를 잃은 볼트의 dry-run 다시 잇기(ADR-055)                          |
| v0.19.1 | P14       | dry-run 이 세지 못한 새 DB 의 행을 알림                                                                        |
| v0.20.0 | P15       | 미리 보기가 새 DB 의 행 · 다시 이으며 남을 충돌을 셈 · 플러그인 글 첨부 · 연결 끊김 재시도                     |
| v0.21.0 | P16 ~ P18 | 폴더 노트 옆 파일 왕복(ADR-056) · 새 페이지 안 DB 를 미리 셈 · 두 볼트 동시 수정 · 이름 바꾸기 첨부            |
| v0.22.0 | P19       | 행 이름의 폴더 · 볼트 맨 위 파일 왕복 · 블록 방식 · 토글 안 폴더 첨부 · 미리 보기 상한 없앰(ADR-057)           |
| v0.23.0 | P20 ~ P28 | 처음부터 다시 하지 않기 · 휴지통 알림 · v2 · 2026-12-01 · 메타 DB · 합치기 · 칸반 · 무작위 시험(ADR-058 ~ 065) |
| v0.24.0 | P29       | 새 볼트도 같은 꼴 · 회의록 · 두 볼트 판정기 · 이름 바꾸기 수렴(ADR-066)                                        |
| v0.25.0 | P30       | 표기 · 링크 · 인용 · 목록 그대로 · push 중 편집 지키기 · 보관 · 새 볼트의 파일 이름 · 야간 회귀(ADR-067 ~ 078) |

남은 차이는 Notion API 가 못 하는 것뿐이다 — README 「Known Limitations」. 실기기(iOS · Android)와 Business 플랜 요청 한도는 아직
재 보지 않았다. 1.0.0 은 따로 정하기 전까지 내지 않는다.

## v0.4.0 (2026-10-21)

v0.4.0 — Obsidian Git 식 증분 동기화 + 데이터 안전. 바뀐 것만 보고 노트마다 올리고 · 받고 ·
되돌린다(줄 비교 · `nobsi discard`). 바뀐 DB 만 조회하는 증분 pull 과 주기 전체 대조(ADR-027),
`pull --rerender` · `--json`. 2026-09-27 심층 QA 결함 23건과 그 뒤 찾은 결함(편집 유실 · 페이지 중복 ·
변경 누락 · 읽지 못함을 없음으로)을 봉합하고, 블록 방식 받기 · 올리기를 NFM 변환 경로로 합쳤다
(ADR-034 · ADR-035). 플러그인은 파일 3개 · 토큰은 키체인 · Obsidian 1.12.4+.
실볼트 사본 E2E(3,235 파일)에서 pull 실패 0 · 반복 pull 변화 0 · push 건조 실행 0. **3,980 tests.**

직전 v0.3.2 — 볼트 렌더 충실도 + 동기화 견고성.

v0.3.2 — 볼트 렌더 충실도 + 동기화 견고성. 토글이 코드블록으로, 표가 파이프 조각으로,
콜아웃이 적색 오류로 보이던 **렌더 결함 15종(P1–P7)** 과 본문 8,200행을 삼키던
**코드펜스 경계 버그(P11)** 봉합. 렌더 규칙을 `@im-nobsidian/core` 로 이관해
(`lintRenderedMarkdown`) 코퍼스 게이트와 E2E 하니스가 같은 잣대를 쓴다. 견고성 트랙
`R0–R13` — rate limit 아래 pull 정지(R9c)·네트워크 시간상한 3종(R9a·R9e·R9f)·
`Retry-After`(R9d)·링크 미해소 4종(R10-A–D)·CLI 종료코드(R11-C)·다중 data source
변경감지(R11-A)·디스커버리 결정성(R12)·**삭제된 DB 행 복원(R13)**. clean-slate
**1,268 노트**(343 페이지+925 DB 행) 실데이터 재구성: 무결성 CLEAN·verify 925=925·343=343·
re-pull/push/sync 전부 churn-0·렌더 린트 결함 0. **1,662 tests + 라이브 불변식 15케이스.**

직전 v0.3.1 — 정상상태 churn 근절 + push 왕복 잔여 누수 봉합 (무손실 패치, 공개 API/deps 무변경).
동명 형제 인라인 DB 폴더 충돌(22쌍 분리)·linked view 컨테이너 이중 등록(행 parent 판정)
제거로 무변경 pull **churn-0** 달성. push 시 HTML 주석 차단(F26 확장)·page mention 신형
`app.notion.com/p/` URL 해소(F27). clean-slate **887 파일**(258 페이지+629 DB 행) 실데이터 재구성: audit 결함 0·
해시 불일치 0·churn-0, 재 pull "no changes", 충돌 0. **1285 tests.**

직전 v0.3.0 — 왕복 충실도 일괄 봉합(주석/각주/하이라이트/표정렬/블록간격) + 증분 pull 누락
수정 + deps 최신화(Node 22+). 25+ block types bidirectional, 21 property read / 15 write types.

---

## Release Strategy

```
v0.1.0  ─── ✅ 초기 릴리스 (2026-05-11)
            npm publish + GitHub Release, 355 tests

v0.1.5  ─── ✅ DB 뷰 렌더링 (2026-05-19)
            Views API, 파일 첨부, 554 tests

v0.1.8  ─── ✅ Push 버그 수정 + DB 자동발견 (2026-05-21)

v0.1.9  ─── ✅ Obsidian 플러그인 프로덕션 레디 (2026-05-22)
            sql.js WASM, 사이드바, 양방향 감지, DB 뷰 6종, 523 tests

v0.1.10 ─── ✅ Bases 갤러리 커버 이미지 동기화 (2026-05-22)
            .base formulas 자동 생성, 커버 위키링크, 581 tests

v0.1.11 ─── ✅ 플러그인 테스트 + 빌드 최적화 (2026-05-23)
            115 플러그인 테스트, better-sqlite3 제거, push 버그 수정, 696 tests

v0.1.12 ─── ✅ Pull 충실도 + 동기화 안정성 (2026-05-29)
            중첩 DB→Bases, 갤러리 커버 렌더, 데이터 손실 경로 다수 제거, 777 tests

v0.2.0  ─── ✅ 무손실·멱등·수렴 (2026-06-02)
            충실도 측정 인프라(I1) + 불변식 안전망, 무손실 push 확장, 변환 정본화(I3), 1038 tests

v0.2.1  ─── ✅ --version 정정 + 문서 현행화 (2026-06-03)
            CLI 버전 동적 읽기(createRequire), 설치 명령 교정, README/로드맵 현행화

v0.3.0  ─── ✅ 왕복 충실도 일괄 봉합 (2026-07-14)
            주석/각주/하이라이트/표정렬/블록간격 왕복, F20/F21 증분 누락 수정,
            pull --force, 첨부 dedup, Node 22+, 1151 tests

v0.3.1  ─── ✅ 정상상태 churn 근절 (2026-07-17)
            동명 인라인 DB 폴더 분리·linked view 중복 제거(churn-0),
            HTML 주석 왕복·mention URL 봉합, clean-slate 887 실데이터, 1285 tests

v0.3.2  ─── ✅ 렌더 충실도 + 동기화 견고성 (2026-07-28)
            렌더 결함 15종(P1–P7)·코드펜스 본문 삼킴(P11) 봉합, 렌더 게이트 코어 이관,
            R0–R13 견고성(pull 정지·시간상한·링크 4종·종료코드·DB 행 복원),
            clean-slate 1268 노트 실데이터(churn-0, 렌더 결함 0), 1662 tests

v0.4.0  ─── ✅ 증분 동기화 + 데이터 안전 (2026-10-21)
            노트마다 올리기 · 받기 · 되돌리기, 주기 전체 대조, pull --rerender,
            심층 QA 결함 23건 + 그 뒤 결함 봉합, 블록 방식 NFM 경로, 3980 tests

v1.0.0  ─── 커뮤니티 등록 + 안정 릴리스 (예정)
            obsidian-releases PR, BRAT 베타, multi-workspace, 1000+ notes
```

---

## Completed Releases

### v0.1.10 — Bases Gallery Cover Image Sync (2026-05-22)

- [x] `page_content`/`page_content_first` 커버 → Bases `formulas(file.embeds[0])` 매핑
- [x] `page_cover` 프론트매터 위키링크 형식 변환
- [x] `.base` 파일 Notion 업로드 방지
- [x] 빈 DB 제목 fallback 수정
- [x] 단위 테스트 4건 추가 (base-file-generator 23건)

### v0.1.9 — Obsidian Plugin Production Ready (2026-05-22)

- [x] `IStateDB` 인터페이스 분리 (Phase 1)
- [x] sql.js WASM 어댑터 구현 (Phase 2)
- [x] 커뮤니티 플러그인 심사 요건 6건 수정 (Phase 3)
- [x] 동기화 사이드바 대시보드 (Phase 4)
- [x] 리본 아이콘 (원클릭 동기화 + 사이드바 토글)
- [x] DB 뷰 6종 (Gallery/Board/Table/Calendar/List/Timeline)
- [x] 뷰 도구바 (검색/정렬/새 항목)
- [x] TableView 인라인 편집
- [x] `filterEntries()` 엔진 (8개 연산자)
- [x] 양방향 변경 감지 (incremental API)
- [x] AbortController 동기화 취소
- [x] CLI `nobsi status --full`
- [x] obsidianFetch 바이너리 다운로드 수정
- [x] `status()` incremental 최적화

### v0.1.8 — Critical Push Fix (2026-05-21)

- [x] Push → Notion 미반영 치명적 버그 수정
- [x] DB 자동발견 + 캐싱
- [x] Stat cache 최적화
- [x] 중복 제목 처리

### v0.1.7 — Beautiful CLI (2026-05-20)

- [x] chalk 기반 컬러풀 터미널 UI
- [x] CLI 데모 GIF 8종

### v0.1.5 — DB View Rendering (2026-05-19)

- [x] Notion Views API (Gallery/Board/Table/Calendar)
- [x] 파일 첨부 다운로드
- [x] 자식 페이지 탐색 확장

### v0.1.0 — MVP Release (2026-05-11)

- [x] 양방향 동기화 (push/pull/sync)
- [x] 15+ Notion 블록 타입 양방향 변환
- [x] 프론트매터 ↔ Notion 속성 매핑
- [x] 3-way 머지 충돌 해결
- [x] CLI 8개 명령어

---

## v0.2.0 — 무손실·멱등·수렴 (✅ 2026-06-02)

### Done

- [x] 충실도 측정 인프라 — 본문 링크 분류기 + 멱등성 감사 러너 + 라운드트립 deep-equal(I1) (#77)
- [x] 불변식 안전망 — 드리프트/멱등성/삭제 상시 잠금
- [x] 무손실 push 확장 — blockquote·번호목록·underline/color·breadcrumb/TOC·DB 사이드카(`.notion.json`)
- [x] 변환 정본화(I3) — 멘션 정규형 수렴, 마커 원위치 복원, span/color 통일
- [x] 멱등·수렴 — 증분 삭제 전파(I10)·content_hash 멱등(I5)·다중 소스 무손실(I4)
- [x] cascade 폭주 차단(#72/#73) + 대용량 발견 성능(#71)
- [x] 1038 tests (core 858 + CLI 31 + plugin 149)

### 다음 (→ v1.0.0)

- [ ] BRAT 베타 릴리스
- [ ] Obsidian 커뮤니티 플러그인 공식 제출
- [ ] 라이브 push 왕복 E2E (#68, 쓰기 게이트)

---

## v1.0.0 — Stable Release

### Tasks

- [ ] Obsidian 커뮤니티 플러그인 공식 등록
- [x] Multi-workspace 지원 — 연결 폴더(v0.9.0, ADR-038)
- [ ] 성능: 1000+ 노트 5분 이내 — Notion 요청 한도(분당 180회) 때문에 첫 push 는 1,000 노트에 약 18분이다(v0.16.0 실측).
      한도 안에서는 줄일 수 없다 — 이후 동기화는 바뀐 것만 본다
- [ ] 문서 + 스크린샷/GIF 완비

---

## Market Position

### Competitive Landscape (as of 2026-05)

| Tool               | Direction              | Status                     |
| ------------------ | ---------------------- | -------------------------- |
| obsidian-to-notion | One-way (→Notion)      | ~550 stars, low activity   |
| Nobsidion          | Claims bidirectional   | Small, incomplete          |
| Obsidian Importer  | One-way (→Obsidian)    | Official, migration only   |
| **Im-Nobsidian**   | **True bidirectional** | **Library + CLI + Plugin** |

### Differentiation

1. 전세계 유일한 진정한 양방향 동기화
2. 유일한 프로그래밍 API (라이브러리)
3. 유일한 충돌 해결 내장
4. CLI + Plugin + Library 트리플 배포
5. Notion Views API 활용 DB 뷰 렌더링 (경쟁사 없음)
6. Obsidian Bases 네이티브 연동 — `.base` 자동 생성 + 갤러리 커버 (v0.1.10)
