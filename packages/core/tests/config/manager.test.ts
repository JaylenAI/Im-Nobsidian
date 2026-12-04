import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, readFile, writeFile, mkdir, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigManager } from "../../src/config/manager.js";
import { DEFAULT_CONFIG } from "../../src/types/config.js";
import { getLogger, setLogger } from "../../src/utils/logger.js";

describe("ConfigManager", () => {
  let tempDir: string;
  let manager: ConfigManager;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "im-nobsidian-config-"));
    manager = new ConfigManager(tempDir);
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  describe("configDir / configPath / dbPath", () => {
    it("경로 올바르게 반환", () => {
      expect(manager.configDir).toBe(join(tempDir, ".im-nobsidian"));
      expect(manager.configPath).toBe(join(tempDir, ".im-nobsidian/config.json"));
      expect(manager.dbPath).toBe(join(tempDir, ".im-nobsidian/sync.db"));
    });
  });

  describe("init", () => {
    it("설정 파일 생성", async () => {
      const config = await manager.init({
        token: "ntn_test_token_12345",
        rootPageId: "abc-123",
      });

      expect(config.notion.token).toBe("ntn_test_token_12345");
      expect(config.notion.rootPageId).toBe("abc-123");

      const raw = await readFile(manager.configPath, "utf-8");
      const saved = JSON.parse(raw);
      expect(saved.notion.token).toBe("ntn_test_token_12345");
    });

    it(".gitignore에 .im-nobsidian/ 추가", async () => {
      await manager.init({ token: "ntn_test_init", rootPageId: "root" });

      const gitignore = await readFile(join(tempDir, ".gitignore"), "utf-8");
      expect(gitignore).toContain(".im-nobsidian/");
    });

    // Windows 는 chmod 로 읽기를 막지 못한다(쓰기 금지만 바뀐다).
    it.skipIf(process.platform === "win32")("읽지 못한 .gitignore 는 덮지 않는다", async () => {
      const gitignore = join(tempDir, ".gitignore");
      await writeFile(gitignore, "node_modules/\n");
      await chmod(gitignore, 0o200);

      await expect(manager.init({ token: "ntn_test_perm", rootPageId: "root" })).rejects.toThrow(
        "EACCES",
      );

      await chmod(gitignore, 0o600);
      expect(await readFile(gitignore, "utf-8")).toBe("node_modules/\n");
    });

    it("기존 .gitignore에 추가 (중복 안 함)", async () => {
      await writeFile(join(tempDir, ".gitignore"), "node_modules/\n.im-nobsidian/\n");
      await manager.init({ token: "ntn_test_dup", rootPageId: "root" });

      const gitignore = await readFile(join(tempDir, ".gitignore"), "utf-8");
      const count = (gitignore.match(/\.im-nobsidian\//g) ?? []).length;
      expect(count).toBe(1);
    });
  });

  describe("load", () => {
    it("저장된 설정 로드", async () => {
      await manager.init({ token: "ntn_test_load", rootPageId: "page-id" });

      const freshManager = new ConfigManager(tempDir);
      const config = await freshManager.load();

      expect(config.notion.token).toBe("ntn_test_load");
      expect(config.notion.rootPageId).toBe("page-id");
    });

    it("아무것도 바꾸지 않던 옛 설정은 버리고, 바꾸려고 적은 것만 알린다", async () => {
      const previous = getLogger();
      const warn = vi.fn();
      setLogger({ ...previous, warn });
      try {
        // 예전 init 이 적던 기본값 그대로 — 알리지 않는다
        await manager.init({ token: "ntn_test_retired", rootPageId: "page-id" });
        const written = JSON.parse(await readFile(manager.configPath, "utf-8"));
        written.conversion = {
          ...written.conversion,
          preserveMarkers: true,
          frontmatterMapping: true,
        };
        await writeFile(manager.configPath, JSON.stringify(written), "utf-8");
        const config = await new ConfigManager(tempDir).load();
        expect(config.conversion).not.toHaveProperty("preserveMarkers");
        expect(warn).not.toHaveBeenCalled();

        written.notion.workspaceId = "ws";
        written.conversion.frontmatterMapping = false;
        // DB 줄의 제목 속성 기본값은 알리지 않고, 바꾼 것 · 속성 짝짓기는 알린다
        written.notion.databases = [
          { databaseId: "db-a", localFolder: "A", titleProperty: "Name" },
          {
            databaseId: "db-b",
            localFolder: "B",
            titleProperty: "이름",
            propertyMapping: { a: "b" },
          },
        ];
        await writeFile(manager.configPath, JSON.stringify(written), "utf-8");
        const loaded = await new ConfigManager(tempDir).load();
        expect(loaded.notion).not.toHaveProperty("workspaceId");
        expect(loaded.notion.databases[1]).toEqual({ databaseId: "db-b", localFolder: "B" });
        expect(warn.mock.calls.map(([line]) => line)).toEqual([
          expect.stringContaining("notion.workspaceId"),
          expect.stringContaining("conversion.frontmatterMapping"),
          expect.stringContaining("notion.databases[1].propertyMapping"),
          expect.stringContaining("notion.databases[1].titleProperty"),
        ]);
      } finally {
        setLogger(previous);
      }
    });

    it("설정 파일 없으면 에러", async () => {
      await expect(manager.load()).rejects.toThrow("설정 파일을 찾을 수 없습니다");
    });

    // Windows 는 chmod 로 읽기를 막지 못한다(쓰기 금지만 바뀐다).
    it.skipIf(process.platform === "win32")(
      "있는데 읽지 못하면 「찾을 수 없음」 이 아니라 읽지 못한 까닭",
      async () => {
        await manager.init({ token: "ntn_test_perm", rootPageId: "page-id" });
        await chmod(manager.configPath, 0o200);

        const load = new ConfigManager(tempDir).load();
        await expect(load).rejects.toThrow("설정 파일을 읽지 못했습니다");
        await expect(load).rejects.toThrow("EACCES");
      },
    );
  });

  describe("save", () => {
    it("설정 저장", async () => {
      const config = {
        ...DEFAULT_CONFIG,
        notion: { token: "ntn_saved", rootPageId: "saved-root" },
      };

      await manager.save(config);

      const raw = await readFile(manager.configPath, "utf-8");
      expect(JSON.parse(raw).notion.token).toBe("ntn_saved");
    });
  });

  describe("getConfig", () => {
    it("load 전에 호출하면 에러", () => {
      expect(() => manager.getConfig()).toThrow("설정이 로드되지 않았습니다");
    });

    it("load 후에는 설정 반환", async () => {
      await manager.init({ token: "ntn_get", rootPageId: "get-root" });
      await manager.load();
      const config = manager.getConfig();
      expect(config.notion.token).toBe("ntn_get");
    });
  });

  describe("isInitialized", () => {
    it("초기화 안 된 상태 false", async () => {
      expect(await manager.isInitialized()).toBe(false);
    });

    it("초기화 후 true", async () => {
      await manager.init({ token: "ntn_check", rootPageId: "check" });
      expect(await manager.isInitialized()).toBe(true);
    });
  });
});

