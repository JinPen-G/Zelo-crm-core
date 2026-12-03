/** 转化意图与原映射独立保存。预览不建客户；提交只消费同一预览和当前获权对象。 */
import { z } from "zod";
import { CrmIdSchema, CrmRevisionSchema, CrmTaskReminderTimeSchema } from "./contract-values";
import { CrmCustomerFieldsSchema, CrmCustomerNameSchema, CrmPartyKindSchema } from "./customer-contracts";
import { CreateCrmContactSchema } from "./contact-contracts";
import { CreateCrmOpportunitySchema, CrmOpportunityAccessFieldsSchema } from "./opportunity-contracts";
import { CrmContactPointKindSchema } from "./contact-point-contracts";
import { CrmLeadTaskDestinationSchema } from "./lead-task-contracts";

export const CrmLeadConversionTaskSelectionSchema = z.object({ taskId: CrmIdSchema, expectedRevision: CrmRevisionSchema,
  action: z.enum(["retain", "customer", "opportunity", "complete", "cancel"]), note: z.string().trim().min(1).max(240) }).strict();

export const CrmLeadConversionSelectionSchema = z.object({
  expectedRevision: CrmRevisionSchema, kind: CrmPartyKindSchema,
  customer: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("create"), fields: CrmCustomerFieldsSchema }).strict(),
    z.object({ kind: z.literal("existing"), id: CrmIdSchema, expectedRevision: CrmRevisionSchema }).strict()
  ]),
  contact: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("none") }).strict(),
    z.object({ kind: z.literal("create"), fields: CreateCrmContactSchema.omit({ operationId: true }) }).strict(),
    z.object({ kind: z.literal("existing"), id: CrmIdSchema, expectedRevision: CrmRevisionSchema }).strict()
  ]),
  opportunity: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("none") }).strict(),
    z.object({ kind: z.literal("create"), fields: CreateCrmOpportunitySchema.omit({ operationId: true }) }).strict()
  ]),
  points: z.array(z.object({ pointId: CrmIdSchema, relation: z.enum(["customer", "contact"]),
    confirmedSameContact: z.boolean() }).strict()).max(50).default([]),
  nextContact: z.enum(["retain", "customer-task"]).default("retain"),
  tasks: z.array(CrmLeadConversionTaskSelectionSchema).max(100).default([])
}).strict();
export type CrmLeadConversionSelection = z.infer<typeof CrmLeadConversionSelectionSchema>;
export const CommitCrmLeadConversionSchema = z.object({ operationId: CrmIdSchema, previewId: CrmIdSchema }).strict();
export const CrmLeadConversionPreviewSchema = z.object({
  id: CrmIdSchema, leadId: CrmIdSchema, leadRevision: CrmRevisionSchema, expiresAt: CrmTaskReminderTimeSchema,
  kind: CrmPartyKindSchema,
  customer: z.object({ kind: z.enum(["create", "existing"]), id: CrmIdSchema.optional(), name: CrmCustomerNameSchema,
    revision: CrmRevisionSchema.optional() }).strict(),
  contact: z.object({ kind: z.enum(["none", "create", "existing"]), id: CrmIdSchema.optional(),
    displayName: CrmCustomerNameSchema.optional() }).strict(),
  opportunity: z.object({ kind: z.enum(["none", "create"]), title: CrmCustomerNameSchema.optional(),
    pipelineVersion: CrmRevisionSchema.optional(), stageName: z.string().min(1).max(80).optional() }).strict(),
  points: z.array(z.object({ pointId: CrmIdSchema, pointRevision: CrmRevisionSchema, kind: CrmContactPointKindSchema,
    value: z.string().min(1).max(254), relation: z.enum(["customer", "contact"]), targetPointId: CrmIdSchema.optional(),
    confirmedSameContact: z.boolean(), retired: z.boolean(), inheritedAllowCount: z.number().int().min(0).max(6),
    inheritedDenialCount: z.number().int().min(0).max(6) }).strict()).max(50),
  nextContact: z.object({ action: z.enum(["retain", "customer-task"]), dueAt: CrmTaskReminderTimeSchema.nullable() }).strict(),
  tasks: z.array(CrmLeadConversionTaskSelectionSchema.extend({ title: z.string().min(1).max(160),
    dueAt: CrmTaskReminderTimeSchema, remindAt: CrmTaskReminderTimeSchema.optional() })).max(100).default([]),
  history: z.object({ leadId: CrmIdSchema, policy: z.literal("source_permissions") }).strict()
}).strict();
export type CrmLeadConversionPreview = z.infer<typeof CrmLeadConversionPreviewSchema>;
export const CrmLeadConversionResultSchema = z.object({
  operationId: CrmIdSchema, action: z.literal("converted"), leadId: CrmIdSchema, conversionId: CrmIdSchema,
  customerId: CrmIdSchema, partyId: CrmIdSchema, contactId: CrmIdSchema.nullable(), opportunityId: CrmIdSchema.nullable(),
  taskId: CrmIdSchema.nullable(), revision: CrmRevisionSchema,
  points: z.array(z.object({ sourcePointId: CrmIdSchema, sourceRevision: CrmRevisionSchema,
    targetPointId: CrmIdSchema, targetRevision: CrmRevisionSchema }).strict()).max(50),
  tasks: z.array(z.object({ sourceTaskId: CrmIdSchema, sourceRevision: CrmRevisionSchema, resultRevision: CrmRevisionSchema,
    action: CrmLeadConversionTaskSelectionSchema.shape.action, destination: CrmLeadTaskDestinationSchema.optional() }).strict()).max(100).default([])
}).strict();
export type CrmLeadConversionResult = z.infer<typeof CrmLeadConversionResultSchema>;
export const CrmLeadConversionLookupSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("recorded"), result: CrmLeadConversionResultSchema }).strict(),
  z.object({ status: z.literal("unavailable") }).strict()
]);
export const CrmLeadConversionOptionsSchema = z.object({
  opportunity: z.object({ pipelineVersion: CrmRevisionSchema, stageName: z.string().min(1).max(80),
    defaultCurrency: z.string().min(1).max(3), fields: CrmOpportunityAccessFieldsSchema }).strict().optional()
}).strict();
