/** 线索读取、命令与最小原结果使用同源声明；公海无完整资料读取路由。 */
import { z } from "zod";
import { CrmIdSchema } from "./contract-values";
import { CrmCustomerAccessCandidateQuerySchema, CrmCustomerAccessCandidatesSchema } from "./customer-access-contracts";
import { AssignCrmLeadSchema, ClaimCrmLeadSchema, CreateCrmLeadSchema, CrmLeadHistoryQuerySchema, CrmLeadHistorySchema,
  CrmLeadOptionsSchema, CrmLeadPageSchema, CrmLeadPoolPageSchema, CrmLeadPoolQuerySchema, CrmLeadQuerySchema, CrmLeadReceiptLookupSchema,
  CrmLeadReceiptSchema, CrmLeadSchema, FollowCrmLeadSchema, InvalidateCrmLeadSchema, RestoreCrmLeadSchema,
  ReturnCrmLeadToPoolSchema, UpdateCrmLeadSchema } from "./lead-contracts";
const params = z.object({ leadId: CrmIdSchema }).strict();
const read = { resource: "lead", permission: "read", purpose: "business", startsNewBusiness: false } as const;
const mutation = { ...read, method: "POST", params, response: CrmLeadReceiptSchema } as const;
export const CRM_LEAD_HTTP = {
  leadOptions: { ...read, method: "GET", path: "lead-options", summary: "读取当前线索来源与操作范围", response: CrmLeadOptionsSchema },
  leadList: { ...read, method: "POST", path: "leads/query", summary: "读取当前获权线索列表与总数", body: CrmLeadQuerySchema, response: CrmLeadPageSchema },
  leadPool: { ...read, method: "POST", permission: "pool-read", path: "leads/pool/query", summary: "读取可领取公海线索最小摘要",
    body: CrmLeadPoolQuerySchema, response: CrmLeadPoolPageSchema },
  leadRead: { ...read, method: "GET", path: "leads/:leadId", params, summary: "读取当前获权线索", response: CrmLeadSchema },
  leadHistory: { ...read, method: "POST", path: "leads/:leadId/history", params, summary: "读取获权线索原版本与归属历史", body: CrmLeadHistoryQuerySchema, response: CrmLeadHistorySchema },
  leadCreate: { ...read, method: "POST", permission: "create", startsNewBusiness: true, path: "leads", summary: "创建本人线索",
    body: CreateCrmLeadSchema, response: CrmLeadReceiptSchema },
  leadUpdate: { ...mutation, permission: "update", path: "leads/:leadId/update", summary: "按修订修改本人线索", body: UpdateCrmLeadSchema },
  leadFollow: { ...mutation, permission: "follow", path: "leads/:leadId/follow", summary: "依据当前可用联系路径或实际接洽开始跟进", body: FollowCrmLeadSchema },
  leadInvalidate: { ...mutation, permission: "invalidate", path: "leads/:leadId/invalidate", summary: "记录线索无效原因", body: InvalidateCrmLeadSchema },
  leadRestore: { ...mutation, permission: "restore", path: "leads/:leadId/restore", summary: "沿原线索编号恢复并核定归属", body: RestoreCrmLeadSchema },
  leadAssign: { ...mutation, permission: "assign", path: "leads/:leadId/assign", summary: "将可管理线索分配给有效成员", body: AssignCrmLeadSchema },
  leadReturnPool: { ...mutation, permission: "return-pool", path: "leads/:leadId/return-pool", summary: "按原因将有效线索退回公海", body: ReturnCrmLeadToPoolSchema },
  leadClaim: { ...mutation, permission: "claim", path: "leads/:leadId/claim", summary: "原子领取仍未分配的新建线索", body: ClaimCrmLeadSchema },
  leadCandidates: { ...read, method: "POST", permission: "assign", path: "leads/:leadId/candidates", params,
    summary: "查询当前可接收线索的最小成员信息", body: CrmCustomerAccessCandidateQuerySchema, response: CrmCustomerAccessCandidatesSchema },
  leadReceipt: { ...read, method: "GET", purpose: "original_receipt", path: "lead-operations/:operationId", summary: "核对本人原线索操作",
    params: z.object({ operationId: CrmIdSchema }).strict(), response: CrmLeadReceiptLookupSchema }
} as const;
