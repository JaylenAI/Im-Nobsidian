import { describe, it, expect } from "vitest";
import {
  notionEnhancedToObsidian,
  obsidianToNotionEnhanced,
} from "../../src/converter/enhanced-md-converter.js";
import {
  convertToggleHeadings,
  restoreToggleHeadings,
} from "../../src/converter/toggle-heading.js";
import { TOGGLE_HEADING_END, TOGGLE_HEADING_START } from "../../src/constants/markers.js";

// 실측 근거: `01.소프트웨어 개발 보안설계` 페이지 NFM raw 1~12행.
// NFM 은 토글 헤딩을 "속성 붙은 제목 + 탭 한 단계 들여쓴 자식" 으로 내보낸다.
const T = "\t";
const RAW = [
  `### SW 개발 보안 생명주기 {toggle="true"}`,
  `${T}요구사항 명세 → 설계 → 구현`,
  `### SW 개발 보안 3대요소 {toggle="true"}`,
  `${T}<details>`,
  `${T}<summary>기밀성</summary>`,
  `${T}${T}인가되지 않은 접근 차단`,
  `${T}</details>`,
  `## 다음 섹션`,
  `형제 문단 — 토글 밖`,
].join("\n");

describe("토글 헤딩 왕복", () => {
  it("pull 이 속성을 마커로 옮기고 자식을 열 0 으로 내린다", () => {
    const pulled = convertToggleHeadings(RAW);

    // ② 속성 누수 0
    expect(pulled).not.toContain('{toggle="true"}');
    expect(pulled).toContain(`### SW 개발 보안 3대요소 ${TOGGLE_HEADING_START}`);
    // ① 자식이 열 0 — 뒤따르는 컨테이너 변환이 들여쓰기를 재적용하지 않는다
    expect(pulled).toContain(`\n<details>\n`);
    expect(pulled).toContain(`\n<summary>기밀성</summary>\n`);
    // 중첩 한 단계만 벗긴다 — <details> 안쪽 구조는 보존
    expect(pulled).toContain(`\n${T}인가되지 않은 접근 차단\n`);
  });

  it("push 가 원본 NFM 구조를 정확히 복원한다", () => {
    expect(restoreToggleHeadings(convertToggleHeadings(RAW))).toBe(RAW);
  });

  it("끝 마커가 자식과 후속 형제의 경계를 지킨다", () => {
    const pulled = convertToggleHeadings(RAW);
    const lines = pulled.split("\n");
    const endIdx = lines.indexOf(TOGGLE_HEADING_END);
    const siblingIdx = lines.indexOf("형제 문단 — 토글 밖");

    expect(endIdx).toBeGreaterThan(-1);
    expect(siblingIdx).toBeGreaterThan(endIdx);
    // 형제는 토글 밖에 남아야 한다 — push 가 다시 들여쓰면 안 된다
    expect(restoreToggleHeadings(pulled)).toContain("\n형제 문단 — 토글 밖");
  });

  it("자식 없는 토글 헤딩은 끝 마커 없이 속성만 보존한다", () => {
    const raw = `## 빈 토글 헤딩 {toggle="true"}\n\n다음 문단`;
    const pulled = convertToggleHeadings(raw);

    expect(pulled).toContain(`## 빈 토글 헤딩 ${TOGGLE_HEADING_START}`);
    expect(pulled).not.toContain(TOGGLE_HEADING_END);
    expect(restoreToggleHeadings(pulled)).toContain('## 빈 토글 헤딩 {toggle="true"}');
  });

  it("색 있는 토글 헤딩 — 색은 블록 색 마커로, 자식은 접혀 왕복한다", () => {
    const raw = [
      `### 색 토글 {toggle="true" color="red_bg"}`,
      `${T}안쪽`,
      `- 항목`,
      `${T}## 목록 속 {toggle="true" color="gray"}`,
      `${T}${T}깊은 자식`,
      `## 다음`,
    ].join("\n");
    const pulled = notionEnhancedToObsidian(raw);

    expect(pulled).not.toContain("toggle=");
    expect(pulled).not.toContain("color=");
    expect(pulled).toContain(
      `### 색 토글 %%im-nobsidian:block-color:red_bg%% ${TOGGLE_HEADING_START}\n안쪽\n${TOGGLE_HEADING_END}`,
    );
    expect(obsidianToNotionEnhanced(pulled).replace(/\n\n/g, "\n")).toBe(raw);
  });

  it("색만 있는 제목은 토글 헤딩이 아니다", () => {
    expect(convertToggleHeadings('## 색 {color="blue"}\n\t자식')).toBe(
      '## 색 {color="blue"}\n\t자식',
    );
  });

  it("중첩 토글 헤딩이 깊이를 유지한 채 왕복한다", () => {
    const raw = [
      `## 바깥 {toggle="true"}`,
      `${T}### 안쪽 {toggle="true"}`,
      `${T}${T}깊은 본문`,
      `${T}바깥 본문`,
    ].join("\n");

    const pulled = convertToggleHeadings(raw);
    expect(pulled).not.toContain('{toggle="true"}');
    // 끝 마커가 두 개 — 안쪽/바깥이 각자 경계를 갖는다
    expect(pulled.split("\n").filter((l) => l === TOGGLE_HEADING_END)).toHaveLength(2);
    expect(restoreToggleHeadings(pulled)).toBe(raw);
  });

  it("끝 마커가 없으면 자식 없는 토글 헤딩이다 — 뒤 문단을 삼키지 않는다", () => {
    const pulled = `### 빈 토글 ${TOGGLE_HEADING_START}\n뒤 문단`;
    expect(convertToggleHeadings(`### 빈 토글 {toggle="true"}\n뒤 문단`)).toBe(pulled);
    expect(restoreToggleHeadings(pulled)).toBe(`### 빈 토글 {toggle="true"}\n뒤 문단`);
  });

  it("토글 헤딩 안의 빈 토글 헤딩 — 바깥의 자식이 그대로 남는다", () => {
    const nfm = [
      `## 바깥 {toggle="true"}`,
      `${T}### 안 {toggle="true"}`,
      `${T}안의 문단`,
      `밖의 문단`,
    ].join("\n");
    expect(restoreToggleHeadings(convertToggleHeadings(nfm))).toBe(nfm);
  });

  it("짝 없는 끝 마커는 Notion 으로 새지 않는다", () => {
    expect(restoreToggleHeadings(`문단\n${TOGGLE_HEADING_END}\n다음`)).toBe("문단\n다음");
  });

  it("전체 파이프라인에서 4칸 들여쓴 콜아웃이 생기지 않는다", () => {
    const pulled = notionEnhancedToObsidian(RAW);

    // ① 4칸 콜아웃 = Obsidian 이 코드블록으로 오파싱하는 형태
    expect(pulled.split("\n").filter((l) => /^ {4}> \[!/.test(l))).toHaveLength(0);
    expect(pulled).toContain("> [!toggle]- 기밀성");
    expect(pulled).not.toContain('{toggle="true"}');

    // push 는 토글 헤딩과 토글을 모두 되돌린다
    const pushed = obsidianToNotionEnhanced(pulled);
    expect(pushed).toContain('{toggle="true"}');
    expect(pushed).toContain("<details>");
    expect(pushed).toContain("<summary>기밀성</summary>");
  });

  it("토글 헤딩 자식의 코드펜스가 열 0 에 정렬된다", () => {
    const raw = [`## 코드 토글 {toggle="true"}`, `${T}\`\`\`python`, `print(1)`, `${T}\`\`\``].join(
      "\n",
    );

    const pulled = convertToggleHeadings(raw);
    // 펜스가 들여쓰인 채 남으면 CommonMark 펜스 규칙을 위반해 코드블록이 열리지 않는다
    expect(pulled).toContain("\n```python\n");
    expect(pulled).not.toMatch(/^[ \t]+```/m);
  });
});

// 실측 근거: `노시언의 30가지 노션템플릿/건강` NFM raw 92~99행.
// Notion 은 **문단도 자식을 가질 수 있어** 토글 헤딩이 열 0 에 있지 않다:
// `<callout>` → 문단(1탭) → 토글 헤딩(2탭) → 자식(3탭).
const NESTED_RAW = [
  `<callout icon="/icons/drafts_lightgray.svg">`,
  `${T}**간헐적 단식 스케줄러**`,
  `${T}${T}### 16 : 8 {toggle="true"}`,
  `${T}${T}${T}16시간 단식, 8시간 식사`,
  `${T}${T}### 23 : 1 {toggle="true"}`,
  `${T}${T}${T}23시간 단식, 1시간 식사`,
  `${T}<empty-block/>`,
  `</callout>`,
].join("\n");

describe("들여쓴 토글 헤딩(문단의 자식)", () => {
  it("열 0 이 아닌 토글 헤딩도 변환된다 — 속성 누수 0", () => {
    const pulled = convertToggleHeadings(NESTED_RAW);

    expect(pulled).not.toContain('{toggle="true"}');
    expect(pulled).toContain(`${T}${T}### 16 : 8 ${TOGGLE_HEADING_START}`);
    expect(pulled).toContain(`${T}${T}### 23 : 1 ${TOGGLE_HEADING_START}`);
  });

  it("자식이 제목과 같은 깊이로 올라오고 형제 경계가 유지된다", () => {
    const lines = convertToggleHeadings(NESTED_RAW).split("\n");
    const first = lines.indexOf(`${T}${T}### 16 : 8 ${TOGGLE_HEADING_START}`);

    // 자식은 제목 깊이(2탭)로 — 한 단계만 올라온다
    expect(lines[first + 1]).toBe(`${T}${T}16시간 단식, 8시간 식사`);
    // 끝 마커도 제목 깊이에 놓여 다음 형제와 섞이지 않는다
    expect(lines[first + 2]).toBe(`${T}${T}${TOGGLE_HEADING_END}`);
    expect(lines[first + 3]).toBe(`${T}${T}### 23 : 1 ${TOGGLE_HEADING_START}`);
    // 헤딩보다 얕은 형제(문단·empty-block)는 자식으로 빨려들지 않는다
    expect(lines).toContain(`${T}<empty-block/>`);
  });

  it("push 가 들여쓴 토글 헤딩의 NFM 구조를 정확히 복원한다", () => {
    expect(restoreToggleHeadings(convertToggleHeadings(NESTED_RAW))).toBe(NESTED_RAW);
  });

  it("콜아웃을 통과해도 두 형제 헤딩이 같은 깊이로 렌더된다", () => {
    // `rest` 를 trim() 하면 첫 줄의 구조 들여쓰기까지 먹혀 앞 헤딩만 한 단계 얕아졌다.
    const rendered = notionEnhancedToObsidian(NESTED_RAW).split("\n");
    const a = rendered.find((l) => l.includes("### 16 : 8"))!;
    const b = rendered.find((l) => l.includes("### 23 : 1"))!;

    expect(a).toBeDefined();
    expect(/^>[\t ]*/.exec(a)![0]).toBe(/^>[\t ]*/.exec(b)![0]);
  });

  it("콜아웃 왕복에서 토글 헤딩이 살아 돌아온다", () => {
    const pushed = obsidianToNotionEnhanced(notionEnhancedToObsidian(NESTED_RAW));

    expect(pushed).toContain('### 16 : 8 {toggle="true"}');
    expect(pushed).toContain('### 23 : 1 {toggle="true"}');
    expect(pushed).not.toContain(TOGGLE_HEADING_START);
  });
});