describe("요청 속도 설정 (0.23)", () => {
  it("예전 rateLimitIntervalMs 는 버리고, 기본값이 아닌 값만 알린다 · 요금제 기본은 standard", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nobsi-rate-"));
    const previous = getLogger();
    const warn = vi.fn();
    setLogger({ ...previous, warn });
    try {
      const m = new ConfigManager(dir);
      await m.init({ token: "ntn_test_rate", rootPageId: "page-id" });
      const written = JSON.parse(await readFile(m.configPath, "utf-8"));
      written.advanced = { ...written.advanced, rateLimitIntervalMs: 350 };
      await writeFile(m.configPath, JSON.stringify(written), "utf-8");
      const config = await new ConfigManager(dir).load();
      expect(config.advanced).not.toHaveProperty("rateLimitIntervalMs");
      expect(config.advanced.notionPlan).toBe("standard");
      expect(warn).not.toHaveBeenCalled();

      written.advanced.rateLimitIntervalMs = 1000;
      await writeFile(m.configPath, JSON.stringify(written), "utf-8");
      await new ConfigManager(dir).load();
      expect(warn.mock.calls.map(([line]) => line)).toEqual([
        expect.stringContaining("advanced.rateLimitIntervalMs"),
      ]);
    } finally {
      setLogger(previous);
      await rm(dir, { recursive: true, force: true });
    }
  });
});
