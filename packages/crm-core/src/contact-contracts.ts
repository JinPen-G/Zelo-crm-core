/** 企业联系人是企业客户下的关系。公共响应只投影该关系的资料。 */
import { z } from "zod";
import { CrmIdSchema, CrmMemberIdSchema, CrmRevisionSchema } from "./contract-values";
import { CrmCustomerNameSchema } from "./customer-contracts";

const contactFields = z.object({
  displayName: CrmCustomerNameSchema,
  title: z.string().trim().max(120),
  role: z.string().trim().max(80)
}).strict();

export const CrmContactSchema = contactFields.extend({
  id: CrmIdSchema,
  customerId: CrmIdSchema,
  revision: CrmRevisionSchema,
  createdBy: CrmMemberIdSchema,
  updatedBy: CrmMemberIdSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  endedAt: z.string().datetime().optional()
}).strict();
export type CrmContact = z.infer<typeof CrmContactSchema>;

const contactIdentity = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("new") }).strict(),
  z.object({ kind: z.literal("contact"), customerId: CrmIdSchema, contactId: CrmIdSchema }).strict(),
  z.object({ kind: z.literal("personalCustomer"), customerId: CrmIdSchema }).strict()
]);
export const CreateCrmContactSchema = contactFields.extend({ operationId: CrmIdSchema, identity: contactIdentity }).strict();
export const UpdateCrmContactSchema = contactFields.extend({
  operationId: CrmIdSchema, expectedRevision: CrmRevisionSchema, endRelationship: z.boolean()
}).strict();
export const CrmContactQuerySchema = z.object({
  status: z.enum(["active", "ended", "all"]).default("active"),
  search: z.string().trim().max(160).optional(),
  offset: z.number().int().min(0).max(1000000).default(0),
  limit: z.number().int().min(1).max(100).default(30)
}).strict();
export type CrmContactQuery = z.infer<typeof CrmContactQuerySchema>;
export const CrmContactPageSchema = z.object({
  rows: z.array(CrmContactSchema).max(100), total: z.number().int().safe().nonnegative()
}).strict();
export const CrmContactReceiptSchema = z.object({
  operationId: CrmIdSchema,
  customerId: CrmIdSchema,
  contactId: CrmIdSchema,
  action: z.enum(["created", "updated", "ended"]),
  revision: CrmRevisionSchema
}).strict();
export type CrmContactReceipt = z.infer<typeof CrmContactReceiptSchema>;
export const CrmContactReceiptLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), receipt: CrmContactReceiptSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
export type CrmContactReceiptLookup = z.infer<typeof CrmContactReceiptLookupSchema>;

export const CRM_CONTACT_PERMISSIONS = [
  { resource: "contact", action: "read", name: "读取获权企业联系人关系" },
  { resource: "contact", action: "create", name: "建立企业联系人关系" },
  { resource: "contact", action: "update", name: "修改或结束企业联系人关系" }
] as const;
