/**
 * Boot worker для fresh-DB schema тестов.
 *
 * Выполняет РЕАЛЬНЫЙ production-путь инициализации БД
 * (backend/src/db.js: connect() -> initDb() -> migrateDb() -> runSqlMigrations())
 * ровно ОДИН раз в отдельном процессе, затем прогоняет заданный сценарий
 * настоящими сервисами (materials/priceHistory/projects).
 *
 * Почему отдельный процесс: db.js держит module-level singleton
 * (dbInstance + schemaReady), поэтому «первый старт новой БД» честно
 * воспроизводится только в свежем процессе.
 *
 * Режимы старта (BOOT_MODE):
 *   lazy     — первое обращение к БД идёт через db-proxy (скрипты, seed, тесты).
 *              migrateDb() выполняется РОВНО ОДИН раз — это и есть строгий
 *              контракт «схема готова после одного прохода».
 *   explicit — как backend/src/index.js: явный initDb() первым обращением.
 *
 * Запускается ТОЛЬКО из тестов через spawnSync с DATABASE_PATH на временный файл.
 * Production DB не используется.
 *
 * Печатает одну строку JSON: {"ok":true,...} | {"ok":false,"error":...}
 */
import { db, initDb } from "../../backend/src/db.js";

const scenario = process.argv[2] || "inventory";
const bootMode = process.env.BOOT_MODE || "lazy";

/** Ровно один проход инициализации. */
function boot() {
  if (bootMode === "explicit") {
    initDb();
  } else {
    // Обращение к proxy -> connect() -> initDb() ровно один раз.
    db.prepare("SELECT 1").get();
  }
}

function columns(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}

function schemaSnapshot() {
  return db
    .prepare(
      `SELECT type, name, tbl_name, sql FROM sqlite_master
       WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`,
    )
    .all()
    .map((o) => ({
      type: o.type,
      name: o.name,
      tbl_name: o.tbl_name,
      sql: (o.sql || "").replace(/\s+/g, " ").trim(),
    }));
}

function priceHistoryRows() {
  return db.prepare("SELECT * FROM material_price_history ORDER BY id").all();
}

async function materialsService() {
  return import("../../backend/src/routes/materials.js");
}

