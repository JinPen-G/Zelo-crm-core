-- Scope and page the board before projecting cards.
CREATE INDEX `crm_opportunity_owner_version` ON `crm_opportunities` (`tenant_id`, `owner_id`, `pipeline_version`, `id`);
