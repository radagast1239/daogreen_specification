/**
 * T-04 regression: на СОВЕРШЕННО НОВОЙ БД схема должна быть writer-ready
 * уже после ПЕРВОГО процесса — второй старт не требуется.
 *
 * Root cause (было): в migrateDb() вызов
 *   addCol("material_price_history", "changed_by", ...)
 * стоял ДО CREATE TABLE material_price_history. addCol fail-soft для
 * несуществующей таблицы (`if (!cols.length) return;`), поэтому на новой БД
 * колонка молча не добавлялась, и настоящий logPriceChange() падал с
 * "table material_price_history has no column named changed_by".
 *
 * Каждый «старт» — ОТДЕЛЬНЫЙ процесс (tests/helpers/dbBootWorker.mjs), потому что
 * backend/src/db.js держит module-level singleton (dbInstance + schemaReady).
 * Используется РЕАЛЬНЫЙ init path и РЕАЛЬНЫЕ сервисы, не имитация SQL.
 *
 * Все БД — временные. Production DB не используется.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync, spawn } from "child_process";
import { DatabaseSync } from "node:sqlite";

const root = path.resolve(".");
const worker = path.join(root, "tests/helpers/dbBootWorker.mjs");

const tempRoot = path.join(
  os.tmpdir(),
  `daogreen-fresh-db-schema-${Date.now()}-${Math.random().toString(16).slice(2)}`,
);

beforeAll(() => fs.mkdirSync(tempRoot, { recursive: true }));
afterAll(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

let dbSeq = 0;
/** Путь к новой (несуществующей) временной БД. */
function freshDbPath(label) {
  dbSeq += 1;
  const dir = path.join(tempRoot, `${label}-${dbSeq}`);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "daogreen.db");
}

/** Один старт приложения в отдельном процессе. */
function boot(dbPath, scenario, { bootMode = "lazy", expectOk = true } = {}) {
  const r = spawnSync(process.execPath, [worker, scenario], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, DATABASE_PATH: dbPath, BOOT_MODE: bootMode },
  });
  const line = String(r.stdout || "").trim().split("\n").pop() || "";
  let payload;
  try {
    payload = JSON.parse(line);
  } catch {
    throw new Error(
      `boot(${scenario}) did not return JSON.\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`,
    );
  }
  if (expectOk && !payload.ok) {
    throw new Error(`boot(${scenario}) failed: ${payload.error}\n${payload.stack}`);
  }
  return payload;
}

/** Схема как множество нормализованных DDL-строк — для сравнения «до/после». */
function schemaKey(schema) {
  return schema.map((o) => `${o.type}|${o.name}|${o.sql}`).sort().join("\n");
}

/** Старая (pre-fix) DDL material_price_history — БЕЗ changed_by. */
const LEGACY_PRICE_HISTORY_DDL = `
  CREATE TABLE IF NOT EXISTS material_price_history (
    id TEXT PRIMARY KEY,
    material_id TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
    old_price REAL NOT NULL DEFAULT 0,
    new_price REAL NOT NULL DEFAULT 0,
    source TEXT DEFAULT 'manual',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`;

/**
 * Базовая DDL materials из initDb(). В реальной старой БД таблица уже такая:
 * CREATE TABLE IF NOT EXISTS не досоздаёт колонки, поэтому фикстура обязана
 * повторять базовую схему целиком, иначе тест ловит артефакт фикстуры,
 * а не поведение миграции.
 */
const BASE_MATERIALS_DDL = `
  CREATE TABLE IF NOT EXISTS materials (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    unit TEXT NOT NULL DEFAULT 'шт.',
    base_price REAL NOT NULL DEFAULT 0,
    default_qty REAL NOT NULL DEFAULT 1,
    module TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Прочее',
    subcategory TEXT DEFAULT '',
    item_type TEXT NOT NULL DEFAULT 'material',
    supplier TEXT DEFAULT '',
    link TEXT DEFAULT '',
    link_alt TEXT DEFAULT '',
    photo_url TEXT DEFAULT '',
    vat_rate REAL DEFAULT 0,
    vat_included INTEGER NOT NULL DEFAULT 0,
    client_note TEXT DEFAULT '',
    tech_note TEXT DEFAULT '',
    internal_note TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    needs_approval INTEGER NOT NULL DEFAULT 0,
    is_consumable INTEGER NOT NULL DEFAULT 0,
    is_spare_part INTEGER NOT NULL DEFAULT 0,
    client_visible_default INTEGER NOT NULL DEFAULT 1,
    responsible TEXT DEFAULT 'general',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`;

