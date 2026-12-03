-- Customer tasks retain their own revisions and original operations.
CREATE TABLE `crm_customer_tasks` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `customer_id` VARCHAR(36) NOT NULL,
  `assignee_id` VARCHAR(200) NOT NULL,
  `state` VARCHAR(20) NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `due_at` DATETIME(3) NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `id`),
  INDEX `crm_customer_task_scope` (`tenant_id`, `customer_id`, `assignee_id`, `due_at`, `id`),
  INDEX `crm_customer_task_due` (`tenant_id`, `assignee_id`, `state`, `due_at`, `id`),
  INDEX `crm_customer_task_pending` (`tenant_id`, `customer_id`, `state`),
  CONSTRAINT `crm_customer_task_parent_fk` FOREIGN KEY (`tenant_id`, `customer_id`) REFERENCES `crm_customers` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_customer_task_versions` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `task_id` VARCHAR(36) NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `task_id`, `revision`),
  CONSTRAINT `crm_customer_task_version_fk` FOREIGN KEY (`tenant_id`, `task_id`) REFERENCES `crm_customer_tasks` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_customer_task_operations` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `operation_id` VARCHAR(36) NOT NULL,
  `task_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(200) NOT NULL,
  `fingerprint` CHAR(64) NOT NULL,
  `result` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `operation_id`),
  INDEX `crm_customer_task_operation_target` (`tenant_id`, `task_id`),
  CONSTRAINT `crm_customer_task_operation_fk` FOREIGN KEY (`tenant_id`, `task_id`) REFERENCES `crm_customer_tasks` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
