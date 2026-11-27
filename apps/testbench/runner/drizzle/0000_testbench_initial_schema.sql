CREATE SCHEMA "testbench";
--> statement-breakpoint
CREATE TABLE "testbench"."attestations" (
	"row_seq" bigserial NOT NULL,
	"attestation_id" text PRIMARY KEY NOT NULL,
	"jws_compact" text NOT NULL,
	"region_code" text NOT NULL,
	"subject_commit" text NOT NULL,
	"subject_build_number" text,
	"subject_version" text NOT NULL,
	"payload" jsonb NOT NULL,
	"retention_expires_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_attestations_region" CHECK ("testbench"."attestations"."region_code" IN ('CN-Region', 'Global-Region'))
);
--> statement-breakpoint
CREATE TABLE "testbench"."tb_audit" (
	"row_seq" bigserial NOT NULL,
	"audit_id" text PRIMARY KEY NOT NULL,
	"actor_id" text NOT NULL,
	"actor_role" text NOT NULL,
	"action" text NOT NULL,
	"region_code" text NOT NULL,
	"target_id" text NOT NULL,
	"reason" text NOT NULL,
	"detail_redacted" jsonb NOT NULL,
	"retention_hours" integer NOT NULL,
	"created_at_epoch_ms" bigint NOT NULL,
	"retention_expires_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_audit_region" CHECK ("testbench"."tb_audit"."region_code" IN ('CN-Region', 'Global-Region'))
);
--> statement-breakpoint
CREATE TABLE "testbench"."baselines" (
	"row_seq" bigserial NOT NULL,
	"baseline_id" text PRIMARY KEY NOT NULL,
	"region_code" text NOT NULL,
	"git_sha" text NOT NULL,
	"config_version" text NOT NULL,
	"active" boolean NOT NULL,
	"ttfa_p95_ms" integer NOT NULL,
	"cost_per_min_micros" bigint NOT NULL,
	"activated_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_baselines_region" CHECK ("testbench"."baselines"."region_code" IN ('CN-Region', 'Global-Region')),
	CONSTRAINT "chk_tb_baselines_ttfa_p95_ms" CHECK ("testbench"."baselines"."ttfa_p95_ms" >= 0),
	CONSTRAINT "chk_tb_baselines_cost_micros" CHECK ("testbench"."baselines"."cost_per_min_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "testbench"."budget_ledger" (
	"row_seq" bigserial NOT NULL,
	"ledger_id" text PRIMARY KEY NOT NULL,
	"region_code" text NOT NULL,
	"suite_run_id" text,
	"run_id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"model_category" text NOT NULL,
	"cost_micros" bigint NOT NULL,
	"debit_mc" bigint NOT NULL,
	"currency" text NOT NULL,
	"recorded_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_budget_ledger_region" CHECK ("testbench"."budget_ledger"."region_code" IN ('CN-Region', 'Global-Region')),
	CONSTRAINT "chk_tb_budget_ledger_cost_micros" CHECK ("testbench"."budget_ledger"."cost_micros" >= 0),
	CONSTRAINT "chk_tb_budget_ledger_debit_mc" CHECK ("testbench"."budget_ledger"."debit_mc" >= 0)
);
--> statement-breakpoint
CREATE TABLE "testbench"."budget_overrides" (
	"row_seq" bigserial NOT NULL,
	"override_id" text PRIMARY KEY NOT NULL,
	"region_code" text NOT NULL,
	"run_max_micros" bigint NOT NULL,
	"suite_max_micros" bigint NOT NULL,
	"day_max_micros" bigint NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"reason" text NOT NULL,
	"requested_by" text NOT NULL,
	"approved_by" text NOT NULL,
	"created_at_epoch_ms" bigint NOT NULL,
	"expires_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_budget_overrides_region" CHECK ("testbench"."budget_overrides"."region_code" IN ('CN-Region', 'Global-Region')),
	CONSTRAINT "chk_tb_budget_overrides_run_max_micros" CHECK ("testbench"."budget_overrides"."run_max_micros" >= 1),
	CONSTRAINT "chk_tb_budget_overrides_suite_max_micros" CHECK ("testbench"."budget_overrides"."suite_max_micros" >= 1),
	CONSTRAINT "chk_tb_budget_overrides_day_max_micros" CHECK ("testbench"."budget_overrides"."day_max_micros" >= 1)
);
--> statement-breakpoint
CREATE TABLE "testbench"."client_results" (
	"row_seq" bigserial NOT NULL,
	"import_id" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"region_code" text NOT NULL,
	"app_build_number" text NOT NULL,
	"client_bundle_version" text NOT NULL,
	"git_sha" text NOT NULL,
	"executed_at_epoch_ms" bigint NOT NULL,
	"freshness_ttl_hours" integer NOT NULL,
	"expires_at_epoch_ms" bigint NOT NULL,
	"imported_at_epoch_ms" bigint NOT NULL,
	"gate_results" jsonb NOT NULL,
	CONSTRAINT "chk_tb_client_results_region" CHECK ("testbench"."client_results"."region_code" IN ('CN-Region', 'Global-Region'))
);
--> statement-breakpoint
CREATE TABLE "testbench"."failures" (
	"row_seq" bigserial NOT NULL,
	"failure_id" text PRIMARY KEY NOT NULL,
	"gate_id" text NOT NULL,
	"suite_run_id" text NOT NULL,
	"suite_name" text NOT NULL,
	"region_code" text NOT NULL,
	"status" text NOT NULL,
	"assignee_actor_id" text,
	"category" text,
	"fix_commit_sha" text,
	"retest_run_id" text,
	"consecutive_vendor_failures" integer NOT NULL,
	"suggest_runtime_flag_check" boolean NOT NULL,
	"created_at_epoch_ms" bigint NOT NULL,
	"triage_due_epoch_ms" bigint NOT NULL,
	"triaged_at_epoch_ms" bigint,
	"closed_at_epoch_ms" bigint,
	CONSTRAINT "chk_tb_failures_region" CHECK ("testbench"."failures"."region_code" IN ('CN-Region', 'Global-Region'))
);
--> statement-breakpoint
CREATE TABLE "testbench"."gate_results" (
	"row_seq" bigserial NOT NULL,
	"gate_result_id" text PRIMARY KEY NOT NULL,
	"suite_run_id" text NOT NULL,
	"gate_id" text NOT NULL,
	"region_code" text NOT NULL,
	"metric_name" text NOT NULL,
	"metric_value" double precision NOT NULL,
	"threshold_value" double precision NOT NULL,
	"conclusion" text NOT NULL,
	"passed" boolean NOT NULL,
	"evidence_mode" text NOT NULL,
	"detail" text NOT NULL,
	"failed_fixture_ids" jsonb NOT NULL,
	"evaluated_at_epoch_ms" bigint NOT NULL,
	"retention_expires_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_gate_results_region" CHECK ("testbench"."gate_results"."region_code" IN ('CN-Region', 'Global-Region'))
);
--> statement-breakpoint
CREATE TABLE "testbench"."qual_efficiency" (
	"row_seq" bigserial NOT NULL,
	"eval_id" text PRIMARY KEY NOT NULL,
	"fixture_id" text NOT NULL,
	"region_code" text NOT NULL,
	"key_points_total" integer NOT NULL,
	"key_points_covered" integer NOT NULL,
	"program_duration_sec" integer NOT NULL,
	"baseline_linear_duration_sec" integer NOT NULL,
	"info_gain_ratio" double precision NOT NULL,
	"non_gating" boolean NOT NULL,
	"evaluated_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_qual_efficiency_region" CHECK ("testbench"."qual_efficiency"."region_code" IN ('CN-Region', 'Global-Region'))
);
--> statement-breakpoint
CREATE TABLE "testbench"."reconciliations" (
	"row_seq" bigserial NOT NULL,
	"recon_id" text PRIMARY KEY NOT NULL,
	"region_code" text NOT NULL,
	"period_month" text NOT NULL,
	"modeled_cost_micros" bigint NOT NULL,
	"actual_vendor_bill_micros" bigint NOT NULL,
	"cost_delta_ratio" double precision NOT NULL,
	"testbench_ttfa_p95_ms" integer NOT NULL,
	"prod_ttfa_p95_ms" integer NOT NULL,
	"latency_delta_ratio" double precision NOT NULL,
	"drift_alert_triggered" boolean NOT NULL,
	"recompute_suggested" boolean NOT NULL,
	"created_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_reconciliations_region" CHECK ("testbench"."reconciliations"."region_code" IN ('CN-Region', 'Global-Region'))
);
--> statement-breakpoint
CREATE TABLE "testbench"."recordings" (
	"row_seq" bigserial NOT NULL,
	"recording_id" text PRIMARY KEY NOT NULL,
	"vendor_id" text NOT NULL,
	"model_or_voice_version" text NOT NULL,
	"adapter_version" text NOT NULL,
	"fixture_id" text NOT NULL,
	"region_code" text NOT NULL,
	"freshness_status" text NOT NULL,
	"max_age_hours" integer NOT NULL,
	"recorded_at_epoch_ms" bigint NOT NULL,
	"expires_at_epoch_ms" bigint NOT NULL,
	"diff_summary" text,
	CONSTRAINT "chk_tb_recordings_region" CHECK ("testbench"."recordings"."region_code" IN ('CN-Region', 'Global-Region'))
);
--> statement-breakpoint
CREATE TABLE "testbench"."review_scores" (
	"row_seq" bigserial NOT NULL,
	"score_id" text PRIMARY KEY NOT NULL,
	"task_id" text NOT NULL,
	"fixture_id" text NOT NULL,
	"reviewer_id" text NOT NULL,
	"blind_slot" text NOT NULL,
	"score" integer NOT NULL,
	"rubric_version" text NOT NULL,
	"submitted_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_review_scores_score" CHECK ("testbench"."review_scores"."score" >= 1 AND "testbench"."review_scores"."score" <= 5)
);
--> statement-breakpoint
CREATE TABLE "testbench"."review_tasks" (
	"row_seq" bigserial NOT NULL,
	"task_id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"region_code" text NOT NULL,
	"fixture_ids" jsonb NOT NULL,
	"required_reviewers_count" integer NOT NULL,
	"assigned_reviewers" jsonb NOT NULL,
	"blind_pair_seed" text NOT NULL,
	"status" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at_epoch_ms" bigint NOT NULL,
	"deadline_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_review_tasks_region" CHECK ("testbench"."review_tasks"."region_code" IN ('CN-Region', 'Global-Region'))
);
--> statement-breakpoint
CREATE TABLE "testbench"."run_artifacts" (
	"row_seq" bigserial NOT NULL,
	"artifact_id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"artifact_key" text NOT NULL,
	"kind" text NOT NULL,
	"object_key" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"sha256" text NOT NULL,
	"signed_url_ttl_sec" integer NOT NULL,
	"meta" jsonb NOT NULL,
	"created_at_epoch_ms" bigint NOT NULL,
	"expires_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_run_artifacts_size_bytes" CHECK ("testbench"."run_artifacts"."size_bytes" >= 0),
	CONSTRAINT "chk_tb_run_artifacts_ttl_sec" CHECK ("testbench"."run_artifacts"."signed_url_ttl_sec" >= 1 AND "testbench"."run_artifacts"."signed_url_ttl_sec" <= 3600)
);
--> statement-breakpoint
CREATE TABLE "testbench"."run_steps" (
	"row_seq" bigserial NOT NULL,
	"step_id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"step_name" text NOT NULL,
	"seq" integer NOT NULL,
	"status" text NOT NULL,
	"provider_id" text,
	"model_id" text,
	"duration_ms" integer NOT NULL,
	"cost_micros" bigint NOT NULL,
	"input_summary" jsonb NOT NULL,
	"output_summary" jsonb NOT NULL,
	"error_code" text,
	"error_message" text,
	CONSTRAINT "chk_tb_run_steps_seq" CHECK ("testbench"."run_steps"."seq" >= 0),
	CONSTRAINT "chk_tb_run_steps_duration_ms" CHECK ("testbench"."run_steps"."duration_ms" >= 0),
	CONSTRAINT "chk_tb_run_steps_cost_micros" CHECK ("testbench"."run_steps"."cost_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "testbench"."runs" (
	"row_seq" bigserial NOT NULL,
	"run_id" text PRIMARY KEY NOT NULL,
	"run_kind" text NOT NULL,
	"env_mode" text NOT NULL,
	"region_code" text NOT NULL,
	"evidence_mode" text NOT NULL,
	"suite_run_id" text,
	"fixture_id" text,
	"stop_at_step" text,
	"git_sha" text NOT NULL,
	"config_version" text NOT NULL,
	"status" text NOT NULL,
	"ephemeral_task_id" text NOT NULL,
	"started_at_epoch_ms" bigint NOT NULL,
	"finished_at_epoch_ms" bigint,
	"duration_ms" integer NOT NULL,
	"cost_micros" bigint NOT NULL,
	"retention_expires_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_runs_region" CHECK ("testbench"."runs"."region_code" IN ('CN-Region', 'Global-Region')),
	CONSTRAINT "chk_tb_runs_duration_ms" CHECK ("testbench"."runs"."duration_ms" >= 0),
	CONSTRAINT "chk_tb_runs_cost_micros" CHECK ("testbench"."runs"."cost_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "testbench"."sample_packs" (
	"row_seq" bigserial NOT NULL,
	"pack_id" text PRIMARY KEY NOT NULL,
	"fixture_id" text NOT NULL,
	"region_code" text NOT NULL,
	"target_lang" text NOT NULL,
	"status" text NOT NULL,
	"moderation_passed" boolean NOT NULL,
	"g10_label_passed" boolean NOT NULL,
	"g11_loudness_passed" boolean NOT NULL,
	"integrated_lufs" double precision NOT NULL,
	"true_peak_dbtp" double precision NOT NULL,
	"signature_jws" text,
	"pack_sha256" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"git_sha" text NOT NULL,
	"config_version" text NOT NULL,
	"created_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_sample_packs_region" CHECK ("testbench"."sample_packs"."region_code" IN ('CN-Region', 'Global-Region')),
	CONSTRAINT "chk_tb_sample_packs_size_bytes" CHECK ("testbench"."sample_packs"."size_bytes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "testbench"."suite_runs" (
	"row_seq" bigserial NOT NULL,
	"suite_run_id" text PRIMARY KEY NOT NULL,
	"suite_name" text NOT NULL,
	"region_code" text NOT NULL,
	"env_mode" text NOT NULL,
	"evidence_mode" text NOT NULL,
	"git_sha" text NOT NULL,
	"config_version" text NOT NULL,
	"status" text NOT NULL,
	"passed_count" integer NOT NULL,
	"failed_count" integer NOT NULL,
	"incomplete_count" integer NOT NULL,
	"cost_micros" bigint NOT NULL,
	"duration_ms" integer NOT NULL,
	"report_sha256" text NOT NULL,
	"started_at_epoch_ms" bigint NOT NULL,
	"finished_at_epoch_ms" bigint,
	"retention_expires_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_suite_runs_region" CHECK ("testbench"."suite_runs"."region_code" IN ('CN-Region', 'Global-Region')),
	CONSTRAINT "chk_tb_suite_runs_duration_ms" CHECK ("testbench"."suite_runs"."duration_ms" >= 0),
	CONSTRAINT "chk_tb_suite_runs_cost_micros" CHECK ("testbench"."suite_runs"."cost_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "testbench"."thresholds" (
	"row_seq" bigserial NOT NULL,
	"threshold_id" text PRIMARY KEY NOT NULL,
	"gate_id" text NOT NULL,
	"region_code" text NOT NULL,
	"metric_name" text NOT NULL,
	"value" double precision NOT NULL,
	"unit_label" text NOT NULL,
	"status" text NOT NULL,
	"calibration_report_ref" text,
	"effective_at_epoch_ms" bigint NOT NULL,
	"approved_by" text,
	"previous_value" double precision,
	CONSTRAINT "chk_tb_thresholds_region" CHECK ("testbench"."thresholds"."region_code" IN ('CN-Region', 'Global-Region'))
);
--> statement-breakpoint
CREATE TABLE "testbench"."vendor_calls" (
	"row_seq" bigserial NOT NULL,
	"call_id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"model_id" text NOT NULL,
	"task_kind" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"cost_micros" bigint NOT NULL,
	"recorded_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_vendor_calls_duration_ms" CHECK ("testbench"."vendor_calls"."duration_ms" >= 0),
	CONSTRAINT "chk_tb_vendor_calls_cost_micros" CHECK ("testbench"."vendor_calls"."cost_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "testbench"."waivers" (
	"row_seq" bigserial NOT NULL,
	"waiver_id" text PRIMARY KEY NOT NULL,
	"gate_id" text NOT NULL,
	"subject_version" text NOT NULL,
	"region_code" text NOT NULL,
	"status" text NOT NULL,
	"reason" text NOT NULL,
	"impact_assessment" text NOT NULL,
	"remediation_plan" text NOT NULL,
	"requested_by" text NOT NULL,
	"approved_by" text,
	"retest_run_id" text,
	"retest_passed" boolean,
	"created_at_epoch_ms" bigint NOT NULL,
	"expires_at_epoch_ms" bigint NOT NULL,
	CONSTRAINT "chk_tb_waivers_region" CHECK ("testbench"."waivers"."region_code" IN ('CN-Region', 'Global-Region'))
);
--> statement-breakpoint
CREATE INDEX "idx_tb_attestations_query" ON "testbench"."attestations" USING btree ("region_code","subject_commit","subject_version");--> statement-breakpoint
CREATE INDEX "idx_tb_attestations_retention" ON "testbench"."attestations" USING btree ("retention_expires_at_epoch_ms");--> statement-breakpoint
CREATE INDEX "idx_tb_audit_region_seq" ON "testbench"."tb_audit" USING btree ("region_code","row_seq" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_tb_audit_retention" ON "testbench"."tb_audit" USING btree ("retention_expires_at_epoch_ms");--> statement-breakpoint
CREATE INDEX "idx_tb_baselines_region_active" ON "testbench"."baselines" USING btree ("region_code","active");--> statement-breakpoint
CREATE INDEX "idx_tb_budget_ledger_region" ON "testbench"."budget_ledger" USING btree ("region_code","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_budget_ledger_recorded" ON "testbench"."budget_ledger" USING btree ("recorded_at_epoch_ms");--> statement-breakpoint
CREATE INDEX "idx_tb_budget_overrides_region" ON "testbench"."budget_overrides" USING btree ("region_code","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_client_results_region_seq" ON "testbench"."client_results" USING btree ("region_code","row_seq" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_tb_client_results_expires" ON "testbench"."client_results" USING btree ("expires_at_epoch_ms");--> statement-breakpoint
CREATE INDEX "idx_tb_failures_region_gate" ON "testbench"."failures" USING btree ("region_code","gate_id","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_gate_results_suite" ON "testbench"."gate_results" USING btree ("suite_run_id","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_gate_results_region" ON "testbench"."gate_results" USING btree ("region_code","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_gate_results_retention" ON "testbench"."gate_results" USING btree ("retention_expires_at_epoch_ms");--> statement-breakpoint
CREATE INDEX "idx_tb_qual_efficiency_region" ON "testbench"."qual_efficiency" USING btree ("region_code","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_reconciliations_region" ON "testbench"."reconciliations" USING btree ("region_code","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_recordings_region" ON "testbench"."recordings" USING btree ("region_code","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_recordings_expires" ON "testbench"."recordings" USING btree ("expires_at_epoch_ms");--> statement-breakpoint
CREATE INDEX "idx_tb_review_scores_task" ON "testbench"."review_scores" USING btree ("task_id","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_review_tasks_region" ON "testbench"."review_tasks" USING btree ("region_code","row_seq");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_tb_run_artifacts_run_key" ON "testbench"."run_artifacts" USING btree ("run_id","artifact_key");--> statement-breakpoint
CREATE INDEX "idx_tb_run_artifacts_expires" ON "testbench"."run_artifacts" USING btree ("expires_at_epoch_ms");--> statement-breakpoint
CREATE INDEX "idx_tb_run_steps_run_seq" ON "testbench"."run_steps" USING btree ("run_id","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_run_steps_run_name" ON "testbench"."run_steps" USING btree ("run_id","step_name");--> statement-breakpoint
CREATE INDEX "idx_tb_runs_region_seq" ON "testbench"."runs" USING btree ("region_code","row_seq" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_tb_runs_retention" ON "testbench"."runs" USING btree ("retention_expires_at_epoch_ms");--> statement-breakpoint
CREATE INDEX "idx_tb_sample_packs_region" ON "testbench"."sample_packs" USING btree ("region_code","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_suite_runs_region_seq" ON "testbench"."suite_runs" USING btree ("region_code","row_seq" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_tb_suite_runs_retention" ON "testbench"."suite_runs" USING btree ("retention_expires_at_epoch_ms");--> statement-breakpoint
CREATE INDEX "idx_tb_thresholds_region" ON "testbench"."thresholds" USING btree ("region_code","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_vendor_calls_run" ON "testbench"."vendor_calls" USING btree ("run_id","row_seq");--> statement-breakpoint
CREATE INDEX "idx_tb_vendor_calls_recorded" ON "testbench"."vendor_calls" USING btree ("recorded_at_epoch_ms");--> statement-breakpoint
CREATE INDEX "idx_tb_waivers_region" ON "testbench"."waivers" USING btree ("region_code","row_seq");