/**
 * Фикстура «старая существующая БД»: material_price_history есть, changed_by нет.
 * historyRows — сколько строк истории положить (в т.ч. legacy/NULL-значения).
 */
function makeLegacyDb(dbPath, { historyRows = 0, withIndex = true, legacyNulls = false } = {}) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const d = new DatabaseSync(dbPath);
  d.exec("PRAGMA journal_mode = WAL");
  d.exec(BASE_MATERIALS_DDL);
  d.exec(LEGACY_PRICE_HISTORY_DDL);
  if (withIndex) {
    d.exec("CREATE INDEX IF NOT EXISTS idx_price_history_mat ON material_price_history(material_id);");
  }
  d.prepare(
    "INSERT INTO materials (id,name,unit,base_price,default_qty,module,category) VALUES (?,?,?,?,?,?,?)",
  ).run("m_legacy", "Legacy material", "шт.", 100, 1, "test", "Прочее");

  const ins = d.prepare(
    `INSERT INTO material_price_history (id, material_id, old_price, new_price, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 0; i < historyRows; i += 1) {
    ins.run(
      `ph_legacy_${String(i).padStart(3, "0")}`,
      "m_legacy",
      i,
      i + 1,
      legacyNulls && i % 3 === 0 ? null : "manual",
      `2026-01-01 00:${String(i % 60).padStart(2, "0")}:00`,
    );
  }
  d.close();
}

/** Прямое чтение схемы файла БД без запуска приложения. */
function inspectDb(dbPath) {
  const d = new DatabaseSync(dbPath);
  const cols = d.prepare("PRAGMA table_info(material_price_history)").all().map((c) => c.name);
  const objects = d
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
    .all();
  const tables = objects.filter((o) => o.type === "table").map((o) => o.name);
  const count = tables.includes("material_price_history")
    ? d.prepare("SELECT COUNT(*) AS n FROM material_price_history").get().n
    : null;
  const rows = tables.includes("material_price_history")
    ? d.prepare("SELECT * FROM material_price_history ORDER BY id").all()
    : [];
  const integrity = d.prepare("PRAGMA integrity_check").all().map((r) => r.integrity_check);
  const fk = d.prepare("PRAGMA foreign_key_check").all();
  d.close();
  return { cols, tables, objects, count, rows, integrity, fk };
}

// ---------------------------------------------------------------------------
// 7. FRESH DB — ONE PROCESS (ключевой regression)
// ---------------------------------------------------------------------------
describe("fresh DB — schema is writer-ready after ONE process", () => {
  it("создаёт material_price_history с changed_by за один старт", () => {
    const dbPath = freshDbPath("fresh-init");
    const r = boot(dbPath, "init");
    expect(r.hasChangedBy).toBe(true);
    expect(r.priceHistoryColumns).toEqual(
      expect.arrayContaining([
        "id",
        "material_id",
        "old_price",
        "new_price",
        "source",
        "created_at",
        "changed_by",
      ]),
    );
  });

  it(
    "один процесс: создать материал → изменить цену → logPriceChange → прочитать историю",
    () => {
      const dbPath = freshDbPath("fresh-writer");
      const r = boot(dbPath, "writerFreshBoot");

      // no SQL error — boot() бросил бы исключение
      expect(r.ok).toBe(true);

      // row created
      expect(r.rawRows).toHaveLength(1);
      const raw = r.rawRows[0];

      expect(raw.material_id).toBe("m_fresh_boot");
      expect(raw.old_price).toBe(100);
      expect(raw.new_price).toBe(250);
      expect(raw.source).toBe("manual");
      expect(raw.changed_by).toBe("tester@daogreen");
      expect(raw.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

      // reader DTO
      expect(r.history).toHaveLength(1);
      expect(r.history[0]).toMatchObject({
        oldPrice: 100,
        newPrice: 250,
        source: "manual",
        changedBy: "tester@daogreen",
      });
      expect(r.basePriceAfter).toBe(250);
    },
    60000,
  );

  it("тот же контракт для explicit-init старта (как backend/src/index.js)", () => {
    const dbPath = freshDbPath("fresh-writer-explicit");
    const r = boot(dbPath, "writerFreshBoot", { bootMode: "explicit" });
    expect(r.rawRows).toHaveLength(1);
    expect(r.rawRows[0].changed_by).toBe("tester@daogreen");
  });
});

// ---------------------------------------------------------------------------
// 8. SECOND START IDEMPOTENCE + STARTUP x10
// ---------------------------------------------------------------------------
describe("second start idempotence", () => {
  it(
    "10 последовательных стартов: схема стабильна, дублей нет, история сохраняется",
    () => {
      const dbPath = freshDbPath("idempotence");

      const first = boot(dbPath, "writerFreshBoot");
      expect(first.rawRows).toHaveLength(1);

      const baseline = boot(dbPath, "inventory");
      const baselineSchema = schemaKey(baseline.schema);

      let expectedRows = 1;
      for (let i = 0; i < 10; i += 1) {
        const r = boot(dbPath, "writerExistingDb");
        expectedRows += 1;

        // duplicate column errors отсутствуют (иначе boot бросил бы)
        expect(r.priceHistoryColumns).toEqual(baseline.priceHistoryColumns);

        // schema unchanged (в т.ч. индексы не дублируются)
        expect(schemaKey(r.schema)).toBe(baselineSchema);

        // прошлые строки сохраняются, новый write работает
        expect(r.historyCount).toBe(expectedRows);
      }

      const after = boot(dbPath, "inventory");
      expect(schemaKey(after.schema)).toBe(baselineSchema);
      expect(after.integrity).toEqual(["ok"]);
      expect(after.foreignKeyViolations).toEqual([]);

      // индексы существуют ровно в одном экземпляре
      const idx = after.schema.filter((o) => o.name === "idx_price_history_mat");
      expect(idx).toHaveLength(1);
    },
    300000,
  );
});

// ---------------------------------------------------------------------------
// 9 + 11. EXISTING OLD DB UPGRADE (empty / populated / legacy NULL)
// ---------------------------------------------------------------------------
describe("legacy DB upgrade (material_price_history без changed_by)", () => {
  it("пустая legacy-таблица: changed_by добавляется, таблица не пересоздаётся", () => {
    const dbPath = freshDbPath("legacy-empty");
    makeLegacyDb(dbPath, { historyRows: 0 });

    const before = inspectDb(dbPath);
    expect(before.cols).not.toContain("changed_by");

    const r = boot(dbPath, "readerOnly");
    expect(r.priceHistoryColumns).toContain("changed_by");

    const after = inspectDb(dbPath);
    expect(after.count).toBe(0);
    // additive ALTER, не destructive recreation: базовые колонки на своих местах
    expect(after.cols.slice(0, 6)).toEqual([
      "id",
      "material_id",
      "old_price",
      "new_price",
      "source",
      "created_at",
    ]);
    expect(after.integrity).toEqual(["ok"]);
  });

  it(
    "100 legacy-строк: все сохранены, changed_by добавлен, writer работает сразу после init",
    () => {
      const dbPath = freshDbPath("legacy-populated");
      makeLegacyDb(dbPath, { historyRows: 100 });

      const before = inspectDb(dbPath);
      expect(before.count).toBe(100);
      expect(before.cols).not.toContain("changed_by");
      const beforeIds = before.rows.map((r) => r.id);

      // один старт — и сразу пишем настоящим сервисом
      const r = boot(dbPath, "writerExistingDb");
      expect(r.priceHistoryColumns).toContain("changed_by");
      expect(r.historyCount).toBe(101); // existing rows unchanged + 1 новая

      const after = inspectDb(dbPath);
      expect(after.count).toBe(101);
      // старые строки на месте и не тронуты
      const afterIds = after.rows.map((r) => r.id);
      expect(beforeIds.every((id) => afterIds.includes(id))).toBe(true);

      const legacyRow = after.rows.find((x) => x.id === "ph_legacy_000");
      expect(legacyRow.old_price).toBe(0);
      expect(legacyRow.new_price).toBe(1);
      expect(legacyRow.created_at).toBe("2026-01-01 00:00:00");
      // ALTER ... ADD COLUMN c DEFAULT '' — существующие строки читаются как ''
      expect(legacyRow.changed_by === "" || legacyRow.changed_by === null).toBe(true);

      expect(after.integrity).toEqual(["ok"]);
      expect(after.fk).toEqual([]);
    },
    120000,
  );

  it("legacy-строки с NULL значениями читаются reader'ом без падения", () => {
    const dbPath = freshDbPath("legacy-nulls");
    makeLegacyDb(dbPath, { historyRows: 12, legacyNulls: true });

    const r = boot(dbPath, "readerOnly");
    expect(r.priceHistoryColumns).toContain("changed_by");
    expect(r.historyCount).toBe(12);

    const rows = r.byMaterial.m_legacy;
    expect(rows).toHaveLength(12);
    // pagination/order не меняются: DESC по created_at
    const createdAt = rows.map((x) => x.createdAt);
    expect([...createdAt].sort().reverse()).toEqual(createdAt);
    // NULL changed_by безопасен для reader
    for (const row of rows) {
      expect(row.changedBy === "" || row.changedBy === null).toBe(true);
    }
    // NULL source не ломает чтение
    expect(rows.some((x) => x.source === null)).toBe(true);
  });

  it("legacy DB без индекса: индекс создаётся, данные не теряются", () => {
    const dbPath = freshDbPath("legacy-noindex");
    makeLegacyDb(dbPath, { historyRows: 5, withIndex: false });

    const before = inspectDb(dbPath);
    expect(before.objects.some((o) => o.name === "idx_price_history_mat")).toBe(false);

    boot(dbPath, "readerOnly");

    const after = inspectDb(dbPath);
    expect(after.objects.filter((o) => o.name === "idx_price_history_mat")).toHaveLength(1);
    expect(after.count).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// 10. ALREADY-CURRENT DB — no-op
// ---------------------------------------------------------------------------
describe("already-current schema", () => {
  it("повторный старт на актуальной схеме ничего не меняет", () => {
    const dbPath = freshDbPath("already-current");
    boot(dbPath, "writerFreshBoot");

    const before = boot(dbPath, "inventory");
    const after = boot(dbPath, "inventory");

    expect(schemaKey(after.schema)).toBe(schemaKey(before.schema));
    expect(after.counts).toEqual(before.counts);
    expect(after.priceHistoryRows).toEqual(before.priceHistoryRows);
    expect(after.integrity).toEqual(["ok"]);
    expect(after.foreignKeyViolations).toEqual([]);

    // writer по-прежнему работает
    const w = boot(dbPath, "writerExistingDb");
    expect(w.historyCount).toBe(before.counts.material_price_history + 1);
  });
});

// ---------------------------------------------------------------------------
// 12 + 13. WRITER / READER CONTRACT
// ---------------------------------------------------------------------------
describe("writer/reader contract vs actual table", () => {
  it("WRITER_COLUMNS ⊆ TABLE_COLUMNS и READER_COLUMNS ⊆ TABLE_COLUMNS", () => {
    const dbPath = freshDbPath("parity");
    const r = boot(dbPath, "writerTableParity");

    expect(r.writerColumns.length).toBeGreaterThan(0);
    expect(r.readerColumns.length).toBeGreaterThan(0);

    const missingWriter = r.writerColumns.filter((c) => !r.tableColumns.includes(c));
    const missingReader = r.readerColumns.filter((c) => !r.tableColumns.includes(c));

    expect(missingWriter, `writer columns missing from table: ${missingWriter}`).toEqual([]);
    expect(missingReader, `reader columns missing from table: ${missingReader}`).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 16. SCHEMA ORDERING CONTRACT — для ВСЕХ таблиц, не только price history
// ---------------------------------------------------------------------------
describe("addCol ordering contract (все таблицы)", () => {
  it("после ОДНОГО старта новой БД ни один addCol не пропущен молча", () => {
    const dbPath = freshDbPath("addcol-contract");
    const r = boot(dbPath, "addColContract");

    expect(r.addColCalls).toBeGreaterThan(0);
    expect(
      r.missing,
      `addCol вызван до CREATE TABLE: ${JSON.stringify(r.missing, null, 2)}`,
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 14. TRANSACTION / FAILURE RECOVERY
// ---------------------------------------------------------------------------
describe("прерванная инициализация", () => {
  it("обрыв после CREATE TABLE (до additive migrations): следующий старт достраивает схему", () => {
    // Состояние на диске ровно такое, каким его оставляет обрыв сразу после
    // CREATE TABLE material_price_history и до addCol("changed_by").
    const dbPath = freshDbPath("interrupted-pre-addcol");
    makeLegacyDb(dbPath, { historyRows: 3 });

    const r = boot(dbPath, "writerExistingDb");
    expect(r.priceHistoryColumns).toContain("changed_by");
    expect(r.historyCount).toBe(4);

    const after = inspectDb(dbPath);
    // no duplicate columns
    expect(after.cols.filter((c) => c === "changed_by")).toHaveLength(1);
    expect(after.integrity).toEqual(["ok"]);
    // no data loss
    expect(after.rows.filter((x) => x.id.startsWith("ph_legacy_"))).toHaveLength(3);
  });

  it("обрыв после addCol, до индексов: следующий старт завершает upgrade", () => {
    const dbPath = freshDbPath("interrupted-pre-index");
    makeLegacyDb(dbPath, { historyRows: 3, withIndex: false });
    // эмулируем «addCol уже выполнен, индексы ещё нет»
    const d = new DatabaseSync(dbPath);
    d.exec("ALTER TABLE material_price_history ADD COLUMN changed_by TEXT DEFAULT ''");
    d.close();

    const before = inspectDb(dbPath);
    expect(before.cols).toContain("changed_by");
    expect(before.objects.some((o) => o.name === "idx_price_history_mat")).toBe(false);

    const r = boot(dbPath, "writerExistingDb");
    expect(r.historyCount).toBe(4);

    const after = inspectDb(dbPath);
    expect(after.cols.filter((c) => c === "changed_by")).toHaveLength(1);
    expect(after.objects.filter((o) => o.name === "idx_price_history_mat")).toHaveLength(1);
    expect(after.integrity).toEqual(["ok"]);
    expect(after.rows.filter((x) => x.id.startsWith("ph_legacy_"))).toHaveLength(3);
  });

  it(
    "жёсткое убийство процесса во время init: следующий старт даёт полную схему",
    async () => {
      const dbPath = freshDbPath("hard-kill");

      for (let i = 0; i < 8; i += 1) {
        await new Promise((resolve) => {
          const child = spawn(process.execPath, [worker, "inventory"], {
            cwd: root,
            stdio: "ignore",
            env: { ...process.env, DATABASE_PATH: dbPath, BOOT_MODE: "lazy" },
          });
          const timer = setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              /* already exited */
            }
          }, 5 * i + 1);
          child.on("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }

      // после всех обрывов обычный старт обязан достроить схему
      const r = boot(dbPath, "writerFreshBoot");
      expect(r.priceHistoryColumns).toContain("changed_by");
      expect(r.rawRows).toHaveLength(1);

      const after = inspectDb(dbPath);
      expect(after.cols.filter((c) => c === "changed_by")).toHaveLength(1);
      expect(after.integrity).toEqual(["ok"]);
    },
    300000,
  );
});

// ---------------------------------------------------------------------------
// 15. MULTIPLE PROCESS STARTUP
// ---------------------------------------------------------------------------
describe("одновременный старт нескольких процессов", () => {
  it(
    "restart race не оставляет half-schema",
    async () => {
      const dbPath = freshDbPath("concurrent");
      const N = 4;

      const results = await Promise.all(
        Array.from({ length: N }, () =>
          new Promise((resolve) => {
            let out = "";
            const child = spawn(process.execPath, [worker, "inventory"], {
              cwd: root,
              env: { ...process.env, DATABASE_PATH: dbPath, BOOT_MODE: "lazy" },
            });
            child.stdout.on("data", (d) => (out += d));
            child.on("exit", (code) => resolve({ code, out }));
          }),
        ),
      );

      const succeeded = results.filter((r) => r.code === 0).length;
      // хотя бы один процесс обязан довести схему до конца
      expect(succeeded).toBeGreaterThan(0);

      // после того как гонка улеглась — схема полная, БД целая, writer работает
      const r = boot(dbPath, "writerFreshBoot");
      expect(r.priceHistoryColumns).toContain("changed_by");
      expect(r.rawRows).toHaveLength(1);

      const contract = boot(dbPath, "addColContract");
      expect(contract.missing).toEqual([]);

      const after = inspectDb(dbPath);
      expect(after.cols.filter((c) => c === "changed_by")).toHaveLength(1);
      expect(after.integrity).toEqual(["ok"]);
      expect(after.fk).toEqual([]);
    },
    300000,
  );
});

// ---------------------------------------------------------------------------
// 18. NO APPLICATION REGRESSION — свежая установка пригодна сразу
// ---------------------------------------------------------------------------
describe("fresh install usable after first startup", () => {
  it(
    "материал, изменение цены, история, проект — за один процесс",
    () => {
      const dbPath = freshDbPath("app-smoke");
      const r = boot(dbPath, "appSmoke");

      expect(r.materialsCount).toBeGreaterThan(0);
      expect(r.history).toHaveLength(1);
      expect(r.history[0]).toMatchObject({ oldPrice: 10, newPrice: 42, changedBy: "smoke" });
      expect(r.projectLoaded).toBe(true);
      expect(r.projectName).toBe("Smoke project");
    },
    60000,
  );
});
