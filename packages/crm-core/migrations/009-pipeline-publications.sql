-- 流程定义仍为不可变版本。原始初始版本没有人工发布记录。
CREATE TABLE `crm_pipeline_publications` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `version` BIGINT UNSIGNED NOT NULL,
  `operator_id` VARCHAR(200) NOT NULL,
  `published_at` DATETIME(3) NOT NULL,
  `reason` VARCHAR(240) NOT NULL,
  PRIMARY KEY (`tenant_id`, `version`),
  CONSTRAINT `crm_pipeline_publication_fk` FOREIGN KEY (`tenant_id`, `version`) REFERENCES `crm_pipeline_versions` (`tenant_id`, `version`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
