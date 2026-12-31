CREATE TABLE "fiscal_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"fiscal_document_id" uuid NOT NULL,
	"artifact_kind" text NOT NULL,
	"content_type" text NOT NULL,
	"filename" text NOT NULL,
	"sha256_hash" text NOT NULL,
	"byte_size" integer NOT NULL,
	"storage_key" text NOT NULL,
	"content_base64" text NOT NULL,
	"is_simulation" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_artifacts_doc_kind_uq" UNIQUE("organization_id","fiscal_document_id","artifact_kind"),
	CONSTRAINT "fiscal_artifacts_kind_chk" CHECK ("fiscal_artifacts"."artifact_kind" IN ('dps_xml', 'signed_xml', 'authorized_xml', 'cancel_xml', 'danfse_pdf', 'danfe_55_pdf', 'danfe_nfce_65_pdf')),
	CONSTRAINT "fiscal_artifacts_size_chk" CHECK ("fiscal_artifacts"."byte_size" > 0)
);
--> statement-breakpoint
CREATE TABLE "fiscal_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"fiscal_document_id" uuid NOT NULL,
	"fiscal_job_id" uuid,
	"attempt_number" integer NOT NULL,
	"operation" text NOT NULL,
	"provider_mode" text NOT NULL,
	"outcome" text NOT NULL,
	"http_status" integer,
	"authority_code" text,
	"authority_message" text,
	"request_hash" text,
	"response_hash" text,
	"latency_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fiscal_certificates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"issuer_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"storage_key" text NOT NULL,
	"pfx_ciphertext_base64" text NOT NULL,
	"password_ciphertext" text NOT NULL,
	"encryption_key_version" text NOT NULL,
	"sha256_fingerprint" text NOT NULL,
	"subject_cn_masked" text NOT NULL,
	"holder_cnpj" text NOT NULL,
	"issuer_authority" text NOT NULL,
	"serial_number" text NOT NULL,
	"valid_from" timestamp with time zone NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	"is_synthetic" boolean DEFAULT false NOT NULL,
	"last_tested_at" timestamp with time zone,
	"last_test_outcome" text,
	"last_test_message" text,
	"uploaded_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replaced_at" timestamp with time zone,
	CONSTRAINT "fiscal_certs_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "fiscal_certs_status_chk" CHECK ("fiscal_certificates"."status" IN ('active', 'replaced', 'expired', 'revoked'))
);
--> statement-breakpoint
CREATE TABLE "fiscal_document_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"fiscal_document_id" uuid NOT NULL,
	"command_item_id" uuid NOT NULL,
	"line_number" integer NOT NULL,
	"item_kind" text NOT NULL,
	"description" text NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"unit" text NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"gross_cents" integer NOT NULL,
	"item_discount_cents" integer DEFAULT 0 NOT NULL,
	"global_discount_share_cents" integer DEFAULT 0 NOT NULL,
	"net_cents" integer NOT NULL,
	"fiscal_classification_snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_doc_items_kind_chk" CHECK ("fiscal_document_items"."item_kind" IN ('service', 'product')),
	CONSTRAINT "fiscal_doc_items_amounts_chk" CHECK ("fiscal_document_items"."quantity_milli" > 0 AND "fiscal_document_items"."unit_price_cents" >= 0 AND "fiscal_document_items"."gross_cents" >= 0 AND "fiscal_document_items"."item_discount_cents" >= 0 AND "fiscal_document_items"."global_discount_share_cents" >= 0 AND "fiscal_document_items"."net_cents" >= 0 AND "fiscal_document_items"."net_cents" = "fiscal_document_items"."gross_cents" - "fiscal_document_items"."item_discount_cents" - "fiscal_document_items"."global_discount_share_cents")
);
--> statement-breakpoint
CREATE TABLE "fiscal_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"issuer_id" uuid NOT NULL,
	"certificate_id" uuid,
	"document_type" text NOT NULL,
	"environment" text NOT NULL,
	"provider_mode" text NOT NULL,
	"layout_version" text NOT NULL,
	"fiscal_group_key" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"processing_status" text DEFAULT 'queued' NOT NULL,
	"official_status" text DEFAULT 'pending' NOT NULL,
	"series" text,
	"document_number" integer,
	"dps_number" integer,
	"access_key" text,
	"protocol_number" text,
	"verification_code" text,
	"authorized_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancellation_reason" text,
	"cancellation_protocol" text,
	"rejection_code" text,
	"rejection_message" text,
	"pdf_status" text DEFAULT 'pending' NOT NULL,
	"gross_cents" integer NOT NULL,
	"discount_cents" integer DEFAULT 0 NOT NULL,
	"net_cents" integer NOT NULL,
	"tax_total_cents" integer DEFAULT 0 NOT NULL,
	"issuer_snapshot" jsonb NOT NULL,
	"recipient_snapshot" jsonb NOT NULL,
	"payments_snapshot" jsonb NOT NULL,
	"tax_summary_snapshot" jsonb NOT NULL,
	"command_snapshot" jsonb NOT NULL,
	"qr_code_url" text,
	"is_simulation" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_docs_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "fiscal_docs_org_idem_uq" UNIQUE("organization_id","idempotency_key"),
	CONSTRAINT "fiscal_docs_type_chk" CHECK ("fiscal_documents"."document_type" IN ('nfse', 'nfe_55', 'nfce_65')),
	CONSTRAINT "fiscal_docs_env_chk" CHECK ("fiscal_documents"."environment" IN ('homologacao', 'producao')),
	CONSTRAINT "fiscal_docs_proc_status_chk" CHECK ("fiscal_documents"."processing_status" IN ('queued', 'processing', 'awaiting_authority', 'completed', 'retry_scheduled', 'reconciliation_required', 'manual_review', 'failed')),
	CONSTRAINT "fiscal_docs_official_status_chk" CHECK ("fiscal_documents"."official_status" IN ('draft', 'pending', 'authorized', 'rejected_fixable', 'rejected_final', 'cancellation_requested', 'cancelled')),
	CONSTRAINT "fiscal_docs_pdf_status_chk" CHECK ("fiscal_documents"."pdf_status" IN ('pending', 'ready', 'failed')),
	CONSTRAINT "fiscal_docs_amounts_chk" CHECK ("fiscal_documents"."gross_cents" >= 0 AND "fiscal_documents"."discount_cents" >= 0 AND "fiscal_documents"."net_cents" >= 0 AND "fiscal_documents"."net_cents" = "fiscal_documents"."gross_cents" - "fiscal_documents"."discount_cents" AND "fiscal_documents"."tax_total_cents" >= 0),
	CONSTRAINT "fiscal_docs_version_chk" CHECK ("fiscal_documents"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "fiscal_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"fiscal_document_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"actor_user_id" text,
	"summary" text NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fiscal_issuer_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"issuer_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"is_default_for_services" boolean DEFAULT false NOT NULL,
	"is_default_for_merchandise" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_issuer_locs_org_issuer_loc_uq" UNIQUE("organization_id","issuer_id","location_id"),
	CONSTRAINT "fiscal_issuer_locs_status_chk" CHECK ("fiscal_issuer_locations"."status" IN ('active', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "fiscal_issuers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"cnpj" text NOT NULL,
	"legal_name" text NOT NULL,
	"trade_name" text,
	"email" text,
	"phone" text,
	"postal_code" text NOT NULL,
	"street" text NOT NULL,
	"number" text NOT NULL,
	"complement" text,
	"neighborhood" text NOT NULL,
	"city" text NOT NULL,
	"uf" text NOT NULL,
	"ibge_municipality_code" text NOT NULL,
	"municipal_registration" text,
	"state_registration" text,
	"cnae" text NOT NULL,
	"tax_regime" text DEFAULT 'simples_nacional' NOT NULL,
	"crt" integer DEFAULT 1 NOT NULL,
	"emission_enabled" boolean DEFAULT false NOT NULL,
	"nfse_enabled" boolean DEFAULT false NOT NULL,
	"nfse_environment" text DEFAULT 'homologacao' NOT NULL,
	"nfse_layout_version" text DEFAULT 'nt009' NOT NULL,
	"nfse_provider_mode" text DEFAULT 'simulator' NOT NULL,
	"merchandise_model" text DEFAULT 'none' NOT NULL,
	"nfe55_enabled" boolean DEFAULT false NOT NULL,
	"nfce65_enabled" boolean DEFAULT false NOT NULL,
	"nfce65_homologated" boolean DEFAULT false NOT NULL,
	"merchandise_environment" text DEFAULT 'homologacao' NOT NULL,
	"merchandise_provider_mode" text DEFAULT 'simulator' NOT NULL,
	"nfce_csc_id" text,
	"nfce_csc_token_encrypted" text,
	"nfce_csc_key_version" text,
	"default_nfse_series" text DEFAULT '1' NOT NULL,
	"default_nfe55_series" integer DEFAULT 1 NOT NULL,
	"default_nfce65_series" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_issuers_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "fiscal_issuers_org_cnpj_uq" UNIQUE("organization_id","cnpj"),
	CONSTRAINT "fiscal_issuers_cnpj_chk" CHECK ("fiscal_issuers"."cnpj" ~ '^[0-9A-Z]{12}[0-9]{2}$'),
	CONSTRAINT "fiscal_issuers_uf_chk" CHECK ("fiscal_issuers"."uf" ~ '^[A-Z]{2}$'),
	CONSTRAINT "fiscal_issuers_ibge_chk" CHECK ("fiscal_issuers"."ibge_municipality_code" ~ '^[0-9]{7}$'),
	CONSTRAINT "fiscal_issuers_tax_regime_chk" CHECK ("fiscal_issuers"."tax_regime" IN ('simples_nacional', 'mei', 'lucro_presumido', 'lucro_real')),
	CONSTRAINT "fiscal_issuers_crt_chk" CHECK ("fiscal_issuers"."crt" IN (1, 2, 3, 4)),
	CONSTRAINT "fiscal_issuers_nfse_env_chk" CHECK ("fiscal_issuers"."nfse_environment" IN ('homologacao', 'producao')),
	CONSTRAINT "fiscal_issuers_nfse_layout_chk" CHECK ("fiscal_issuers"."nfse_layout_version" IN ('nt004', 'nt009')),
	CONSTRAINT "fiscal_issuers_merch_model_chk" CHECK ("fiscal_issuers"."merchandise_model" IN ('none', '65', '55')),
	CONSTRAINT "fiscal_issuers_merch_env_chk" CHECK ("fiscal_issuers"."merchandise_environment" IN ('homologacao', 'producao')),
	CONSTRAINT "fiscal_issuers_status_chk" CHECK ("fiscal_issuers"."status" IN ('active', 'inactive')),
	CONSTRAINT "fiscal_issuers_version_chk" CHECK ("fiscal_issuers"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "fiscal_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"fiscal_document_id" uuid NOT NULL,
	"command_id" uuid NOT NULL,
	"job_type" text DEFAULT 'emit' NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"idempotency_key" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_by" text,
	"claimed_at" timestamp with time zone,
	"lease_expires_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"latency_ms" integer,
	"last_error_code" text,
	"last_error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_jobs_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "fiscal_jobs_org_idem_uq" UNIQUE("organization_id","idempotency_key"),
	CONSTRAINT "fiscal_jobs_type_chk" CHECK ("fiscal_jobs"."job_type" IN ('emit', 'reconcile', 'cancel', 'regenerate_pdf')),
	CONSTRAINT "fiscal_jobs_status_chk" CHECK ("fiscal_jobs"."status" IN ('queued', 'claimed', 'completed', 'retry_scheduled', 'dead_letter')),
	CONSTRAINT "fiscal_jobs_attempts_chk" CHECK ("fiscal_jobs"."attempts" >= 0 AND "fiscal_jobs"."max_attempts" >= 1)
);
--> statement-breakpoint
CREATE TABLE "fiscal_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"command_id" uuid NOT NULL,
	"fiscal_document_id" uuid,
	"dedupe_key" text NOT NULL,
	"severity" text DEFAULT 'info' NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"action_href" text NOT NULL,
	"action_label" text NOT NULL,
	"read_at" timestamp with time zone,
	"toast_displayed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_notif_org_user_dedupe_uq" UNIQUE("organization_id","user_id","dedupe_key"),
	CONSTRAINT "fiscal_notif_severity_chk" CHECK ("fiscal_notifications"."severity" IN ('info', 'success', 'warning', 'destructive'))
);
--> statement-breakpoint
CREATE TABLE "fiscal_product_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"ncm" text NOT NULL,
	"cest" text,
	"gtin" text,
	"origin" integer DEFAULT 0 NOT NULL,
	"commercial_unit" text DEFAULT 'UN' NOT NULL,
	"cfop_internal" text DEFAULT '5102' NOT NULL,
	"cfop_interstate" text DEFAULT '6102' NOT NULL,
	"csosn" text DEFAULT '102' NOT NULL,
	"icms_cst" text,
	"pis_cst" text DEFAULT '49' NOT NULL,
	"cofins_cst" text DEFAULT '49' NOT NULL,
	"catalog_version" text NOT NULL,
	"effective_from" date NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_prod_profiles_org_prod_uq" UNIQUE("organization_id","product_id"),
	CONSTRAINT "fiscal_prod_profiles_ncm_chk" CHECK ("fiscal_product_profiles"."ncm" ~ '^[0-9]{8}$'),
	CONSTRAINT "fiscal_prod_profiles_cest_chk" CHECK ("fiscal_product_profiles"."cest" IS NULL OR "fiscal_product_profiles"."cest" ~ '^[0-9]{7}$'),
	CONSTRAINT "fiscal_prod_profiles_origin_chk" CHECK ("fiscal_product_profiles"."origin" >= 0 AND "fiscal_product_profiles"."origin" <= 8),
	CONSTRAINT "fiscal_prod_profiles_cfop_chk" CHECK ("fiscal_product_profiles"."cfop_internal" ~ '^[0-9]{4}$' AND "fiscal_product_profiles"."cfop_interstate" ~ '^[0-9]{4}$'),
	CONSTRAINT "fiscal_prod_profiles_status_chk" CHECK ("fiscal_product_profiles"."status" IN ('active', 'inactive')),
	CONSTRAINT "fiscal_prod_profiles_version_chk" CHECK ("fiscal_product_profiles"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "fiscal_sequences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"issuer_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"document_type" text NOT NULL,
	"series" text NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_seq_scope_uq" UNIQUE("organization_id","issuer_id","environment","document_type","series"),
	CONSTRAINT "fiscal_seq_last_num_chk" CHECK ("fiscal_sequences"."last_number" >= 0),
	CONSTRAINT "fiscal_seq_env_chk" CHECK ("fiscal_sequences"."environment" IN ('homologacao', 'producao')),
	CONSTRAINT "fiscal_seq_doc_type_chk" CHECK ("fiscal_sequences"."document_type" IN ('nfse', 'nfe_55', 'nfce_65'))
);
--> statement-breakpoint
CREATE TABLE "fiscal_service_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"issuer_id" uuid NOT NULL,
	"service_id" uuid,
	"name" text NOT NULL,
	"catalog_version" text NOT NULL,
	"catalog_source" text NOT NULL,
	"effective_from" date NOT NULL,
	"effective_until" date,
	"cnae" text NOT NULL,
	"c_trib_nac" text NOT NULL,
	"c_trib_mun" text,
	"nbs_code" text,
	"service_description_template" text,
	"iss_rate_bps" integer DEFAULT 0 NOT NULL,
	"iss_retained" boolean DEFAULT false NOT NULL,
	"iss_exigibility" text DEFAULT '1' NOT NULL,
	"ibs_cbs_cst" text DEFAULT '000' NOT NULL,
	"ibs_cbs_class_trib" text DEFAULT '000001' NOT NULL,
	"c_ind_op" text DEFAULT '050101' NOT NULL,
	"fin_nfse" text DEFAULT '0' NOT NULL,
	"ind_final" text DEFAULT '1' NOT NULL,
	"ind_dest" text DEFAULT '0' NOT NULL,
	"grouping_key" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fiscal_svc_profiles_org_id_uq" UNIQUE("organization_id","id"),
	CONSTRAINT "fiscal_svc_profiles_iss_rate_chk" CHECK ("fiscal_service_profiles"."iss_rate_bps" >= 0 AND "fiscal_service_profiles"."iss_rate_bps" <= 5000),
	CONSTRAINT "fiscal_svc_profiles_status_chk" CHECK ("fiscal_service_profiles"."status" IN ('active', 'inactive')),
	CONSTRAINT "fiscal_svc_profiles_version_chk" CHECK ("fiscal_service_profiles"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "fiscal_artifacts" ADD CONSTRAINT "fiscal_artifacts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_artifacts" ADD CONSTRAINT "fiscal_artifacts_doc_fk" FOREIGN KEY ("organization_id","fiscal_document_id") REFERENCES "public"."fiscal_documents"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_attempts" ADD CONSTRAINT "fiscal_attempts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_attempts" ADD CONSTRAINT "fiscal_attempts_doc_fk" FOREIGN KEY ("organization_id","fiscal_document_id") REFERENCES "public"."fiscal_documents"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_attempts" ADD CONSTRAINT "fiscal_attempts_job_fk" FOREIGN KEY ("organization_id","fiscal_job_id") REFERENCES "public"."fiscal_jobs"("organization_id","id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_certificates" ADD CONSTRAINT "fiscal_certificates_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_certificates" ADD CONSTRAINT "fiscal_certificates_uploaded_by_user_id_user_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_certificates" ADD CONSTRAINT "fiscal_certs_issuer_fk" FOREIGN KEY ("organization_id","issuer_id") REFERENCES "public"."fiscal_issuers"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_document_items" ADD CONSTRAINT "fiscal_document_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_document_items" ADD CONSTRAINT "fiscal_doc_items_doc_fk" FOREIGN KEY ("organization_id","fiscal_document_id") REFERENCES "public"."fiscal_documents"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_document_items" ADD CONSTRAINT "fiscal_doc_items_cmd_item_fk" FOREIGN KEY ("organization_id","command_item_id") REFERENCES "public"."command_items"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_documents_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_docs_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_docs_org_loc_cmd_fk" FOREIGN KEY ("organization_id","location_id","command_id") REFERENCES "public"."commands"("organization_id","location_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_docs_issuer_fk" FOREIGN KEY ("organization_id","issuer_id") REFERENCES "public"."fiscal_issuers"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_documents" ADD CONSTRAINT "fiscal_docs_cert_fk" FOREIGN KEY ("organization_id","certificate_id") REFERENCES "public"."fiscal_certificates"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_events" ADD CONSTRAINT "fiscal_events_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_events" ADD CONSTRAINT "fiscal_events_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_events" ADD CONSTRAINT "fiscal_events_doc_fk" FOREIGN KEY ("organization_id","fiscal_document_id") REFERENCES "public"."fiscal_documents"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_issuer_locations" ADD CONSTRAINT "fiscal_issuer_locations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_issuer_locations" ADD CONSTRAINT "fiscal_issuer_locs_issuer_fk" FOREIGN KEY ("organization_id","issuer_id") REFERENCES "public"."fiscal_issuers"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_issuer_locations" ADD CONSTRAINT "fiscal_issuer_locs_location_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_issuers" ADD CONSTRAINT "fiscal_issuers_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_issuers" ADD CONSTRAINT "fiscal_issuers_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_issuers" ADD CONSTRAINT "fiscal_issuers_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_jobs" ADD CONSTRAINT "fiscal_jobs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_jobs" ADD CONSTRAINT "fiscal_jobs_doc_fk" FOREIGN KEY ("organization_id","fiscal_document_id") REFERENCES "public"."fiscal_documents"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_jobs" ADD CONSTRAINT "fiscal_jobs_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_notifications" ADD CONSTRAINT "fiscal_notifications_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_notifications" ADD CONSTRAINT "fiscal_notifications_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_notifications" ADD CONSTRAINT "fiscal_notif_org_loc_fk" FOREIGN KEY ("organization_id","location_id") REFERENCES "public"."locations"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_notifications" ADD CONSTRAINT "fiscal_notif_doc_fk" FOREIGN KEY ("organization_id","fiscal_document_id") REFERENCES "public"."fiscal_documents"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_product_profiles" ADD CONSTRAINT "fiscal_product_profiles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_product_profiles" ADD CONSTRAINT "fiscal_product_profiles_updated_by_user_id_user_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_product_profiles" ADD CONSTRAINT "fiscal_prod_profiles_prod_fk" FOREIGN KEY ("organization_id","product_id") REFERENCES "public"."products"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_sequences" ADD CONSTRAINT "fiscal_sequences_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_sequences" ADD CONSTRAINT "fiscal_seq_issuer_fk" FOREIGN KEY ("organization_id","issuer_id") REFERENCES "public"."fiscal_issuers"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_service_profiles" ADD CONSTRAINT "fiscal_service_profiles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_service_profiles" ADD CONSTRAINT "fiscal_service_profiles_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_service_profiles" ADD CONSTRAINT "fiscal_svc_profiles_issuer_fk" FOREIGN KEY ("organization_id","issuer_id") REFERENCES "public"."fiscal_issuers"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_service_profiles" ADD CONSTRAINT "fiscal_svc_profiles_service_fk" FOREIGN KEY ("organization_id","service_id") REFERENCES "public"."services"("organization_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fiscal_artifacts_doc_idx" ON "fiscal_artifacts" USING btree ("fiscal_document_id");--> statement-breakpoint
CREATE INDEX "fiscal_attempts_doc_created_idx" ON "fiscal_attempts" USING btree ("fiscal_document_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_certs_one_active_per_issuer_uidx" ON "fiscal_certificates" USING btree ("organization_id","issuer_id") WHERE "fiscal_certificates"."status" = 'active';--> statement-breakpoint
CREATE INDEX "fiscal_certs_org_issuer_created_idx" ON "fiscal_certificates" USING btree ("organization_id","issuer_id","created_at");--> statement-breakpoint
CREATE INDEX "fiscal_doc_items_doc_line_idx" ON "fiscal_document_items" USING btree ("fiscal_document_id","line_number");--> statement-breakpoint
CREATE INDEX "fiscal_docs_org_loc_created_idx" ON "fiscal_documents" USING btree ("organization_id","location_id","created_at");--> statement-breakpoint
CREATE INDEX "fiscal_docs_org_cmd_idx" ON "fiscal_documents" USING btree ("organization_id","command_id");--> statement-breakpoint
CREATE INDEX "fiscal_docs_org_status_idx" ON "fiscal_documents" USING btree ("organization_id","location_id","official_status","processing_status");--> statement-breakpoint
CREATE INDEX "fiscal_events_doc_created_idx" ON "fiscal_events" USING btree ("fiscal_document_id","created_at");--> statement-breakpoint
CREATE INDEX "fiscal_issuers_org_status_idx" ON "fiscal_issuers" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "fiscal_jobs_claim_idx" ON "fiscal_jobs" USING btree ("status","available_at","lease_expires_at");--> statement-breakpoint
CREATE INDEX "fiscal_jobs_org_doc_idx" ON "fiscal_jobs" USING btree ("organization_id","fiscal_document_id");--> statement-breakpoint
CREATE INDEX "fiscal_notif_user_unread_idx" ON "fiscal_notifications" USING btree ("organization_id","location_id","user_id","read_at","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_svc_profiles_issuer_service_uidx" ON "fiscal_service_profiles" USING btree ("organization_id","issuer_id","service_id") WHERE "fiscal_service_profiles"."service_id" IS NOT NULL AND "fiscal_service_profiles"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_svc_profiles_issuer_default_uidx" ON "fiscal_service_profiles" USING btree ("organization_id","issuer_id") WHERE "fiscal_service_profiles"."service_id" IS NULL AND "fiscal_service_profiles"."status" = 'active';
--> statement-breakpoint
-- Permissões granulares de emissores, certificados A1, tributação e faturamento fiscal (Plano 04G)
INSERT INTO "permissions" ("code", "description")
VALUES
  ('fiscal:view', 'Consultar central fiscal, notas, XML e PDFs autorizados'),
  ('fiscal:issuers_manage', 'Configurar estabelecimentos emissores e certificado digital A1'),
  ('fiscal:tax_config_manage', 'Configurar perfis fiscais de serviços e classificação de mercadorias'),
  ('fiscal:emit', 'Solicitar emissão fiscal no fechamento da comanda'),
  ('fiscal:reprocess', 'Consultar autoridade, corrigir pendências e reprocessar documentos fiscais'),
  ('fiscal:cancel', 'Solicitar cancelamento formal de documentos fiscais')
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_code", "permission_code")
VALUES
  ('proprietario', 'fiscal:view'),
  ('proprietario', 'fiscal:issuers_manage'),
  ('proprietario', 'fiscal:tax_config_manage'),
  ('proprietario', 'fiscal:emit'),
  ('proprietario', 'fiscal:reprocess'),
  ('proprietario', 'fiscal:cancel'),
  ('gestor', 'fiscal:view'),
  ('gestor', 'fiscal:tax_config_manage'),
  ('gestor', 'fiscal:emit'),
  ('gestor', 'fiscal:reprocess'),
  ('gestor', 'fiscal:cancel'),
  ('recepcionista', 'fiscal:emit')
ON CONFLICT ("role_code", "permission_code") DO NOTHING;
