/** 转化页面、Guard 和 OpenAPI 共用入口；目标创建资格由原领域参加者逐项核定。 */
import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { CrmCustomerPageSchema, CrmCustomerQuerySchema } from "./customer-contracts";
import { CommitCrmLeadConversionSchema, CrmLeadConversionLookupSchema, CrmLeadConversionOptionsSchema,
  CrmLeadConversionPreviewSchema, CrmLeadConversionResultSchema, CrmLeadConversionSelectionSchema } from "./lead-conversion-contracts";

const params = z.object({ leadId: CrmIdSchema }).strict();
const base = "leads/:leadId/conversion";
const read = { method: "GET", params, resource: "lead", permission: "read", purpose: "business", startsNewBusiness: false } as const;
export const CRM_LEAD_CONVERSION_HTTP = {
  leadConversionCustomers: { ...read, method: "POST", permission: "convert", path: `${base}/customers/query`, body: CrmCustomerQuerySchema,
    response: CrmCustomerPageSchema, summary: "读取本人且同主体类型的转化客户候选及同范围总数" },
  leadConversionOptions: { ...read, permission: "convert", path: `${base}/options`, response: CrmLeadConversionOptionsSchema, summary: "读取线索转化可用销售流程及字段范围" },
  leadConversionPreview: { ...read, method: "POST", permission: "convert", path: `${base}/preview`,
    body: CrmLeadConversionSelectionSchema, response: CrmLeadConversionPreviewSchema, summary: "核定客户、联系人、商机与联系点转化预览" },
  leadConversionCommit: { ...read, method: "POST", permission: "convert", path: `${base}/commit`,
    body: CommitCrmLeadConversionSchema, response: CrmLeadConversionResultSchema, summary: "按当前权限和原预览原子提交线索转化" },
  leadConversionMapping: { ...read, path: base, response: CrmLeadConversionLookupSchema, summary: "读取已转化线索的最小原映射" },
  leadConversionReceipt: { ...read, purpose: "original_receipt", path: `${base}/operations/:operationId`,
    params: params.extend({ operationId: CrmIdSchema }), response: CrmLeadConversionLookupSchema, summary: "核对本人原线索转化结果" }
} as const;
