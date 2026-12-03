import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { CrmCustomerHistoryQuerySchema, CrmCustomerHistoryPageSchema } from "./customer-history-contracts";

export const CRM_CUSTOMER_HISTORY_HTTP = {
  customerHistory: { method: "POST", path: "customers/:customerId/history/query", resource: "customer", permission: "read",
    purpose: "business", startsNewBusiness: false, params: z.object({ customerId: CrmIdSchema }).strict(),
    body: CrmCustomerHistoryQuerySchema, response: CrmCustomerHistoryPageSchema, summary: "按当前权限汇集客户活动、待办与销售事件" }
} as const;
