/** 只共享客户基础资料。联系点、活动、文件和写入仍由各业务单独授权。 */
import { z } from "zod";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema } from "./contract-values";

export const CrmCustomerAccessQuerySchema = z.object({
  limit: z.number().int().min(1).max(50).default(30),
  after: CrmMemberIdSchema.optional()
}).strict();
export const CrmCustomerAccessCandidateQuerySchema = CrmCustomerAccessQuerySchema.extend({
  search: z.string().trim().max(80).optional()
});
export const CrmCustomerShareQuerySchema = CrmCustomerAccessQuerySchema.extend({ memberId: CrmMemberIdSchema.optional() });
export const CrmCustomerAccessCandidateSchema = z.object({
  memberId: CrmMemberIdSchema, displayName: z.string().min(1).max(191)
}).strict();
export const CrmCustomerAccessCandidatesSchema = z.object({
  rows: z.array(CrmCustomerAccessCandidateSchema).max(50), next: CrmMemberIdSchema.optional()
}).strict();
export const CrmCustomerShareSchema = z.object({
  memberId: CrmMemberIdSchema, enabled: z.boolean(), revision: CrmRevisionSchema
}).strict();
export type CrmCustomerShare = z.infer<typeof CrmCustomerShareSchema>;
export const CrmCustomerSharesSchema = z.object({
  rows: z.array(CrmCustomerShareSchema).max(50), next: CrmMemberIdSchema.optional()
}).strict();
export const SetCrmCustomerShareSchema = z.object({
  operationId: CrmIdSchema, memberId: CrmMemberIdSchema, enabled: z.boolean(),
  expectedRevision: z.number().int().safe().nonnegative()
}).strict();
export const CrmCustomerShareReceiptSchema = CrmCustomerShareSchema.extend({
  operationId: CrmIdSchema, customerId: CrmIdSchema
});
export const CrmCustomerShareReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmCustomerShareReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
export const CRM_CUSTOMER_ACCESS_PERMISSIONS = [
  { resource: "access", action: "manage", name: "管理可授权客户的基础资料共享" },
  { resource: "customer", action: "read-tenant", name: "读取当前租户的客户基础资料" }
] as const;
