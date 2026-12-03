-- Preserve the frozen asset reference after the ordinary opportunity attachment is detached.
CREATE TABLE `crm_opportunity_close_files` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `opportunity_id` VARCHAR(36) NOT NULL,
  `close_id` VARCHAR(36) NOT NULL,
  `file_asset_id` VARCHAR(37) NOT NULL,
  `content_hash` CHAR(64) NOT NULL,
  PRIMARY KEY (`tenant_id`, `opportunity_id`, `close_id`, `file_asset_id`),
  INDEX `crm_close_file_asset` (`tenant_id`, `file_asset_id`),
  CONSTRAINT `crm_close_file_result_fk` FOREIGN KEY (`tenant_id`, `opportunity_id`, `close_id`) REFERENCES `crm_opportunity_close_results` (`tenant_id`, `opportunity_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_close_file_binding_fk` FOREIGN KEY (`tenant_id`, `file_asset_id`) REFERENCES `crm_attachment_bindings` (`tenant_id`, `file_asset_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
