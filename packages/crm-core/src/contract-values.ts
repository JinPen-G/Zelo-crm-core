/** 各CRM业务合同共用的标识与修订值，避免聚合合同和子合同循环初始化。 */
import { z } from "zod";
import { MemberCoreAssignmentSchema } from "@rental-os/core-contracts";
export const CrmIdSchema = z.string().min(1).max(36).regex(/^[a-zA-Z0-9_-]+$(?![\s\S])/);
/** 公共成员不是CRM自有UUID；原平台建号可含user_前缀，沿正式成员合同读取。 */
export const CrmMemberIdSchema = MemberCoreAssignmentSchema.shape.userId;
export const CrmRevisionSchema = z.number().int().safe().positive();
export const CrmTaskReminderTimeSchema = z.string().datetime({ precision: 3 }).regex(/^[1-9][0-9]{3}-/);
