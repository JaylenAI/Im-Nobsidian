import type { App } from "obsidian";
import { PluginSettingTab, SecretComponent, Setting } from "obsidian";
import {
  CONFLICT_STRATEGIES,
  DEFAULT_CONFIG,
  DEFAULT_WATCH_DEBOUNCE_MS,
  IGNORE_FILE,
  SIDECAR_SUFFIX,
  notionIdFromInput,
  parseIgnorePatterns,
  systemTimeZone,
} from "@im-nobsidian/core";
import type { NotionAccessCheck } from "@im-nobsidian/core";
import { AUTO_SYNC_INTERVAL_MINUTES, FULL_RECONCILE_INTERVAL_MINUTES } from "./constants.js";
import { CONFLICT_STRATEGY_TEXT } from "./conflict-choices.js";
import type ImNobsidianPlugin from "./main.js";
import type { FolderConnectionSettings, ImNobsidianSettings } from "./main.js";

type Direction = ImNobsidianSettings["syncDirection"];

/** 동기화 방향 — 고를 때 보이는 이름과, 막는 동작을 함께 적는다. 엔진은 막힌 방향을 조용히 건너뛴다. */
const DIRECTIONS: readonly { value: Direction; label: string }[] = [
  { value: "both", label: "양방향" },
  { value: "push", label: "Push만 (Obsidian → Notion)" },
  { value: "pull", label: "Pull만 (Notion → Obsidian)" },
];

