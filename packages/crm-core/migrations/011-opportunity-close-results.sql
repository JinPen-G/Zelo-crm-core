-- 每次关闭只追加原结果。重新打开保留原快照及阶段历史。
CREATE TABLE `crm_opportunity_close_results` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `opportunity_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `opportunity_id`, `id`),
  UNIQUE INDEX `crm_opportunity_closed_revision` (`tenant_id`, `opportunity_id`, `revision`),
  CONSTRAINT `crm_opportunity_closed_fk` FOREIGN KEY (`tenant_id`, `opportunity_id`) REFERENCES `crm_opportunities` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
