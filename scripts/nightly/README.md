# 야간 회귀

실제 Notion 에서 만들고 · 고치고 · 받아 견준다. Notion 이 예고 없이 바꾼 동작은 모킹한 시험에 걸리지 않는다 — 2026-12-22 에는
색 있는 할 일이 든 노트의 push 가 400 이 됐는데 시험은 모두 초록이었다.

## 사용

```bash
pnpm build
node scripts/nightly/run.mjs                     # 모두
node scripts/nightly/run.mjs shapes links        # 고른 경우만
node scripts/nightly/run.mjs shapes --shapes=표,코드
node scripts/nightly/run.mjs --keep --report=/tmp/nightly.json
```

하나라도 문제가 있으면 종료코드가 1 이다. `--report` 는 결과를 JSON 으로 남긴다. `--keep` 은 Notion 페이지와 임시 볼트를
남긴다 — 볼트의 `.im-nobsidian/config.json` 에 토큰이 평문으로 있으니 다 보면 지운다.

| 경우     | 보는 것                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------- |
| `shapes` | 블록 API 로 만든 블록 모양들을 볼트로 받아, 그 노트로 새 페이지를 만들면 같은 블록인가                  |
| `vaults` | 시험 노트를 올리고 고쳐 올린 뒤 볼트가 그대로인가, 새 볼트가 같은 글을 받는가                           |
| `links`  | 이름이 같은 노트로 가는 링크가 Obsidian 이 여는 노트로 가는가, 목록 속 그림이 제 항목에 있는가(두 방식) |
| `race`   | push 하는 사이에 Notion 에서 고친 글이 남는가                                                           |
| `random` | 무작위 노트로 성질 시험(기본 10,000번 · Notion 을 쓰지 않는다)                                          |

## 환경

레포 루트의 `.env` 나 환경변수에서 읽는다.

- `NOTION_TOKEN`
- `NIGHTLY_PARENT_PAGE_ID` — 시험 페이지를 만들 자리. 없으면 `NOTION_ROOT_PAGE_ID`

그 아래에 `__nightly_<시각>__` 페이지 하나를 만들고 끝나면 휴지통에 둔다. 다른 페이지는 고치지 않는다. 시험용 통합(integration)을
따로 만들어 그 페이지만 열어 주는 편이 안전하다. 요청은 초당 3개 아래로 보낸다 — 같은 토큰으로 다른 동기화를 돌리면 서로
느려진다.

## 밤마다 돌리기

이 레포는 예약을 걸어 두지 않는다. cron 예:

```cron
0 4 * * * cd <레포> && git pull -q && pnpm install -s && pnpm -s build && node scripts/nightly/run.mjs --report=$HOME/nightly.json
```

GitHub Actions 로 돌리려면 `schedule` 워크플로에서 같은 명령을 부르고 위 두 값을 저장소 비밀로 넣는다. 외부 기여자의 PR 에서는
비밀이 없으므로 PR 검사에 넣지 않는다.
