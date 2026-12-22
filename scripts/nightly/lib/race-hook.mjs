/**
 * `node --import` 로 CLI 에 얹는다 — 본문을 쓰는 첫 요청 직전에 Notion 쪽 편집 하나를 끼운다. 도구가 원격을 확인한 «뒤» 라,
 * 견줌 쓰기(ADR-070)가 없으면 그 편집은 소리 없이 사라진다. `NIGHTLY_RACE` = `["옛 글", "새 글"]`.
 */
const real = globalThis.fetch;
const [from, to] = JSON.parse(process.env.NIGHTLY_RACE);
let done = false;

const writesBody = (url, init) =>
  init?.method === "PATCH" &&
  /\/markdown/.test(String(url)) &&
  /replace_content|update_content/.test(String(init.body ?? ""));

globalThis.fetch = async (url, init) => {
  if (!done && writesBody(url, init)) {
    done = true;
    await real(String(url), {
      method: "PATCH",
      headers: Object.fromEntries(new Headers(init.headers)),
      body: JSON.stringify({
        type: "update_content",
        markdown_version: "v2",
        update_content: { content_updates: [{ old_str: from, new_str: to }] },
      }),
    });
  }
  return real(url, init);
};