const scenarios = {
  /** Один старт: колонки material_price_history. */
  init() {
    boot();
    const cols = columns("material_price_history");
    return { priceHistoryColumns: cols, hasChangedBy: cols.includes("changed_by") };
  },

  /** Один старт: полный снимок схемы + счётчики + integrity. */
  inventory() {
    boot();
    const tables = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='table'
         AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      )
      .all()
      .map((r) => r.name);
    const counts = {};
    for (const t of tables) counts[t] = db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get().n;
    return {
      schema: schemaSnapshot(),
      counts,
      integrity: db.prepare("PRAGMA integrity_check").all().map((r) => r.integrity_check),
      foreignKeyViolations: db.prepare("PRAGMA foreign_key_check").all(),
      priceHistoryColumns: columns("material_price_history"),
      priceHistoryRows: tables.includes("material_price_history") ? priceHistoryRows() : null,
    };
  },

  /**
   * КЛЮЧЕВОЙ REGRESSION (T-04): один процесс, один init, без close/reopen.
   * Создать материал → изменить цену → реальный logPriceChange → прочитать историю.
   */
  async writerFreshBoot() {
    boot();
    const { createMaterial, updateMaterial } = await materialsService();
    const { getPriceHistory } = await import("../../backend/src/services/priceHistory.js");

    const created = createMaterial({
      id: "m_fresh_boot",
      name: "Fresh boot material",
      unit: "шт.",
      basePrice: 100,
      defaultQty: 1,
      module: "test",
      category: "Прочее",
    });

    const updated = updateMaterial(
      created.id,
      { basePrice: 250, priceSource: "manual" },
      { changedBy: "tester@daogreen" },
    );

    return {
      priceHistoryColumns: columns("material_price_history"),
      materialId: created.id,
      basePriceAfter: updated.basePrice,
      history: getPriceHistory(created.id),
      rawRows: priceHistoryRows(),
    };
  },

  /** Повторный старт существующей БД: init + ещё одна запись истории. */
  async writerExistingDb() {
    boot();
    const { createMaterial, updateMaterial, getMaterial } = await materialsService();
    const { getPriceHistory } = await import("../../backend/src/services/priceHistory.js");

    const id = "m_fresh_boot";
    const cur =
      getMaterial(id) ||
      createMaterial({
        id,
        name: "Fresh boot material",
        unit: "шт.",
        basePrice: 100,
        defaultQty: 1,
        module: "test",
        category: "Прочее",
      });

    updateMaterial(
      id,
      { basePrice: Number(cur.basePrice) + 11, priceSource: "manual" },
      { changedBy: "restart" },
    );

    return {
      priceHistoryColumns: columns("material_price_history"),
      history: getPriceHistory(id),
      historyCount: db.prepare("SELECT COUNT(*) AS n FROM material_price_history").get().n,
      schema: schemaSnapshot(),
    };
  },

  /** Только чтение истории (для legacy-фикстур) — без записи. */
  async readerOnly() {
    boot();
    const { getPriceHistory } = await import("../../backend/src/services/priceHistory.js");
    const materialIds = db
      .prepare("SELECT DISTINCT material_id FROM material_price_history ORDER BY material_id")
      .all()
      .map((r) => r.material_id);
    const byMaterial = {};
    for (const mid of materialIds) byMaterial[mid] = getPriceHistory(mid);
    return {
      priceHistoryColumns: columns("material_price_history"),
      historyCount: db.prepare("SELECT COUNT(*) AS n FROM material_price_history").get().n,
      byMaterial,
      rawRows: priceHistoryRows(),
      schema: schemaSnapshot(),
    };
  },

  /**
   * Schema-ordering contract для ВСЕХ таблиц: после ОДНОГО старта каждая
   * колонка из addCol(...) в db.js обязана присутствовать в реальной схеме.
   *
   * addCol fail-soft: для несуществующей таблицы он молча выходит. Значит
   * отсутствие колонки после первого старта = addCol вызван до CREATE TABLE.
   * Проверка идёт по PRAGMA table_info, а не сравнением строк SQL.
   */
  async addColContract() {
    boot();
    const fs = await import("fs");
    const path = await import("path");
    const url = await import("url");
    const here = path.dirname(url.fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, "../../backend/src/db.js"), "utf8");

    const calls = [];
    src.split(/\r?\n/).forEach((line, i) => {
      const m = line.match(/addCol\(\s*"([^"]+)"\s*,\s*"([^"]+)"/);
      if (m) calls.push({ table: m[1], col: m[2], line: i + 1 });
    });

    const tableExists = (t) =>
      !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t);

    const missing = [];
    for (const c of calls) {
      if (!tableExists(c.table)) {
        missing.push({ ...c, reason: "table missing after one boot" });
        continue;
      }
      if (!columns(c.table).includes(c.col)) {
        missing.push({ ...c, reason: "column missing after one boot (addCol ran before CREATE TABLE)" });
      }
    }
    return { addColCalls: calls.length, missing };
  },

  /**
   * Writer/table parity: список колонок из INSERT в priceHistory.js
   * должен быть подмножеством фактических колонок таблицы (PRAGMA table_info).
   */
  async writerTableParity() {
    boot();
    const fs = await import("fs");
    const path = await import("path");
    const url = await import("url");
    const here = path.dirname(url.fileURLToPath(import.meta.url));
    const src = fs.readFileSync(
      path.join(here, "../../backend/src/services/priceHistory.js"),
      "utf8",
    );
    const insert = src.match(/INSERT INTO material_price_history\s*\(([^)]*)\)/i);
    const select = src.match(/SELECT([\s\S]*?)FROM material_price_history/i);
    const writerColumns = insert
      ? insert[1].split(",").map((s) => s.trim()).filter(Boolean)
      : [];
    const readerColumns = select
      ? select[1]
          .split(",")
          .map((s) => s.trim().split(/\s+as\s+/i)[0].trim())
          .filter(Boolean)
      : [];
    return {
      writerColumns,
      readerColumns,
      tableColumns: columns("material_price_history"),
    };
  },

  /** Штатные операции приложения на свежей БД (no-regression smoke). */
  async appSmoke() {
    boot();
    const { createMaterial, updateMaterial, listMaterials } = await materialsService();
    const { getPriceHistory } = await import("../../backend/src/services/priceHistory.js");
    const { createProject } = await import("../../backend/src/routes/projects.js");
    const { loadProject } = await import("../../backend/src/db.js");

    const mat = createMaterial({
      id: "m_smoke",
      name: "Smoke material",
      unit: "шт.",
      basePrice: 10,
      defaultQty: 1,
      module: "test",
      category: "Прочее",
    });
    updateMaterial(mat.id, { basePrice: 42 }, { changedBy: "smoke" });

    const project = createProject({ name: "Smoke project", client: "ACME" });
    const loaded = loadProject(project.id);

    return {
      materialsCount: listMaterials().length,
      history: getPriceHistory(mat.id),
      projectId: project.id,
      projectName: loaded?.name || null,
      projectLoaded: !!loaded,
    };
  },
};

(async () => {
  try {
    const fn = scenarios[scenario];
    if (!fn) throw new Error(`unknown scenario: ${scenario}`);
    const result = await fn();
    process.stdout.write(JSON.stringify({ ok: true, scenario, bootMode, ...result }));
    process.exit(0);
  } catch (e) {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        scenario,
        bootMode,
        error: String(e?.message || e),
        stack: e?.stack || "",
      }),
    );
    process.exit(1);
  }
})();
