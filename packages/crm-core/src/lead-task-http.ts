/** 线索待办路由、HTTP 权限及 OpenAPI 共用同一输入与输出合同。 */
import { CrmIdSchema } from "./contract-values";
import { CrmLeadTaskReceiptSchema, CrmLeadTaskReceiptLookupSchema, CrmLeadTaskPageSchema, CrmLeadTaskQuerySchema,
  CrmLeadTaskHistorySchema, CrmLeadTaskHistoryQuerySchema, CreateCrmLeadTaskSchema, RescheduleCrmLeadTaskSchema, ResolveCrmLeadTaskSchema } from "./lead-task-contracts";
import { z } from "zod";
const scope = z.object({ leadId: CrmIdSchema }).strict();
const root = "leads/:leadId/tasks";
const action = { method: "POST", resource: "task", purpose: "business", startsNewBusiness: false } as const;
export const CRM_LEAD_TASK_HTTP = {
  leadTaskList: { ...action, path: `${root}/query`, permission: "read", params: scope, summary: "读取本人线索待办",
    body: CrmLeadTaskQuerySchema, response: CrmLeadTaskPageSchema },
  leadTaskCreate: { ...action, path: root, permission: "create", params: scope, summary: "安排有效线索的下一步行动",
    body: CreateCrmLeadTaskSchema, response: CrmLeadTaskReceiptSchema },
  leadTaskChange: { ...action, path: `${root}/records/:taskId/change`, permission: "update", params: scope.extend({ taskId: CrmIdSchema }),
    summary: "按原修订修改或改期线索待办", body: RescheduleCrmLeadTaskSchema, response: CrmLeadTaskReceiptSchema },
  leadTaskResolve: { ...action, path: `${root}/records/:taskId/resolve`, permission: "process", params: scope.extend({ taskId: CrmIdSchema }),
    summary: "记录线索待办的实际完成或取消", body: ResolveCrmLeadTaskSchema, response: CrmLeadTaskReceiptSchema },
  leadTaskHistory: { ...action, path: `${root}/records/:taskId/history`, permission: "read", params: scope.extend({ taskId: CrmIdSchema }),
    summary: "读取获权线索待办原版本", body: CrmLeadTaskHistoryQuerySchema, response: CrmLeadTaskHistorySchema },
  leadTaskReceipt: { ...action, method: "GET", path: `${root}/operations/:operationId`, permission: "read", purpose: "original_receipt",
    params: scope.extend({ operationId: CrmIdSchema }), summary: "只核对本人线索待办原操作", response: CrmLeadTaskReceiptLookupSchema }
} as const;
