/** 按原迁移摘要形成CRM物理观察；只读真实结构，不运行DDL或自动迁移。 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mysqlStructureFromMigrations } from "@rental-os/platform-core-host/mysql-structure";
import { readMysqlPhysicalData } from "@rental-os/platform-core-host/mysql-physical";
import type { CoreHostSqlTransaction } from "@rental-os/core-host/mysql";
import { CRM_DATA_VERSION } from "./contracts";
import { CRM_MIGRATIONS } from "./manifest";

export function readCrmCurrentPhysicalData(reader: Pick<CoreHostSqlTransaction, "$queryRaw">) {
  const sql = CRM_MIGRATIONS.map(migration => {
    const bytes = readFileSync(resolve(__dirname, "..", migration.file));
    if (createHash("sha256").update(bytes).digest("hex") !== migration.sha256) throw new Error("CRM迁移与固定清单不一致");
    return bytes.toString("utf8");
  });
  return readMysqlPhysicalData(reader, mysqlStructureFromMigrations(sql), CRM_DATA_VERSION);
}
