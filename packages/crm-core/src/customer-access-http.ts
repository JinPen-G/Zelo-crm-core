/** 客户共享候选、管理和原结果政策。业务层继续复核公共管理资格及可授范围。 */
import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { CrmCustomerAccessCandidateQuerySchema, CrmCustomerAccessCandidatesSchema, CrmCustomerShareQuerySchema,
  CrmCustomerShareReceiptLookupSchema, CrmCustomerShareReceiptSchema, CrmCustomerSharesSchema, SetCrmCustomerShareSchema } from "./customer-access-contracts";

const params = z.object({ customerId: CrmIdSchema }).strict();
const access = { method: "POST", resource: "access", permission: "manage", purpose: "business", startsNewBusiness: false, params } as const;
export const CRM_CUSTOMER_ACCESS_HTTP = {
  customerShareCandidates: { ...access, path: "customers/:customerId/access/candidates", summary: "读取获权客户的共享成员候选",
    body: CrmCustomerAccessCandidateQuerySchema, response: CrmCustomerAccessCandidatesSchema },
  customerShareList: { ...access, path: "customers/:customerId/access/query", summary: "读取获权客户的当前共享记录",
    body: CrmCustomerShareQuerySchema, response: CrmCustomerSharesSchema },
  customerShareSet: { ...access, path: "customers/:customerId/access/set", summary: "按当前修订授予或撤回客户资料读取",
    body: SetCrmCustomerShareSchema, response: CrmCustomerShareReceiptSchema },
  customerShareReceipt: { ...access, method: "GET", path: "customers/:customerId/access/operations/:operationId",
    params: params.extend({ operationId: CrmIdSchema }), summary: "核对本人客户授权的原结果", response: CrmCustomerShareReceiptLookupSchema }
} as const;
