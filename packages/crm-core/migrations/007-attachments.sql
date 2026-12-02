-- 公共文件激活和 CRM 普通关联在原事务内提交；解除关联保存原文件和原操作。
CREATE TABLE `crm_attachment_bindings` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `file_asset_id` VARCHAR(37) NOT NULL,
  `object_type` VARCHAR(20) NOT NULL,
  `object_id` VARCHAR(36) NOT NULL,
  `content_hash` CHAR(64) NOT NULL,
  `attached_at` VARCHAR(24) NOT NULL,
  `detached_at` VARCHAR(24) NULL,
  PRIMARY KEY (`tenant_id`, `file_asset_id`),
  INDEX `crm_attachment_by_object` (`tenant_id`, `object_type`, `object_id`, `detached_at`, `file_asset_id`),
  CONSTRAINT `crm_attachment_tenant_fk` FOREIGN KEY (`tenant_id`) REFERENCES `crm_settings` (`tenant_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_attachment_detach_operations` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `file_asset_id` VARCHAR(37) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  PRIMARY KEY (`tenant_id`, `operation_id`),
  INDEX `crm_attachment_detach_asset` (`tenant_id`, `file_asset_id`),
  CONSTRAINT `crm_attachment_detach_fk` FOREIGN KEY (`tenant_id`, `file_asset_id`) REFERENCES `crm_attachment_bindings` (`tenant_id`, `file_asset_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
