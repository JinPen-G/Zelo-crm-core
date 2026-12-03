/** 客户时间线只投影已获权的原业务事实；游标不授予对象或字段权限。 */
import { z } from "zod";
import { CrmIdSchema, CrmRevisionSchema } from "./contract-values";

const instant = z.string().datetime({ precision: 3 });
export const CrmHistoryCategorySchema = z.enum(["customer", "activity", "task", "opportunity", "service"]);
export type CrmHistoryCategory = z.infer<typeof CrmHistoryCategorySchema>;
export const CrmHistoryCursorSchema = z.object({ at: instant, key: z.string().min(1).max(240) }).strict();
export type CrmHistoryCursor = z.infer<typeof CrmHistoryCursorSchema>;
export const CrmCustomerHistoryQuerySchema = z.object({
  category: CrmHistoryCategorySchema.optional(), from: instant.optional(), until: instant.optional(),
  asOf: instant.optional(), before: CrmHistoryCursorSchema.optional(),
  includeArchived: z.boolean().default(false), limit: z.number().int().min(1).max(50).default(30)
}).strict();
export type CrmCustomerHistoryQuery = z.infer<typeof CrmCustomerHistoryQuerySchema>;
export const CrmCustomerHistoryEntrySchema = z.object({
  key: z.string().min(1).max(240), category: CrmHistoryCategorySchema,
  action: z.enum(["created", "corrected", "revoked", "rescheduled", "completed", "cancelled", "moved", "migrated", "reopened", "won", "lost", "transferred"]),
  at: instant, recordedAt: instant, recordId: CrmIdSchema, revision: CrmRevisionSchema,
  subject: z.object({ type: z.enum(["customer", "opportunity"]), id: CrmIdSchema }).strict(),
  title: z.string().max(160).optional(), summary: z.string().max(1000).optional(),
  dueAt: z.string().datetime().optional(), stageName: z.string().max(80).optional()
}).strict();
export type CrmCustomerHistoryEntry = z.infer<typeof CrmCustomerHistoryEntrySchema>;
export const CrmCustomerHistoryPageSchema = z.object({
  rows: z.array(CrmCustomerHistoryEntrySchema).max(50), asOf: instant,
  next: CrmHistoryCursorSchema.optional(), categories: z.array(CrmHistoryCategorySchema).max(5),
  serviceHistoryAvailable: z.boolean()
}).strict();
