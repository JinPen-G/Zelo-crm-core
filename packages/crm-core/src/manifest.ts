/** 来源在发行时注入真实固定提交；清单只声明本包已提供的入口及权限。 */
import { CoreManifestSchema, type CoreManifest } from "@rental-os/core-contracts";
import { CRM_CORE_ID, CRM_CORE_VERSION, CRM_DATA_VERSION, CRM_DATA_READABLE } from "./contracts";
import { CRM_CUSTOMER_PERMISSIONS } from "./customer-contracts";
import { CRM_CUSTOMER_ACCESS_PERMISSIONS } from "./customer-access-contracts";
import { CRM_OPPORTUNITY_PERMISSIONS } from "./opportunity-contracts";
import { CRM_CONTACT_PERMISSIONS } from "./contact-contracts";
import { CRM_CONTACT_POINT_PERMISSIONS } from "./contact-point-contracts";
import { CRM_ATTACHMENT_PERMISSIONS } from "./attachment-contracts";
import { CRM_MANUAL_ACTIVITY_PERMISSIONS } from "./manual-activity-contracts";
import { CRM_CUSTOMER_TASK_PERMISSIONS } from "./customer-task-contracts";
import { CRM_CUSTOMER_HANDOFF_PERMISSIONS } from "./customer-handoff-contracts";
import { CRM_LEAD_PERMISSIONS } from "./lead-contracts";
import { CRM_LEAD_CONTACT_POINT_PERMISSIONS } from "./lead-contact-point-contracts";
import { CRM_TIMELINE_PERMISSIONS } from "./timeline-contracts";
// 前九项保留原身份；后续尚未安装的候选采用固定宽度序号，保证 Prisma 目录顺序与声明顺序一致。
export const CRM_MIGRATIONS = [
  { id: "crm.initial", file: "migrations/001-crm.sql", sha256: "907309f837281f087c72f25675ddd129054b66f85edf69b2fd69cf07646f7a28" },
  { id: "crm.v2-customers", file: "migrations/002-customers.sql", sha256: "99e42256b7e0b0bc54afd070006bff29aa57416d695434035768fb9c4d67b68f" },
  { id: "crm.v3-service-followup", file: "migrations/003-service-followup.sql", sha256: "f80d73d0d60a5d6c107f5959cfd021ace6c9bcbe6ea64f415c9ae510e3f8dff1" },
  { id: "crm.v4-platform-member-ids", file: "migrations/004-platform-member-ids.sql", sha256: "78b017c56c72716cec65af7b9f75df35f2a902c5776d3d2dcb7d78339ac2b99d" },
  { id: "crm.v5-contacts", file: "migrations/005-contacts.sql", sha256: "895183d207b649015c6f65b7c2a5ec55c470942617234ac613cd7a9476c0a09d" },
  { id: "crm.v6-contact-points", file: "migrations/006-contact-points.sql", sha256: "2f9f9d79d3c20038428f887da4e4a334ddb284c93311e73302b0e89a19bbd56d" },
  { id: "crm.v7-attachments", file: "migrations/007-attachments.sql", sha256: "50f8bc5097d6a04107db3e64eedaff4c4cdfc97f041cba9b520ff32b2f8b4151" },
  { id: "crm.v8-customer-access", file: "migrations/008-customer-access.sql", sha256: "d72b90e7f67ce5c6d46c8c578c4cb1d02bfad6debc634b8fbc72681c04e48425" },
  { id: "crm.v9-pipeline-publications", file: "migrations/009-pipeline-publications.sql", sha256: "58801b07298563668ad93838f832f28d8376d21911704f2669b38ea60e65b40f" },
  { id: "crm.w0010-opportunities", file: "migrations/010-opportunities.sql", sha256: "1b39b803790d8d6854c0c11ba85f6750f26e6532a7ed67592aceeef4d7b86322" },
  { id: "crm.w0011-opportunity-close-results", file: "migrations/011-opportunity-close-results.sql", sha256: "03735fdd86d869af09fa4041d6b107f8330a0c50cef6305e7c8466669d661459" },
  { id: "crm.w0012-opportunity-migration-preview", file: "migrations/012-opportunity-migration-preview.sql", sha256: "25238c43a93fe2d7fe95c5c74a2b98e82a97edb85a193f12c362cf08429be4d2" },
  { id: "crm.w0013-opportunity-stakeholders", file: "migrations/013-opportunity-stakeholders.sql", sha256: "7abe589b96dc54d399bd672ca4c5ae7636d2565a9ccad526c731bfc18164bd1c" },
  { id: "crm.w0014-opportunity-board-index", file: "migrations/014-opportunity-board-index.sql", sha256: "5bbab5c87bf2f0ed6d9bf2cac5c40807c7be1e7ad8e7e25a459bce59e733e2bf" },
  { id: "crm.w0015-opportunity-close-files", file: "migrations/015-opportunity-close-files.sql", sha256: "127490e91d6ae08914fde2e9062eebfba7d285505f93c2a613d4b0a925839ae1" },
  { id: "crm.w0016-opportunity-tasks", file: "migrations/016-opportunity-tasks.sql", sha256: "7171be31bdf22e8e2600bf7930ed41523583fb59f1746881e83d6183fdbe84af" },
  { id: "crm.w0017-manual-activities", file: "migrations/017-manual-activities.sql", sha256: "adc1ddfc0c2707069c5dfa3ca6029910d5cd1de0189d9322f9a29cf24bd4f7c2" },
  { id: "crm.w0018-customer-tasks", file: "migrations/018-customer-tasks.sql", sha256: "b547c25a4539ac2e2d349ff4517b2180c2d160e0a44b03ed7e0a7499d18d956e" },
  { id: "crm.w0019-task-reminders", file: "migrations/019-task-reminders.sql", sha256: "5baaaf534748585c6733af5267322e282e7e0635c0376c609654810704e4dfb5" },
  { id: "crm.w0020-customer-handoffs", file: "migrations/020-customer-handoffs.sql", sha256: "fd1951f87e860523de3df069d812de8da2b50d95b0b4dcf9a322acb29f95afc9" },
  { id: "crm.w0021-leads", file: "migrations/021-leads.sql", sha256: "ea8781388735593b5ee4af55c21aab013a4e7021ef9c5e3b9fccda7b1cdab01a" },
  { id: "crm.w0022-lead-contact-points", file: "migrations/022-lead-contact-points.sql", sha256: "1974d42cde046bfb436c09d6087eb6bdeebbc2f78d1cbbc375d1fa2d47241205" },
  { id: "crm.w0023-lead-conversions", file: "migrations/023-lead-conversions.sql", sha256: "7c6d337902be90041391b7631b4972846a3564cc14471543447a2fc4496b5fa3" },
  { id: "crm.w0024-lead-tasks", file: "migrations/024-lead-tasks.sql", sha256: "95a5b6dd6508070e777032904b8978ce25e990ae87743cd39627f7eb940fc62f" }
];
const modules = ["contracts", "contract-values", "ports", "service", "server", "manifest", "http", "nest", "openapi", "mysql", "platform-host", "package", "metadata",
  "customer-contracts", "customer-ports", "customer-service", "customer-http", "customer-platform", "customer-mysql",
  "customer-access-contracts", "customer-access-service", "customer-access-http",
  "customer-handoff-contracts", "customer-handoff-service", "customer-handoff-mysql", "customer-handoff-http", "opportunity-customer-access",
  "lead-contracts", "lead-ports", "lead-service", "lead-platform", "lead-mysql", "lead-http",
  "lead-contact-point-contracts", "lead-contact-point-service", "lead-contact-point-mysql", "lead-contact-point-http", "contact-destination-mysql",
  "lead-task-contracts", "lead-task-service", "lead-task-mysql", "lead-task-http",
  "opportunity-contracts", "opportunity-task-contracts", "opportunity-task-mysql", "opportunity-service", "opportunity-mysql", "opportunity-http",
  "contact-contracts", "contact-service", "contact-http", "contact-mysql",
  "contact-point-contracts", "contact-point-service", "contact-point-http", "contact-point-mysql",
  "attachment-contracts", "attachment-http", "attachment-runtime",
  "timeline-contracts", "timeline-service", "timeline-mysql", "timeline-platform", "timeline-http", "manual-activity-contracts", "manual-activity-service", "manual-activity-mysql", "manual-activity-http",
  "customer-task-contracts", "customer-task-service", "customer-task-mysql", "customer-task-http",
  "task-reminder-schedule", "task-reminder-mysql", "task-reminder-contracts", "task-reminder-http",
  "customer-history-contracts", "customer-history-service", "customer-history-mysql", "customer-history-http",
  "lead-conversion-contracts", "lead-conversion-service", "lead-conversion-mysql", "lead-conversion-http", "data-plan", "collaboration", "collaboration-services"];
