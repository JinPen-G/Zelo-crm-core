-- Hand-entered tasks use the opportunity as their primary association.
CREATE TABLE `crm_opportunity_tasks` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `opportunity_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `state` VARCHAR(20) NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `opportunity_id`, `id`),
  INDEX `crm_opp_task_state` (`tenant_id`, `opportunity_id`, `state`, `id`),
  CONSTRAINT `crm_opp_task_opportunity_fk` FOREIGN KEY (`tenant_id`, `opportunity_id`) REFERENCES `crm_opportunities` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_opportunity_close_tasks` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `opportunity_id` VARCHAR(36) NOT NULL,
  `close_id` VARCHAR(36) NOT NULL,
  `task_id` VARCHAR(36) NOT NULL,
  `decision` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `opportunity_id`, `close_id`, `task_id`),
  INDEX `crm_opp_close_task_target` (`tenant_id`, `opportunity_id`, `task_id`),
  CONSTRAINT `crm_opp_close_task_result_fk` FOREIGN KEY (`tenant_id`, `opportunity_id`, `close_id`) REFERENCES `crm_opportunity_close_results` (`tenant_id`, `opportunity_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_opp_close_task_fk` FOREIGN KEY (`tenant_id`, `opportunity_id`, `task_id`) REFERENCES `crm_opportunity_tasks` (`tenant_id`, `opportunity_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
