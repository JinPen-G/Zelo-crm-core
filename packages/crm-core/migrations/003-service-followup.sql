-- CRM服务活动/后继任务各自有原收据，客户主关联决定权限；无外发或公共事件引擎副本。
CREATE TABLE `crm_activities` (
  `tenant_id` VARCHAR(36) NOT NULL, `id` VARCHAR(36) NOT NULL, `customer_id` VARCHAR(36) NOT NULL,
  `collaboration_id` VARCHAR(128) NOT NULL, `source_event_id` VARCHAR(128) NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL, `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `id`),
  UNIQUE INDEX `crm_activity_collaboration_unique` (`tenant_id`, `collaboration_id`),
  INDEX `crm_activity_customer` (`tenant_id`, `customer_id`, `id`),
  CONSTRAINT `crm_activity_customer_fk` FOREIGN KEY (`tenant_id`, `customer_id`) REFERENCES `crm_customers` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_activity_revision_valid` CHECK (`revision` BETWEEN 1 AND 9007199254740991)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_followup_tasks` (
  `tenant_id` VARCHAR(36) NOT NULL, `id` VARCHAR(36) NOT NULL, `customer_id` VARCHAR(36) NOT NULL,
  `activity_id` VARCHAR(36) NOT NULL, `collaboration_id` VARCHAR(128) NOT NULL,
  `assignee_id` VARCHAR(36) NOT NULL, `state` VARCHAR(20) NOT NULL, `due_at` DATETIME(3) NOT NULL,
  `revision` BIGINT UNSIGNED NOT NULL, `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `id`),
  UNIQUE INDEX `crm_task_collaboration_unique` (`tenant_id`, `collaboration_id`),
  INDEX `crm_task_customer` (`tenant_id`, `customer_id`, `id`),
  INDEX `crm_task_assignee` (`tenant_id`, `assignee_id`, `state`, `due_at`),
  CONSTRAINT `crm_task_customer_fk` FOREIGN KEY (`tenant_id`, `customer_id`) REFERENCES `crm_customers` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_task_activity_fk` FOREIGN KEY (`tenant_id`, `activity_id`) REFERENCES `crm_activities` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `crm_task_revision_valid` CHECK (`revision` BETWEEN 1 AND 9007199254740991)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;

CREATE TABLE `crm_timeline_operations` (
  `tenant_id` VARCHAR(36) NOT NULL, `operation_id` VARCHAR(36) NOT NULL,
  `actor_id` VARCHAR(36) NOT NULL, `fingerprint` CHAR(64) NOT NULL, `result` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `operation_id`),
  CONSTRAINT `crm_timeline_operations_settings_fk` FOREIGN KEY (`tenant_id`) REFERENCES `crm_settings` (`tenant_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
