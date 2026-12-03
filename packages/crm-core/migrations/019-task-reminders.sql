-- A generated reminder contains only its original schedule and recipient. Task content stays with the task.
CREATE TABLE `crm_task_reminders` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `id` VARCHAR(36) NOT NULL,
  `task_kind` VARCHAR(20) NOT NULL,
  `parent_id` VARCHAR(36) NOT NULL,
  `task_id` VARCHAR(36) NOT NULL,
  `schedule_revision` BIGINT UNSIGNED NOT NULL,
  `recipient_id` VARCHAR(200) NOT NULL,
  `scheduled_at` DATETIME(3) NOT NULL,
  `generated_at` DATETIME(3) NOT NULL,
  `generated_by` VARCHAR(36) NOT NULL,
  `read_at` DATETIME(3) NULL,
  PRIMARY KEY (`tenant_id`, `id`),
  UNIQUE INDEX `crm_task_reminder_schedule` (`tenant_id`, `task_kind`, `parent_id`, `task_id`, `schedule_revision`, `recipient_id`),
  INDEX `crm_task_reminder_inbox` (`tenant_id`, `recipient_id`, `generated_at`, `id`),
  CONSTRAINT `crm_task_reminder_settings_fk` FOREIGN KEY (`tenant_id`) REFERENCES `crm_settings` (`tenant_id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
