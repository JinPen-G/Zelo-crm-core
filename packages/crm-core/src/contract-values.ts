/** 各CRM业务合同共用的标识与修订值，避免聚合合同和子合同循环初始化。 */
import { z } from "zod";
export const CrmIdSchema = z.string().min(1).max(36).regex(/^[a-zA-Z0-9_-]+$(?![\s\S])/);
export const CrmRevisionSchema = z.number().int().safe().positive();
