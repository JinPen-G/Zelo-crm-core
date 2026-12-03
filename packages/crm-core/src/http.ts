/** HTTP 政策、Nest 入口和 OpenAPI 共用本表；配置用途在 HTTP 中仍属 business。 */
import { z } from "zod";
import { CoreHttpContributionSchema, type CoreHttpContribution } from "@rental-os/core-contracts";
import { CRM_CORE_ID, CRM_CORE_VERSION, CrmIdSchema, CrmConfigurationSchema, CrmReceiptLookupSchema,
  CrmSettingsReceiptSchema, UpdateCrmSettingsSchema, PublishCrmPipelineSchema, CrmPipelineHistoryQuerySchema, CrmPipelineHistorySchema } from "./contracts";
import { CRM_CUSTOMER_HTTP } from "./customer-http";
import { CRM_CUSTOMER_ACCESS_HTTP } from "./customer-access-http";
import { CRM_OPPORTUNITY_HTTP } from "./opportunity-http";
import { CRM_CONTACT_HTTP } from "./contact-http";
import { CRM_CONTACT_POINT_HTTP } from "./contact-point-http";
import { CRM_ATTACHMENT_HTTP } from "./attachment-http";
import { CRM_MANUAL_ACTIVITY_HTTP } from "./manual-activity-http";
import { CRM_CUSTOMER_TASK_HTTP } from "./customer-task-http";
import { CRM_CUSTOMER_HISTORY_HTTP } from "./customer-history-http";
import { CRM_TASK_REMINDER_HTTP } from "./task-reminder-http";
import { CRM_CUSTOMER_HANDOFF_HTTP } from "./customer-handoff-http";
import { CRM_LEAD_HTTP } from "./lead-http";
import { CRM_LEAD_CONTACT_POINT_HTTP } from "./lead-contact-point-http";
import { CRM_LEAD_CONVERSION_HTTP } from "./lead-conversion-http";
import { CRM_LEAD_TASK_HTTP } from "./lead-task-http";
import { CRM_TIMELINE_HTTP } from "./timeline-http";
export const CRM_HTTP_BASE = "cores/crm";
export const CrmErrorBodySchema = z.object({ code: z.string(), message: z.string() }).strict();
export const CRM_HTTP = {
  settings: { method: "GET", path: "settings", resource: "settings", permission: "manage", purpose: "business", startsNewBusiness: false,
    summary: "读取 CRM 配置和当前销售流程版本", response: CrmConfigurationSchema },
  updateSettings: { method: "POST", path: "settings", resource: "settings", permission: "manage", purpose: "business", startsNewBusiness: false,
    summary: "按修订更新 CRM 配置", body: UpdateCrmSettingsSchema, response: CrmSettingsReceiptSchema },
  publishPipeline: { method: "POST", path: "settings/pipeline/publish", resource: "settings", permission: "manage", purpose: "business", startsNewBusiness: false,
    summary: "按当前修订发布新的销售流程版本", body: PublishCrmPipelineSchema, response: CrmSettingsReceiptSchema },
  pipelineHistory: { method: "POST", path: "settings/pipeline/history", resource: "settings", permission: "manage", purpose: "business", startsNewBusiness: false,
    summary: "读取当前和历史销售流程版本", body: CrmPipelineHistoryQuerySchema, response: CrmPipelineHistorySchema },
  receipt: { method: "GET", path: "operations/:operationId", resource: "settings", permission: "manage", purpose: "original_receipt", startsNewBusiness: false,
    summary: "核对本人原配置操作", params: z.object({ operationId: CrmIdSchema }).strict(), response: CrmReceiptLookupSchema },
  ...CRM_CUSTOMER_HTTP, ...CRM_CUSTOMER_ACCESS_HTTP, ...CRM_CONTACT_HTTP, ...CRM_CONTACT_POINT_HTTP, ...CRM_ATTACHMENT_HTTP, ...CRM_TIMELINE_HTTP,
  ...CRM_OPPORTUNITY_HTTP, ...CRM_MANUAL_ACTIVITY_HTTP, ...CRM_CUSTOMER_TASK_HTTP, ...CRM_CUSTOMER_HISTORY_HTTP, ...CRM_TASK_REMINDER_HTTP,
  ...CRM_CUSTOMER_HANDOFF_HTTP, ...CRM_LEAD_HTTP, ...CRM_LEAD_CONTACT_POINT_HTTP, ...CRM_LEAD_CONVERSION_HTTP, ...CRM_LEAD_TASK_HTTP
} as const;
export const crmHttpActionId = (action: keyof typeof CRM_HTTP) => action.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
export function createCrmHttpContribution(): CoreHttpContribution {
  return CoreHttpContributionSchema.parse({ coreId: CRM_CORE_ID, implementationVersion: CRM_CORE_VERSION,
    routes: Object.entries(CRM_HTTP).map(([id, route]) => ({ id: crmHttpActionId(id as keyof typeof CRM_HTTP), method: route.method, path: `/${route.path}`,
      audiences: ["operator"], permissions: [{ resource: route.resource, action: route.permission }],
      purpose: route.purpose, startsNewBusiness: route.startsNewBusiness })) });
}
