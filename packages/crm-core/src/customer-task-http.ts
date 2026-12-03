/** 客户待办的 HTTP、Nest 与 OpenAPI 唯一声明；存量跟进不新开销售业务。 */
import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { RescheduleCrmCustomerTaskSchema, ResolveCrmCustomerTaskSchema, CreateCrmCustomerTaskSchema, CrmCustomerTaskQuerySchema,
  CrmCustomerTaskPageSchema, CrmCustomerTaskReceiptSchema, CrmCustomerTaskReceiptLookupSchema,
  CrmCustomerTaskHistoryQuerySchema, CrmCustomerTaskHistorySchema } from "./customer-task-contracts";
const customer = z.object({ customerId: CrmIdSchema }).strict();
const record = customer.extend({ taskId: CrmIdSchema });
const root = "customers/:customerId/tasks";
const route = { method: "POST", resource: "task", purpose: "business", startsNewBusiness: false } as const;
export const CRM_CUSTOMER_TASK_HTTP = {
  customerTaskList: { ...route, permission: "read", path: `${root}/query`, params: customer,
    summary: "读取客户主关联的本人待办", body: CrmCustomerTaskQuerySchema, response: CrmCustomerTaskPageSchema },
  customerTaskCreate: { ...route, permission: "create", path: root, params: customer,
    summary: "在已有客户下安排下一步本人行动", body: CreateCrmCustomerTaskSchema, response: CrmCustomerTaskReceiptSchema },
  customerTaskChange: { ...route, permission: "update", path: `${root}/records/:taskId/change`, params: record,
    summary: "按修订修改待办标题或截止时间", body: RescheduleCrmCustomerTaskSchema, response: CrmCustomerTaskReceiptSchema },
  customerTaskResolve: { ...route, permission: "process", path: `${root}/records/:taskId/resolve`, params: record,
    summary: "记录客户待办的实际完成或取消", body: ResolveCrmCustomerTaskSchema, response: CrmCustomerTaskReceiptSchema },
  customerTaskHistory: { ...route, permission: "read", path: `${root}/records/:taskId/history`, params: record,
    summary: "读取待办改期和处置历史", body: CrmCustomerTaskHistoryQuerySchema, response: CrmCustomerTaskHistorySchema },
  customerTaskReceipt: { ...route, method: "GET", purpose: "original_receipt", permission: "read", path: `${root}/operations/:operationId`,
    params: customer.extend({ operationId: CrmIdSchema }), summary: "核对本人客户待办原操作", response: CrmCustomerTaskReceiptLookupSchema }
} as const;
