/** 线索联系方式与最小原收据共用声明，联系判断不等于渠道实际发送。 */
import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { CrmContactBasisQuerySchema, CrmContactBasisSchema } from "./contact-point-contracts";
import { ChangeCrmLeadContactPointSchema, CreateCrmLeadContactPointSchema, CrmLeadContactPointHistoryQuerySchema,
  CrmLeadContactPointHistorySchema, CrmLeadContactPointPageSchema, CrmLeadContactPointQuerySchema,
  CrmLeadContactPointReceiptLookupSchema, CrmLeadContactPointReceiptSchema } from "./lead-contact-point-contracts";

const lead = z.object({ leadId: CrmIdSchema }).strict(), point = lead.extend({ pointId: CrmIdSchema });
const base = "leads/:leadId/contact-points";
const read = { method: "POST", resource: "lead-contact-point", permission: "read", purpose: "business", startsNewBusiness: false } as const;
export const CRM_LEAD_CONTACT_POINT_HTTP = {
  leadContactPointList: { ...read, path: `${base}/query`, params: lead, body: CrmLeadContactPointQuerySchema,
    response: CrmLeadContactPointPageSchema, summary: "读取本人线索联系方式及当前联系依据" },
  leadContactPointCreate: { ...read, permission: "create", startsNewBusiness: true, path: base, params: lead,
    body: CreateCrmLeadContactPointSchema, response: CrmLeadContactPointReceiptSchema, summary: "录入线索联系方式，不授予联系许可" },
  leadContactPointChange: { ...read, permission: "update", path: `${base}/:pointId/change`, params: point,
    body: ChangeCrmLeadContactPointSchema, response: CrmLeadContactPointReceiptSchema, summary: "保存线索联系依据或停用联系方式" },
  leadContactPointBasis: { ...read, path: `${base}/:pointId/basis`, params: point,
    body: CrmContactBasisQuerySchema.omit({ contactId: true }), response: CrmContactBasisSchema, summary: "核查线索在渠道及用途下的当前联系依据" },
  leadContactPointHistory: { ...read, path: `${base}/:pointId/history`, params: point,
    body: CrmLeadContactPointHistoryQuerySchema, response: CrmLeadContactPointHistorySchema, summary: "读取线索联系方式的原联系依据历史" },
  leadContactPointReceipt: { ...read, method: "GET", purpose: "original_receipt", path: `${base}/operations/:operationId`,
    params: lead.extend({ operationId: CrmIdSchema }), response: CrmLeadContactPointReceiptLookupSchema, summary: "核对本人线索联系方式的最小原结果" }
} as const;
