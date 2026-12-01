-- 公共成员标识沿正式MemberCoreAssignment合同，CRM对象/原操作ID保持原长度。
-- 仅扩大本Core的成员引用列；旧三份SQL、账号身份和历史收据不改。
ALTER TABLE `crm_settings` MODIFY COLUMN `created_by` VARCHAR(200) COLLATE utf8mb4_bin NOT NULL;
ALTER TABLE `crm_settings` MODIFY COLUMN `updated_by` VARCHAR(200) COLLATE utf8mb4_bin NOT NULL;
ALTER TABLE `crm_setting_operations` MODIFY COLUMN `actor_id` VARCHAR(200) COLLATE utf8mb4_bin NOT NULL;
ALTER TABLE `crm_customers` MODIFY COLUMN `owner_id` VARCHAR(200) COLLATE utf8mb4_bin NOT NULL;
ALTER TABLE `crm_customer_operations` MODIFY COLUMN `actor_id` VARCHAR(200) COLLATE utf8mb4_bin NOT NULL;
ALTER TABLE `crm_followup_tasks` MODIFY COLUMN `assignee_id` VARCHAR(200) COLLATE utf8mb4_bin NOT NULL;
ALTER TABLE `crm_timeline_operations` MODIFY COLUMN `actor_id` VARCHAR(200) COLLATE utf8mb4_bin NOT NULL;
