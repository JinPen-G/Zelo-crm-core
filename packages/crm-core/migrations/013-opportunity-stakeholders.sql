-- Current opportunity associations are scoped by tenant and locked with the opportunity.
CREATE TABLE `crm_opportunity_stakeholders` (
  `tenant_id` VARCHAR(36) NOT NULL,
  `opportunity_id` VARCHAR(36) NOT NULL,
  `relation_key` VARCHAR(44) NOT NULL,
  `value` JSON NOT NULL,
  PRIMARY KEY (`tenant_id`, `opportunity_id`, `relation_key`),
  CONSTRAINT `crm_opportunity_stakeholder_fk` FOREIGN KEY (`tenant_id`, `opportunity_id`) REFERENCES `crm_opportunities` (`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