/** 간격(초)을 사람이 읽는 말로 — 목록에 없는 예전 값(예: 45초)도 그대로 보인다. */
function intervalLabel(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60}분` : `${seconds}초`;
}

/** 원격 전체 확인 주기(초)를 사람이 읽는 말로 — 0 은 Pull 마다, 큰 값은 시간 · 일로. */
function reconcileLabel(seconds: number): string {
  if (seconds === 0) return "Pull 마다";
  if (seconds % 86400 === 0) return `${seconds / 86400}일`;
  if (seconds % 3600 === 0) return `${seconds / 3600}시간`;
  return intervalLabel(seconds);
}

/** 볼트 안 폴더 경로 — 앞뒤 빈칸과 빗금을 뗀다. */
function folderPath(value: string): string {
  return value.trim().replace(/^\/+|\/+$/g, "");
}

/**
 * 설정 화면 (U-03).
 *
 * 연결에 닿는 설정(토큰 · 루트 페이지 · 방향 · 시간대)은 창을 닫을 때 «한 번» 다시 연결한다 — 예전에는
 * 글자를 칠 때마다 상태 DB 를 닫고 다시 열었다. 자동 동기화 켜기 · 간격은 바로 걸린다 — 예전에는 다음
 * 실행까지 걸리지 않았다.
 */
export class ImNobsidianSettingTab extends PluginSettingTab {
  /** 연결 설정을 바꿨나 — 닫을 때 다시 연결한다. */
  private connectionChanged = false;

  constructor(
    app: App,
    private readonly plugin: ImNobsidianPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const { settings } = this.plugin;

    new Setting(containerEl).setName("연결").setHeading();

    new Setting(containerEl)
      .setName("Notion 토큰")
      .setDesc(
        "Notion 통합(Integration)의 토큰. Obsidian 키체인에 두어 이 기기에만 저장됩니다 — 볼트 설정 파일에는 " +
          "이름만 적힙니다. 다른 기기에서는 같은 이름으로 토큰을 한 번 더 넣으세요.",
      )
      .addComponent((el) =>
        new SecretComponent(this.app, el).setValue(settings.tokenSecret).onChange(async (value) => {
          settings.tokenSecret = secretName(value);
          await this.changeConnection();
        }),
      );

    const rootRow = new Setting(containerEl).setName("루트 페이지 ID");
    const showRoot = (value: string) => {
      const id = notionIdFromInput(value);
      rootRow.setDesc(
        id !== null
          ? `동기화할 Notion 루트 페이지 — ID ${id} 로 씁니다.`
          : value === ""
            ? "동기화할 Notion 루트 페이지 — 페이지 주소를 붙여 넣거나 주소 끝의 32자리 ID 를 넣으세요."
            : "주소나 ID 에서 Notion 페이지 ID(32자리)를 찾지 못했습니다 — 페이지 주소를 그대로 붙여 넣으세요.",
      );
      rootRow.descEl.toggleClass("mod-warning", id === null && value !== "");
    };
    showRoot(settings.rootPageId);
    rootRow.addText((text) =>
      text
        .setPlaceholder("https://www.notion.so/… 또는 페이지 ID")
        .setValue(settings.rootPageId)
        .onChange(async (value) => {
          // 주소를 붙여 넣으면 그 안의 ID 만 적는다. 알아볼 수 없는 값도 적어 두되 연결하지 않는다 — 고칠 때까지
          // 연결 상태가 그 까닭을 보인다.
          const trimmed = value.trim();
          settings.rootPageId = notionIdFromInput(trimmed) ?? trimmed;
          showRoot(trimmed);
          await this.changeConnection();
        }),
    );

    this.connectionRow(containerEl);
    this.folderConnections(containerEl);

    new Setting(containerEl).setName("동기화").setHeading();

    new Setting(containerEl)
      .setName("동기화 방향")
      .setDesc(
        "Push만이면 변경 패널의 Pull 단추가 꺼지고 명령은 까닭을 알립니다 — Pull만이면 Push 가 그렇습니다. " +
          "Sync 와 자동 동기화도 이 방향을 따릅니다.",
      )
      .addDropdown((dropdown) => {
        for (const { value, label } of DIRECTIONS) dropdown.addOption(value, label);
        dropdown.setValue(settings.syncDirection).onChange(async (value) => {
          settings.syncDirection = value as Direction;
          await this.changeConnection();
        });
      });

    new Setting(containerEl)
      .setName("Notion 에서 바꾼 제목으로 이름 바꾸기")
      .setDesc(
        "Notion 에서 페이지 제목을 바꾸면 노트 파일 이름도 바꾸고, 그 노트를 가리키던 다른 노트의 링크를 고칩니다. " +
          "끄면 파일 이름은 두고 새 제목을 frontmatter 의 title 에 적습니다.",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.renameOnTitleChange ?? false).onChange(async (value) => {
          settings.renameOnTitleChange = value;
          await this.changeConnection();
        }),
      );

    const strategyRow = new Setting(containerEl).setName("둘 다 바뀐 노트");
    const showStrategy = () =>
      strategyRow.setDesc(
        "노트와 Notion 페이지가 지난 동기화 뒤 둘 다 바뀌었을 때. " +
          CONFLICT_STRATEGY_TEXT[settings.conflictStrategy].description,
      );
    showStrategy();
    strategyRow.addDropdown((dropdown) => {
      for (const strategy of Object.keys(
        CONFLICT_STRATEGY_TEXT,
      ) as (keyof typeof CONFLICT_STRATEGY_TEXT)[])
        dropdown.addOption(strategy, CONFLICT_STRATEGY_TEXT[strategy].label);
      dropdown.setValue(settings.conflictStrategy).onChange(async (value) => {
        // 손으로 고친 data.json 의 낯선 값은 고르개가 보이지 못한다 — 엔진의 목록에 있는 것만 적는다.
        if (!(CONFLICT_STRATEGIES as readonly string[]).includes(value)) return;
        settings.conflictStrategy = value as ImNobsidianSettings["conflictStrategy"];
        showStrategy();
        await this.changeConnection();
      });
    });

    new Setting(containerEl)
      .setName("지운 것을 반대쪽에서도 지우기")
      .setDesc(
        "노트를 지우면 Notion 페이지를 휴지통으로, Notion 에서 지운 페이지의 노트는 볼트에서 지웁니다. 끄면 지운 쪽만 " +
          "사라집니다 — 볼트에서 지운 노트는 다음 Pull 이 Notion 에서 다시 받습니다.",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.deleteSync ?? true).onChange(async (value) => {
          settings.deleteSync = value;
          await this.changeConnection();
        }),
      );

    new Setting(containerEl)
      .setName("첨부 파일 올리기")
      .setDesc(
        "볼트의 PDF · 그림 · 동영상 같은 파일을 그 폴더의 Notion 페이지에 파일 블록으로 올립니다. 끄면 올리지 않습니다 — " +
          "노트 본문에 넣은 그림 · 파일은 이 설정과 상관없이 노트와 함께 올라갑니다.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(settings.syncFiles ?? DEFAULT_CONFIG.sync.syncFiles)
          .onChange(async (value) => {
            settings.syncFiles = value;
            await this.changeConnection();
          }),
      );

    new Setting(containerEl)
      .setName("DB 정의가 있는 폴더를 Notion DB 로 만들기")
      .setDesc(
        `폴더에 DB 정의 파일(…${SIDECAR_SUFFIX})이 있으면 Push 가 그 폴더를 Notion DB 로, 안의 노트를 행으로 만듭니다. ` +
          "끄면 일반 폴더처럼 페이지로 올립니다. DB 모드에서는 쓰지 않습니다.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(settings.createDatabases ?? DEFAULT_CONFIG.sync.createDatabases)
          .onChange(async (value) => {
            settings.createDatabases = value;
            await this.changeConnection();
          }),
      );

    new Setting(containerEl)
      .setName("다른 볼트에도 같은 꼴로 받기")
      .setDesc(
        "주석(%%…%%) · 접은 콜아웃 · 표 정렬처럼 Notion 에 담기지 않는 표기를 동기화 루트 아래 「_im-nobsidian」 DB 에 둡니다. " +
          "다른 기기 · 볼트가 노트를 처음 받을 때 그 표기가 함께 옵니다. 그런 표기가 있는 노트만 적어, 올릴 때 요청이 하나 늘어납니다. " +
          "DB 모드에서는 쓰지 않습니다.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(settings.metaStore ?? DEFAULT_CONFIG.sync.metaStore)
          .onChange(async (value) => {
            settings.metaStore = value;
            await this.changeConnection();
          }),
      );

    new Setting(containerEl)
      .setName("행을 옮길 때 대상 DB 에 열 더하기")
      .setDesc(
        "행 노트를 다른 DB 폴더로 옮기면 Notion 이 옮긴 행의 속성 가운데 대상 DB 에 없는 것을 열로 더합니다(기본). " +
          "끄면 열을 더하지 않습니다 — 그 값은 Notion 이 숨겨 두고 원래 DB 로 되돌리면 다시 보입니다.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue((settings.rowMoveColumns ?? DEFAULT_CONFIG.sync.rowMoveColumns) === "add")
          .onChange(async (value) => {
            settings.rowMoveColumns = value ? "add" : "omit";
            await this.changeConnection();
          }),
      );

    new Setting(containerEl)
      .setName("동기화가 쓴 페이지의 알림")
      .setDesc(
        "보내지 않으면 동기화가 고친 페이지 · @멘션 · 사람 속성으로 Notion 이 사람들에게 알림을 보내지 않습니다 — 볼트를 " +
          "새 워크스페이스로 올릴 때 행마다 알림이 가는 것을 막습니다. DB 자동화 · 리마인더는 그대로입니다.",
      )
      .addDropdown((dropdown) => {
        dropdown.addOption("silent", "보내지 않음 (기본)");
        dropdown.addOption("default", "Notion 이 정한 대로 보냄");
        dropdown
          .setValue(settings.notifications ?? DEFAULT_CONFIG.sync.notifications)
          .onChange(async (value) => {
            settings.notifications = value === "default" ? "default" : "silent";
            await this.changeConnection();
          });
      });

    new Setting(containerEl)
      .setName("Notion 요금제")
      .setDesc(
        "Notion 은 요금제마다 1분에 받는 요청 수가 다릅니다(Free · Plus 180회, Business · Enterprise 600회). " +
          "맞게 고르면 큰 동기화가 그만큼 빨라집니다. 실제보다 높게 고르면 Notion 이 잠시 요청을 막습니다.",
      )
      .addDropdown((dropdown) => {
        dropdown.addOption("standard", "Free · Plus (기본)");
        dropdown.addOption("business", "Business · Enterprise");
        dropdown
          .setValue(settings.notionPlan ?? DEFAULT_CONFIG.advanced.notionPlan)
          .onChange(async (value) => {
            settings.notionPlan = value === "business" ? "business" : "standard";
            await this.changeConnection();
          });
      });

    new Setting(containerEl)
      .setName("자동 동기화")
      .setDesc(
        `노트를 고치면 ${DEFAULT_WATCH_DEBOUNCE_MS / 1000}초 뒤에, 그리고 아래 간격마다 동기화합니다(동기화 방향을 따름). ` +
          "끄면 사이드바 단추와 명령으로만 동기화합니다.",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.autoSync).onChange(async (value) => {
          settings.autoSync = value;
          await this.plugin.saveSettings();
          if (value) this.plugin.startAutoSync();
          else this.plugin.stopAutoSync();
        }),
      );

    new Setting(containerEl)
      .setName("자동 동기화 간격")
      .setDesc("Notion 의 변경을 이 간격마다 확인합니다. 바꾸면 바로 걸립니다.")
      .addDropdown((dropdown) => {
        const choices = AUTO_SYNC_INTERVAL_MINUTES.map((minutes) => minutes * 60);
        // 예전 설정은 아무 초나 적을 수 있었다 — 목록에 없어도 지금 값을 보인다.
        if (!choices.includes(settings.autoSyncInterval)) choices.push(settings.autoSyncInterval);
        for (const seconds of choices.sort((a, b) => a - b)) {
          dropdown.addOption(String(seconds), intervalLabel(seconds));
        }
        dropdown.setValue(String(settings.autoSyncInterval)).onChange(async (value) => {
          settings.autoSyncInterval = Number(value);
          await this.plugin.saveSettings();
          this.plugin.startAutoSync();
        });
      });

    new Setting(containerEl)
      .setName("Notion 전체 확인 주기")
      .setDesc(
        "그 사이의 Pull 은 Notion 에서 바뀐 페이지 · DB 만 봅니다. Notion 에서 옮긴 페이지와 범위 밖으로 나간 페이지는 " +
          "전체 확인 때 알아봅니다 — 짧을수록 빨리 알지만 큰 볼트는 Pull 이 오래 걸립니다.",
      )
      .addDropdown((dropdown) => {
        const current = settings.fullReconcileInterval ?? DEFAULT_CONFIG.sync.fullReconcileInterval;
        const choices: number[] = FULL_RECONCILE_INTERVAL_MINUTES.map((minutes) => minutes * 60);
        if (!choices.includes(current)) choices.push(current);
        for (const seconds of choices.sort((a, b) => a - b))
          dropdown.addOption(String(seconds), reconcileLabel(seconds));
        dropdown.setValue(String(current)).onChange(async (value) => {
          settings.fullReconcileInterval = Number(value);
          await this.changeConnection();
        });
      });

    new Setting(containerEl).setName("동기화 범위").setHeading();
    this.pathPatterns(containerEl, "", settings);
    new Setting(containerEl)
      .setName("Obsidian 에서만 쓰는 것은 빼기")
      .setDesc(
        "Canvas · Excalidraw 그림과 템플릿 폴더(템플릿 · Templater 설정의 폴더)를 동기화하지 않습니다 — Notion 에서 그릴 수도 " +
          "쓸 수도 없습니다. 모든 연결에 같습니다. 이미 동기화한 것을 빼도 Notion 페이지는 지우지 않습니다.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(settings.excludeObsidianOnly ?? DEFAULT_CONFIG.paths.excludeObsidianOnly)
          .onChange(async (value) => {
            settings.excludeObsidianOnly = value;
            await this.changeConnection();
          }),
      );

    this.databaseSettings(containerEl);

    new Setting(containerEl).setName("변환").setHeading();

    new Setting(containerEl)
      .setName("첨부 폴더")
      .setDesc(
        `Notion 에서 받은 그림 · 파일을 둘 볼트 폴더(볼트 연결 기준). 비우면 「${DEFAULT_CONFIG.paths.attachments}」. ` +
          "바꿔도 이미 받은 파일은 옮기지 않습니다.",
      )
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_CONFIG.paths.attachments)
          .setValue(
            settings.attachments === DEFAULT_CONFIG.paths.attachments ? "" : settings.attachments,
          )
          .onChange(async (value) => {
            settings.attachments = folderPath(value) || DEFAULT_CONFIG.paths.attachments;
            await this.changeConnection();
          }),
      );

    new Setting(containerEl)
      .setName("Notion 의 그림 받기")
      .setDesc(
        "Notion 에 올린 그림을 첨부 폴더로 받아 노트에 볼트 경로로 적습니다. 끄면 Notion 의 주소를 그대로 둡니다 — 그 " +
          "주소는 한 시간쯤 뒤 열리지 않습니다. 외부 주소(https://…)로 넣은 그림은 켜도 받지 않고, PDF 같은 파일은 꺼도 받습니다.",
      )
      .addToggle((toggle) =>
        toggle.setValue(settings.downloadMedia ?? true).onChange(async (value) => {
          settings.downloadMedia = value;
          await this.changeConnection();
        }),
      );

    new Setting(containerEl)
      .setName("날짜시각 시간대")
      .setDesc(
        "Notion 날짜시각 속성을 노트에 적고 보낼 때 쓰는 시간대. 바꿔도 이미 적힌 시각은 고치지 않고, " +
          "고치지 않은 날짜는 다시 보내지 않습니다 — 새로 받거나 고친 날짜부터 이 시간대를 씁니다.",
      )
      .addDropdown((dropdown) => {
        dropdown.addOption("", `이 컴퓨터의 시간대 (${systemTimeZone()})`);
        const zones = Intl.supportedValuesOf("timeZone");
        if (settings.timeZone && !zones.includes(settings.timeZone))
          zones.unshift(settings.timeZone);
        for (const zone of zones) dropdown.addOption(zone, zone);
        dropdown.setValue(settings.timeZone).onChange(async (value) => {
          settings.timeZone = value;
          await this.changeConnection();
        });
      });

    new Setting(containerEl).setName("고급").setHeading();

    new Setting(containerEl)
      .setName("Notion Markdown API 쓰기")
      .setDesc(
        "본문을 Notion 의 Markdown API 로 주고받습니다(권장). 끄면 블록 API 로만 주고받습니다 — 요청이 많아 느리고, " +
          "Markdown API 가 거절하는 페이지를 따로 살펴볼 때만 끄세요.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(settings.preferMarkdownApi ?? DEFAULT_CONFIG.conversion.preferMarkdownApi)
          .onChange(async (value) => {
            settings.preferMarkdownApi = value;
            await this.changeConnection();
          }),
      );

    new Setting(containerEl)
      .setName("Notion 마크다운 v2")
      .setDesc(
        "Markdown API 의 새 형식(v2)으로 주고받습니다(기본). Notion 은 옛 형식(v1)을 곧 받지 않습니다 — 노트는 어느 쪽이든 " +
          "같게 받고 보냅니다. 끄면 옛 형식을 받는 옛 API 판으로 말합니다.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(
            (settings.markdownVersion ?? DEFAULT_CONFIG.conversion.markdownVersion) === "v2",
          )
          .onChange(async (value) => {
            settings.markdownVersion = value ? "v2" : "v1";
            await this.changeConnection();
          }),
      );
  }

  /** 닫을 때 — 연결 설정이 바뀌었으면 한 번 다시 연결한다. */
  hide(): void {
    if (!this.connectionChanged) return;
    this.connectionChanged = false;
    void this.plugin.initOrchestrator();
  }

  private async changeConnection(): Promise<void> {
    this.connectionChanged = true;
    this.refreshConnection();
    await this.plugin.saveSettings();
  }

  /** 연결 상태 — 동기화가 막히는 까닭을 여기서도 보인다. 다시 연결은 바꾼 설정을 바로 건다. */
  private connectionRow(containerEl: HTMLElement): void {
    const row = new Setting(containerEl).setName("연결 상태");
    const show = () => {
      const { ready, message } = this.plugin.connectionStatus();
      row.setDesc(
        this.connectionChanged ? "바꾼 설정은 이 창을 닫거나 다시 연결하면 걸립니다." : message,
      );
      row.descEl.toggleClass("mod-warning", !ready && !this.connectionChanged);
    };
    show();
    row.addButton((button) =>
      button.setButtonText("다시 연결").onClick(async () => {
        button.setDisabled(true);
        this.connectionChanged = false;
        await this.plugin.initOrchestrator();
        button.setDisabled(false);
        show();
      }),
    );
    this.accessButton(row, () => this.plugin.checkNotionAccess());
    this.refreshConnection = show;
  }

  /**
   * 「Notion 확인」 — 토큰 · 루트 페이지를 Notion 에 물어 그 줄의 설명에 적는다. 바꾼 연결 설정이 있으면 먼저 건다 —
   * 옛 설정을 확인하면 고친 것이 맞는지 알 수 없다.
   */
  private accessButton(row: Setting, check: () => Promise<NotionAccessCheck>): void {
    row.addButton((button) =>
      button.setButtonText("Notion 확인").onClick(async () => {
        button.setDisabled(true);
        if (this.connectionChanged) {
          this.connectionChanged = false;
          await this.plugin.initOrchestrator();
        }
        row.setDesc("Notion 에 묻는 중...");
        const { ok, lines } = await check();
        button.setDisabled(false);
        row.setDesc(lines.join(" "));
        row.descEl.toggleClass("mod-warning", !ok);
      }),
    );
  }

  /** 연결 상태 줄을 다시 그린다 — 연결 설정을 바꾸면 「닫으면 걸립니다」 로 바뀐다. */
  private refreshConnection: () => void = () => {};

  /**
   * 볼트 안 폴더 연결(ADR-038) — 폴더마다 다른 Notion 워크스페이스(토큰 · 루트 페이지)로 동기화한다. 폴더는
   * 볼트의 폴더에서 고른다. 다른 연결이 이미 노트를 동기화하는 폴더는 고를 수 없다 — 따로 연결하면 그 연결이
   * 그 노트들을 지운 것으로 본다.
   */
  private folderConnections(containerEl: HTMLElement): void {
    const { settings } = this.plugin;
    const connections = (settings.connections ??= []);

    new Setting(containerEl)
      .setName("폴더 연결")
      .setDesc(
        "볼트 안 폴더 하나를 다른 Notion 워크스페이스와 따로 동기화합니다 — 회사 · 개인 워크스페이스를 한 볼트에 " +
          "둘 때. 그 폴더는 볼트 연결이 비켜 갑니다. 연결 사이의 위키링크는 Notion 링크가 되지 않습니다.",
      )
      .setHeading();

    connections.forEach((connection, index) =>
      this.folderConnection(containerEl, connection, index),
    );

    const configured = new Set(connections.map((c) => c.folder));
    const cliOnly = this.plugin.knownConnectionFolders.filter(
      (f) => f !== "" && !configured.has(f),
    );
    if (cliOnly.length > 0) {
      new Setting(containerEl)
        .setName("CLI 로 만든 연결")
        .setDesc(
          `${cliOnly.join(", ")} — 플러그인은 동기화하지 않고 비켜 갑니다. 여기에 같은 폴더를 추가하면 플러그인도 ` +
            "그 연결(같은 상태 DB)로 동기화합니다.",
        );
    }

    const choices = this.folderChoices(null);
    const add = new Setting(containerEl)
      .setName("폴더 연결 추가")
      .setDesc(
        choices.length > 0
          ? "추가한 뒤 그 폴더의 Notion 토큰과 루트 페이지를 넣으세요."
          : "고를 수 있는 폴더가 없습니다 — 아직 동기화하지 않은 폴더를 먼저 만드세요.",
      );
    add.addButton((button) =>
      button
        .setButtonText("추가")
        .setDisabled(choices.length === 0)
        .onClick(async () => {
          connections.push({ folder: choices[0]!, tokenSecret: "", rootPageId: "" });
          await this.changeConnection();
          this.display();
        }),
    );
  }

  /** 폴더 연결 하나 — 폴더 · 토큰 · 루트 페이지 · 상태 · 지우기. */
  private folderConnection(
    containerEl: HTMLElement,
    connection: FolderConnectionSettings,
    index: number,
  ): void {
    const connections = this.plugin.settings.connections!;
    const tracked = this.plugin.trackedNotesUnder(connection.folder);
    const folderRow = new Setting(containerEl).setName(`폴더 연결 ${index + 1}`);
    const status = () => {
      if (tracked !== null && tracked > 0) {
        return (
          `이 폴더를 맡은 연결이 노트 ${tracked}개를 이미 동기화하고 있어 따로 연결하지 않습니다 — 다른 폴더를 ` +
          "고르세요."
        );
      }
      if (this.connectionChanged) return "바꾼 설정은 이 창을 닫거나 다시 연결하면 걸립니다.";
      return this.plugin.folderConnectionStatus(connection.folder).message;
    };
    const ready = () => this.plugin.folderConnectionStatus(connection.folder).ready;
    folderRow.setDesc(status());
    folderRow.descEl.toggleClass("mod-warning", !this.connectionChanged && !ready());
    folderRow.addDropdown((dropdown) => {
      for (const folder of this.folderChoices(connection.folder))
        dropdown.addOption(folder, folder);
      dropdown.setValue(connection.folder).onChange(async (value) => {
        connection.folder = value;
        await this.changeConnection();
        this.display();
      });
    });
    this.accessButton(folderRow, () => this.plugin.checkNotionAccess(connection.folder));
    folderRow.addButton((button) =>
      button
        .setButtonText("지우기")
        .setWarning()
        .onClick(async () => {
          connections.splice(index, 1);
          await this.changeConnection();
          this.display();
        }),
    );

    new Setting(containerEl)
      .setName(`폴더 연결 ${index + 1} — Notion 토큰`)
      .setDesc("이 폴더를 동기화할 워크스페이스의 통합 토큰 — 키체인에 둡니다.")
      .addComponent((el) =>
        new SecretComponent(this.app, el)
          .setValue(connection.tokenSecret)
          .onChange(async (value) => {
            connection.tokenSecret = secretName(value);
            await this.changeConnection();
          }),
      );

    new Setting(containerEl)
      .setName(`폴더 연결 ${index + 1} — 루트 페이지 ID`)
      .setDesc("이 폴더의 노트를 둘 Notion 페이지 — 주소를 붙여 넣어도 됩니다.")
      .addText((text) =>
        text
          .setPlaceholder("https://www.notion.so/… 또는 페이지 ID")
          .setValue(connection.rootPageId)
          .onChange(async (value) => {
            const trimmed = value.trim();
            connection.rootPageId = notionIdFromInput(trimmed) ?? trimmed;
            await this.changeConnection();
          }),
      );

    this.pathPatterns(containerEl, `폴더 연결 ${index + 1} — `, connection);
  }

  /**
   * Notion DB — DB 모드(`notion.parentMode: database`)와 루트 페이지 밖에서 더 받는 DB(`notion.databases`). 둘 다 볼트
   * 연결의 설정이다 — 폴더 연결은 제 루트 페이지만 동기화한다. 루트 페이지 아래의 DB 는 적지 않아도 받는다.
   */
  private databaseSettings(containerEl: HTMLElement): void {
    const { settings } = this.plugin;
    new Setting(containerEl).setName("Notion DB").setHeading();

    const modeRow = new Setting(containerEl).setName("DB 모드");
    const showMode = (value: string) => {
      const id = notionIdFromInput(value);
      modeRow.setDesc(
        id !== null
          ? `볼트 연결의 노트를 Notion DB ${id} 의 행으로 둡니다 — frontmatter 가 그 DB 의 속성이 됩니다.`
          : value === ""
            ? "비우면 노트를 루트 페이지 아래 페이지로 둡니다(기본). DB 주소를 넣으면 노트를 그 DB 의 행으로 둡니다 — " +
              "이미 동기화한 볼트라면 바꾸기 전에 새 볼트에서 먼저 해 보세요."
            : "주소나 ID 에서 Notion DB ID(32자리)를 찾지 못했습니다 — 페이지 모드로 동기화합니다.",
      );
      modeRow.descEl.toggleClass("mod-warning", id === null && value !== "");
    };
    showMode(settings.databaseId ?? "");
    modeRow.addText((text) =>
      text
        .setPlaceholder("https://www.notion.so/… 또는 DB ID")
        .setValue(settings.databaseId ?? "")
        .onChange(async (value) => {
          const trimmed = value.trim();
          settings.databaseId = notionIdFromInput(trimmed) ?? trimmed;
          showMode(trimmed);
          await this.changeConnection();
        }),
    );

    const databases = (settings.databases ??= []);
    databases.forEach((database, index) => {
      const name = `더 받는 DB ${index + 1}`;
      const idRow = new Setting(containerEl).setName(name);
      const showId = () => {
        const id = notionIdFromInput(database.databaseId);
        idRow.setDesc(
          id === null
            ? "Notion DB 주소나 ID 를 넣으세요 — 비어 있거나 알아볼 수 없으면 이 줄은 쓰지 않습니다."
            : database.localFolder === ""
              ? "행 노트를 둘 볼트 폴더를 아래에 적으세요 — 비어 있으면 이 줄은 쓰지 않습니다."
              : `DB ${id} 의 행을 「${database.localFolder}」 폴더에 둡니다.`,
        );
        idRow.descEl.toggleClass("mod-warning", id === null || database.localFolder === "");
      };
      showId();
      idRow.addText((text) =>
        text
          .setPlaceholder("https://www.notion.so/… 또는 DB ID")
          .setValue(database.databaseId)
          .onChange(async (value) => {
            const trimmed = value.trim();
            database.databaseId = notionIdFromInput(trimmed) ?? trimmed;
            showId();
            await this.changeConnection();
          }),
      );
      idRow.addButton((button) =>
        button
          .setButtonText("지우기")
          .setWarning()
          .onClick(async () => {
            databases.splice(index, 1);
            await this.changeConnection();
            this.display();
          }),
      );
      new Setting(containerEl)
        .setName(`${name} — 볼트 폴더`)
        .setDesc(
          "볼트 연결 기준 경로. 없으면 Pull 이 만듭니다. 지워도 이미 받은 노트는 볼트에 남습니다.",
        )
        .addText((text) =>
          text
            .setPlaceholder("Projects/Tasks")
            .setValue(database.localFolder)
            .onChange(async (value) => {
              database.localFolder = folderPath(value);
              showId();
              await this.changeConnection();
            }),
        );
    });

    new Setting(containerEl)
      .setName("더 받는 DB 추가")
      .setDesc(
        "루트 페이지 밖에 있는 Notion DB 를 볼트 폴더로 받습니다 — 그 DB 를 통합(Integration)에 공유해 두세요. 루트 " +
          "페이지 아래의 DB 는 추가하지 않아도 받습니다.",
      )
      .addButton((button) =>
        button.setButtonText("추가").onClick(async () => {
          databases.push({ databaseId: "", localFolder: "" });
          await this.changeConnection();
          this.display();
        }),
      );
  }

  /**
   * 동기화할 경로의 포함 · 제외 패턴 — CLI 의 `paths.include` · `paths.exclude` 와 같은 규칙이다. 한 줄에 하나,
   * `#` 로 시작하는 줄은 주석. 연결 폴더 기준 경로이고, 그 폴더의 `.im-nobsidian-ignore` 도 함께 뺀다.
   */
  private pathPatterns(
    containerEl: HTMLElement,
    prefix: string,
    target: { includePaths?: string[]; excludePaths?: string[] },
  ): void {
    const area = (
      name: string,
      desc: string,
      placeholder: string,
      key: "includePaths" | "excludePaths",
    ) =>
      new Setting(containerEl)
        .setName(`${prefix}${name}`)
        .setDesc(desc)
        .addTextArea((text) =>
          text
            .setPlaceholder(placeholder)
            .setValue((target[key] ?? []).join("\n"))
            .onChange(async (value) => {
              target[key] = parseIgnorePatterns(value);
              await this.changeConnection();
            }),
        );
    area(
      "포함 패턴",
      "이 패턴에 맞는 노트 · 첨부만 동기화합니다 — 한 줄에 하나. 비우면 전부. 예: `Work/**/*.md` 는 Work 아래 노트만.",
      "Work/**/*.md",
      "includePaths",
    );
    area(
      "제외 패턴",
      `이 패턴에 맞는 노트 · 폴더는 동기화하지 않습니다 — 한 줄에 하나. 폴더의 ${IGNORE_FILE} 에 적은 것도 뺍니다. ` +
        "이미 동기화한 노트를 빼도 Notion 페이지는 지우지 않습니다.",
      "Private\ntemplates/\n*.pdf",
      "excludePaths",
    );
  }

  /**
   * 폴더 연결이 고를 수 있는 폴더 — 볼트의 폴더 중 점 폴더 · 다른 폴더 연결 · 다른 연결이 노트를 동기화하는
   * 폴더를 뺀 것. `current` 는 지금 고른 값이라 빼지 않는다(밖에서 고쳐 넣은 값도 보인다).
   */
  private folderChoices(current: string | null): string[] {
    const taken = new Set(
      (this.plugin.settings.connections ?? []).map((c) => c.folder).filter((f) => f !== current),
    );
    const folders = this.app.vault
      .getAllFolders(false)
      .map((folder) => folder.path)
      .filter(
        (path) =>
          path === current ||
          (!path.split("/").some((part) => part.startsWith(".")) &&
            !taken.has(path) &&
            !this.plugin.trackedNotesUnder(path)),
      )
      .sort((a, b) => a.localeCompare(b));
    return current !== null && !folders.includes(current) ? [current, ...folders] : folders;
  }
}

/**
 * 키체인 칸의 값 — Obsidian 1.16 부터 칸을 비우면 `null` 을 준다(그 전 타입은 `string`). 비운 칸은 «토큰 없음» 이다.
 */
function secretName(value: string | null): string {
  return value ?? "";
}
