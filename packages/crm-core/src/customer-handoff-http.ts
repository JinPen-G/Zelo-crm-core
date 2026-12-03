/** 交接读取、预览和提交使用同源合同；原收据可在客户已经转交后按本人原键核对。 */
import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { CrmCustomerAccessCandidateQuerySchema, CrmCustomerAccessCandidatesSchema } from "./customer-access-contracts";
import { CommitCrmCustomerHandoffSchema, CrmCustomerHandoffPlanSchema, CrmCustomerHandoffPreviewSchema,
  CrmCustomerHandoffReceiptSchema, CrmCustomerHandoffReceiptLookupSchema, CrmCustomerHandoffScopeSchema } from "./customer-handoff-contracts";
const params = z.object({ customerId: CrmIdSchema }).strict();
const policy = { resource: "customer", permission: "transfer", purpose: "business", startsNewBusiness: false, params } as const;
export const CRM_CUSTOMER_HANDOFF_HTTP = {
  customerHandoffScope: { ...policy, method: "GET", path: "customers/:customerId/handoff", summary: "读取可管理客户的交接对象", response: CrmCustomerHandoffScopeSchema },
  customerHandoffCandidates: { ...policy, method: "POST", path: "customers/:customerId/handoff/candidates", summary: "查找当前有效的 CRM 接收人",
    body: CrmCustomerAccessCandidateQuerySchema, response: CrmCustomerAccessCandidatesSchema },
  customerHandoffPreview: { ...policy, method: "POST", path: "customers/:customerId/handoff/preview", summary: "预览并核定完整客户交接方案",
    body: CrmCustomerHandoffPlanSchema, response: CrmCustomerHandoffPreviewSchema },
  customerHandoffCommit: { ...policy, method: "POST", path: "customers/:customerId/handoff/commit", summary: "按原预览原子提交客户与跟进交接",
    body: CommitCrmCustomerHandoffSchema, response: CrmCustomerHandoffReceiptSchema },
  customerHandoffReceipt: { ...policy, method: "GET", purpose: "original_receipt", path: "customers/:customerId/handoff/operations/:operationId",
    params: params.extend({ operationId: CrmIdSchema }), summary: "核对本人客户交接原结果", response: CrmCustomerHandoffReceiptLookupSchema }
} as const;
