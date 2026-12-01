/** 按原迁移摘要形成CRM物理观察；只读真实结构，不运行DDL或自动迁移。 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mysqlMigrationStatements, mysqlStructureFromMigrations } from "@rental-os/platform-core-host/mysql-structure";
import { readMysqlPhysicalData } from "@rental-os/platform-core-host/mysql-physical";
import type { CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import { CRM_DATA_VERSION } from "./contracts";
import { CRM_MIGRATIONS } from "./manifest";

export function readCrmCurrentPhysicalData(reader: Pick<CoreHostSqlTransaction, "$queryRaw">) {
  const sql = CRM_MIGRATIONS.map(migration => {
    const bytes = readFileSync(resolve(__dirname, "..", migration.file));
    if (createHash("sha256").update(bytes).digest("hex") !== migration.sha256) throw new Error("CRM迁移与固定清单不一致");
    // 原CRM迁移显式声明InnoDB，最早外键省略动作（MySQL元数据记作NO ACTION）。
    // 仅为公共结构解释器展开这两种等价写法；原SQL/摘要不变，实际引擎仍由物理读口核验。
    return mysqlMigrationStatements(bytes.toString("utf8")).map(statement => statement
      .replace(/\) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin$/i,
        ") DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin")
      .replace(/(REFERENCES\s+`[^`]+`\s*\([^()]+\))(?=\s*(?:,|\)))/gi,
        "$1 ON DELETE NO ACTION ON UPDATE NO ACTION")).join(";\n") + ";";
  });
  return readMysqlPhysicalData(reader, mysqlStructureFromMigrations(sql), CRM_DATA_VERSION);
}
