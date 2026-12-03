/** 单客户交接方案。预览锁定对象及接收资格；原收据只返回操作结果，不保留客户资料读权。 */
import { z } from "zod";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema } from "./contract-values";
import { CrmCustomerNameSchema } from "./customer-contracts";

export const CRM_HANDOFF_MAX_OPPORTUNITIES = 100;
export const CRM_HANDOFF_MAX_TASKS = 1000;
const instant = z.string().datetime({ precision: 3 });
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const note = z.string().trim().min(1).max(240);
export const CrmHandoffTaskKindSchema = z.enum(["customer", "opportunity"]);
const taskKey = z.object({ kind: CrmHandoffTaskKindSchema, taskId: CrmIdSchema, expectedRevision: CrmRevisionSchema }).strict();
export const CrmHandoffTaskDecisionSchema = z.discriminatedUnion("decision", [
  taskKey.extend({ decision: z.literal("retain") }),
  taskKey.extend({ decision: z.literal("transfer") }),
  taskKey.extend({ decision: z.literal("completed"), note }),
  taskKey.extend({ decision: z.literal("cancelled"), note })
]);
export const CrmCustomerHandoffPlanSchema = z.object({
  expectedRevision: CrmRevisionSchema, customerOwnerId: CrmMemberIdSchema, reason: note,
  opportunities: z.array(z.object({ opportunityId: CrmIdSchema, expectedRevision: CrmRevisionSchema,
    ownerId: CrmMemberIdSchema }).strict()).max(CRM_HANDOFF_MAX_OPPORTUNITIES),
  tasks: z.array(CrmHandoffTaskDecisionSchema).max(CRM_HANDOFF_MAX_TASKS)
}).strict();
export type CrmCustomerHandoffPlan = z.infer<typeof CrmCustomerHandoffPlanSchema>;
export const CommitCrmCustomerHandoffSchema = CrmCustomerHandoffPlanSchema.extend({ operationId: CrmIdSchema, previewFingerprint: fingerprint });
export const CrmCustomerHandoffScopeSchema = z.object({
  customer: z.object({ id: CrmIdSchema, name: CrmCustomerNameSchema, ownerId: CrmMemberIdSchema, revision: CrmRevisionSchema }).strict(),
  opportunities: z.array(z.object({ id: CrmIdSchema, title: z.string().min(1).max(160), ownerId: CrmMemberIdSchema,
    revision: CrmRevisionSchema, status: z.enum(["open", "won", "lost"]),
    contacts: z.array(z.object({ id: CrmIdSchema, displayName: CrmCustomerNameSchema, revision: CrmRevisionSchema }).strict()).max(50),
    points: z.array(z.object({ id: CrmIdSchema, contactId: CrmIdSchema.nullable(), kind: z.enum(["email", "phone"]),
      value: z.string().min(1).max(320), revision: CrmRevisionSchema }).strict()).max(500)
  }).strict()).max(CRM_HANDOFF_MAX_OPPORTUNITIES),
  tasks: z.array(z.object({ kind: CrmHandoffTaskKindSchema, id: CrmIdSchema, opportunityId: CrmIdSchema.optional(),
    assigneeId: CrmMemberIdSchema, title: z.string().min(1).max(160), revision: CrmRevisionSchema,
    dueAt: z.string().datetime() }).strict()).max(CRM_HANDOFF_MAX_TASKS),
  serviceHandoffRequired: z.boolean()
}).strict();
export type CrmCustomerHandoffScope = z.infer<typeof CrmCustomerHandoffScopeSchema>;
export const CrmCustomerHandoffPreviewSchema = z.object({
  scope: CrmCustomerHandoffScopeSchema, plan: CrmCustomerHandoffPlanSchema, previewFingerprint: fingerprint,
  members: z.array(z.object({ id: CrmMemberIdSchema, displayName: z.string().min(1).max(191) }).strict()).max(101),
  projectedOpportunities: z.array(CrmIdSchema).max(CRM_HANDOFF_MAX_OPPORTUNITIES)
}).strict();
export const CrmCustomerHandoffReceiptSchema = z.object({
  operationId: CrmIdSchema, customerId: CrmIdSchema, revision: CrmRevisionSchema, action: z.literal("handed_over"), at: instant,
  opportunityCount: z.number().int().min(0).max(CRM_HANDOFF_MAX_OPPORTUNITIES),
  taskCount: z.number().int().min(0).max(CRM_HANDOFF_MAX_TASKS)
}).strict();
export type CrmCustomerHandoffReceipt = z.infer<typeof CrmCustomerHandoffReceiptSchema>;
export const CrmCustomerHandoffReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmCustomerHandoffReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
export const CRM_CUSTOMER_HANDOFF_PERMISSIONS = [
  { resource: "customer", action: "transfer", name: "转交可管理客户及其跟进" },
  { resource: "opportunity", action: "transfer", name: "交接可管理商机并授权最小关系投影" },
  { resource: "opportunity", action: "transfer-tenant", name: "管理本租户客户交接中的非本人商机" }
] as const;