export function createCrmManifest(source: CoreManifest["source"]): CoreManifest {
  return CoreManifestSchema.parse({
    manifestVersion: 1, id: CRM_CORE_ID, name: "销售 CRM", description: "独立销售 CRM Core：客户、企业联系人与原服务跟进",
    author: "Zelo contributors", version: CRM_CORE_VERSION, source, license: "MIT",
    compatibility: { platform: { minInclusive: "0.3.0", maxExclusive: "0.4.0" },
      contract: { minInclusive: "0.1.1", maxExclusive: "0.2.0" } },
    runtime: { node: { minInclusive: "22.12.0", maxExclusive: "25.0.0" } },
    entries: { server: "dist/index.js", admin: "admin/index.tsx", openapi: "openapi.json" },
    permissions: [{ resource: "settings", action: "manage", name: "管理 CRM 业务配置" }, ...CRM_CUSTOMER_PERMISSIONS,
      ...CRM_CUSTOMER_ACCESS_PERMISSIONS, ...CRM_CONTACT_PERMISSIONS, ...CRM_CONTACT_POINT_PERMISSIONS,
      ...CRM_ATTACHMENT_PERMISSIONS, ...CRM_TIMELINE_PERMISSIONS, ...CRM_MANUAL_ACTIVITY_PERMISSIONS, ...CRM_CUSTOMER_TASK_PERMISSIONS,
      ...CRM_CUSTOMER_HANDOFF_PERMISSIONS, ...CRM_OPPORTUNITY_PERMISSIONS, ...CRM_LEAD_PERMISSIONS, ...CRM_LEAD_CONTACT_POINT_PERMISSIONS],
    scope: { kind: "tenant" },
    data: { version: CRM_DATA_VERSION, readable: CRM_DATA_READABLE, migrations: CRM_MIGRATIONS },
    requires: [],
    assets: ["package.json", "admin/customers.tsx", "admin/leads.tsx", "admin/lead-operation.tsx", "admin/lead-contact-points.tsx", "admin/lead-conversion.tsx", "admin/lead-attachments.tsx", "admin/customer-access.tsx", "admin/customer-handoff.tsx", "admin/contacts.tsx", "admin/contact-points.tsx",
      "admin/timeline.tsx", "admin/customer-history.tsx", "admin/manual-activities.tsx", "admin/customer-tasks.tsx",
      "admin/task-reminders.tsx", "admin/task-schedule-time.ts", "admin/activity-attachments.tsx",
      "admin/pipeline-settings.tsx", "admin/opportunities.tsx", "admin/opportunity-resolution.tsx", "admin/opportunity-evidence.tsx", "admin/opportunity-tasks.tsx", "admin/opportunity-migration.tsx", "admin/opportunity-stakeholders.tsx", "admin/opportunity-board.tsx", "admin/opportunity-board.css", ...modules.map(name => `dist/${name}.js`),
      ...["index", ...modules].map(name => `dist/${name}.d.ts`)]
  });
}
