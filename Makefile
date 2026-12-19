# Capbase — common dev & production commands.
# Run `make help` to list every target.

# Backfill window/limit/source (override: `make ingest DAYS=30 LIMIT=500 SOURCE=SEC_EDGAR`).
DAYS   ?= 90
LIMIT  ?= 100000
SOURCE ?= all

COMPOSE := docker compose

.DEFAULT_GOAL := help

# ---------------------------------------------------------------------------
# Setup
# ---------------------------------------------------------------------------

.PHONY: install
install: ## Install all workspace dependencies (yarn)
	yarn install

# ---------------------------------------------------------------------------
# Local development (apps run on the host, Postgres in Docker)
# ---------------------------------------------------------------------------

.PHONY: db-up
db-up: ## Start Postgres + apply migrations (non-destructive; keeps existing data)
	$(COMPOSE) up -d --wait postgres
	yarn workspace @repo/db generate
	yarn workspace @repo/db migrate:deploy

.PHONY: db-init
db-init: db-up ## First-time setup: start Postgres, migrate, then apply all seed phases (incl. demo)
	SEED_DEMO=true yarn workspace @repo/db seed

.PHONY: dev
dev: ## Run web (:3001), api (:3000) and jobs (:3002) with hot reload
	yarn dev

.PHONY: build
build: ## Build all workspaces (turbo)
	yarn build

.PHONY: test
test: ## Run unit tests
	yarn test

.PHONY: test-e2e
test-e2e: ## Run end-to-end tests (needs Postgres up)
	yarn test:e2e

.PHONY: lint
lint: ## Lint all workspaces
	yarn lint

.PHONY: mail-preview
mail-preview: ## Render every email template to apps/api/.mail-preview/ for a browser
	yarn workspace api mail:preview

# ---------------------------------------------------------------------------
# Database (packages/db, @repo/db)
# ---------------------------------------------------------------------------

.PHONY: db-generate
db-generate: ## Regenerate the Prisma client
	yarn workspace @repo/db generate

.PHONY: db-migrate
db-migrate: ## Create + apply a dev migration
	yarn workspace @repo/db migrate

.PHONY: db-seed
db-seed: ## Apply pending seed phases (incl. demo; skips already-applied ones)
	SEED_DEMO=true yarn workspace @repo/db seed

.PHONY: db-baseline
db-baseline: ## Mark all seed phases as applied WITHOUT running them (existing DBs)
	yarn workspace @repo/db seed:baseline

.PHONY: db-reset
db-reset: ## DESTRUCTIVE: wipe all data, then re-apply every seed phase (incl. demo)
	yarn workspace @repo/db reset

.PHONY: db-verify-fresh
db-verify-fresh: ## Prove a prod-style rebuild works: migrate + seed a throwaway database
	@scripts/verify-fresh-db.sh

# ---------------------------------------------------------------------------
# Backup / transfer (see docs/DATA_REBUILD.md → "Shipping the local dataset")
# ---------------------------------------------------------------------------

.PHONY: db-dump
db-dump: ## Dump the local DB to backups/ (DATA_ONLY=1 for rows without schema)
	@scripts/db-dump.sh

.PHONY: db-dump-prod
db-dump-prod: ## Dump a PRODUCTION-READY copy of the local DB: demo + e2e test data stripped (local DB untouched)
	@scripts/db-dump-prod.sh

.PHONY: db-restore
db-restore: ## DESTRUCTIVE: recreate the LOCAL db from a dump (FILE=backups/….dump)
	@scripts/db-restore.sh

# Needs a DATABASE_URL the LOCAL container can dial. Production Postgres is
# loopback-only, so use `make deploy-restore` for the VPS.
.PHONY: db-restore-remote
db-restore-remote: ## DESTRUCTIVE: restore into a reachable DB URL (FILE=… URL=… CONFIRM=yes; prod → deploy-restore)
	@scripts/db-restore.sh

.PHONY: deploy-restore
deploy-restore: ## [laptop] DESTRUCTIVE: ship a local dump to prod (FILE=… VPS=user@host CONFIRM=yes)
	@scripts/deploy-restore.sh

# Production Postgres binds loopback only, so remote psql goes through SSH —
# no firewall rule to maintain, and it survives your home IP changing.
TUNNEL_PORT ?= 5433

.PHONY: db-tunnel
db-tunnel: ## [laptop] SSH-tunnel the VPS Postgres to localhost (VPS=user@host [TUNNEL_PORT=5433])
	@test -n "$(VPS)" || { echo "❌ VPS= is required, e.g. make db-tunnel VPS=root@1.2.3.4"; exit 1; }
	@echo "==> Tunnelling $(VPS):5432 → localhost:$(TUNNEL_PORT). Ctrl-C to close."
	@echo "    Connect with: psql 'postgresql://capbase:<POSTGRES_PASSWORD>@localhost:$(TUNNEL_PORT)/capbase'"
	ssh -N -L $(TUNNEL_PORT):127.0.0.1:5432 $(VPS)

# ---------------------------------------------------------------------------
# Ingestion (SEC EDGAR Form D/S-1, Wikidata, SEC Form ADV + Schedule D funds,
# SEC Form C, SBIR awards, Innovate UK grants, Companies House, CORDIS, GLEIF,
# Brønnøysund, SIRENE)
# ---------------------------------------------------------------------------

.PHONY: ingest
ingest: ## Run a local backfill (DAYS=N LIMIT=N SOURCE=all|SEC_EDGAR|WIKIDATA|SEC_ADV|SEC_ADV_FUNDS|SEC_FORM_C|SBIR|INNOVATE_UK|CORDIS|GLEIF|COMPANIES_HOUSE|BRREG|SIRENE|SEC_S1|PARTNER)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill.js $(DAYS) $(LIMIT) $(SOURCE)

# The *-prod targets run inside the DEPLOYED stack (COMPOSE_STACK), not the root
# dev compose file — that one hardcodes the local `capbase:capbase` credentials.
.PHONY: ingest-prod
ingest-prod: ## [VPS] Run a backfill inside the deployed jobs container (DAYS=N LIMIT=N SOURCE=...)
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js $(DAYS) $(LIMIT) $(SOURCE)

.PHONY: ingest-investors
ingest-investors: ## Rebuild the investor universe (SEC Form ADV + Wikidata firms)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill.js 1 100000 SEC_ADV
	cd apps/jobs && node dist/backfill.js 1 100000 WIKIDATA

.PHONY: ingest-investors-prod
ingest-investors-prod: ## [VPS] Rebuild the investor universe inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js 1 100000 SEC_ADV
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js 1 100000 WIKIDATA

# Funds need their managers to exist, so SEC_ADV runs first — a fund whose
# manager is not in the Investor table is dropped rather than guessed at.
.PHONY: ingest-funds
ingest-funds: ## Rebuild the private-fund universe (SEC Form ADV Schedule D 7.B.(1))
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill.js 1 1000000 SEC_ADV_FUNDS

.PHONY: ingest-funds-prod
ingest-funds-prod: ## [VPS] Rebuild the private-fund universe inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js 1 1000000 SEC_ADV_FUNDS

# Innovate UK before Companies House: the register sweep keeps every number the
# grantees (and Wikidata's P2622) already hold, whatever the company's size.
.PHONY: ingest-uk
ingest-uk: ## Ingest the UK sources (Innovate UK → Companies House)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill.js 1 1000000 INNOVATE_UK
	cd apps/jobs && node dist/backfill.js 1 1000000 COMPANIES_HOUSE

.PHONY: ingest-uk-prod
ingest-uk-prod: ## [VPS] Ingest UK sources inside the deployed jobs container (Innovate UK → Companies House)
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js 1 1000000 INNOVATE_UK
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js 1 1000000 COMPANIES_HOUSE

# CORDIS and GLEIF before the registers (they keep every number those wrote);
# GLEIF a second time last, to reach the registers' own new rows.
.PHONY: ingest-eu
ingest-eu: ## Ingest the EU sources (CORDIS → GLEIF → Brønnøysund → SIRENE → GLEIF)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill.js 1 10000000 CORDIS
	cd apps/jobs && node dist/backfill.js 1 10000000 GLEIF
	cd apps/jobs && node dist/backfill.js 1 10000000 BRREG
	cd apps/jobs && node dist/backfill.js 1 10000000 SIRENE
	cd apps/jobs && node dist/backfill.js 1 10000000 GLEIF

.PHONY: ingest-eu-prod
ingest-eu-prod: ## [VPS] Ingest the EU sources inside the deployed jobs container (CORDIS → GLEIF → BRREG → SIRENE → GLEIF)
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js 1 10000000 CORDIS
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js 1 10000000 GLEIF
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js 1 10000000 BRREG
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js 1 10000000 SIRENE
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js 1 10000000 GLEIF

.PHONY: wikidata-prod
wikidata-prod: ## [VPS] Re-run the Wikidata enrichment inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill.js 1 1000000 WIKIDATA

.PHONY: ingest-all
ingest-all: ## Full data rebuild from every source (DAYS=N, default 3650). See docs/DATA_REBUILD.md
# Order is forced: funds need their managers (SEC_ADV) to exist, and the Form D
# walk can only date and size a fund SEC_ADV_FUNDS has already named.
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill.js 1 1000000 SEC_ADV
	cd apps/jobs && node dist/backfill.js 1 1000000 SEC_ADV_FUNDS
	cd apps/jobs && node dist/backfill.js $(or $(DAYS),3650) 1000000 SEC_EDGAR
	cd apps/jobs && node dist/backfill.js 1 1000000 WIKIDATA
	cd apps/jobs && node dist/backfill.js 1 1000000 SEC_FORM_C
	cd apps/jobs && node dist/backfill.js 1 1000000 SBIR
# UK and EU after WIKIDATA (whose P2622/P1616/P2333 numbers the register sweeps
# must already know); the grant sources (Innovate UK, CORDIS) before the
# registers for the same reason; GLEIF between them, so it sees CORDIS's
# VAT-derived numbers and the registers see the numbers it attaches. GLEIF runs
# again last to reach the registers' own new rows.
	cd apps/jobs && node dist/backfill.js 1 1000000 INNOVATE_UK
	cd apps/jobs && node dist/backfill.js 1 1000000 CORDIS
	cd apps/jobs && node dist/backfill.js 1 10000000 GLEIF
	cd apps/jobs && node dist/backfill.js 1 1000000 COMPANIES_HOUSE
	cd apps/jobs && node dist/backfill.js 1 1000000 BRREG
	cd apps/jobs && node dist/backfill.js 1 1000000 SIRENE
	cd apps/jobs && node dist/backfill.js 1 10000000 GLEIF
	cd apps/jobs && node dist/backfill.js 1 1000000 SEC_S1
	cd apps/jobs && node dist/backfill-sectors.js
	cd apps/jobs && node dist/backfill-verticals.js
	cd apps/jobs && node dist/backfill-geography.js
# Identifiers before merge detection (the detector reads them), and both before
# citations, which is unchanged.
	cd apps/jobs && node dist/backfill-identifiers.js
# People are collapsed AFTER identifiers (the QID pass writes through the same
# crosswalk) and BEFORE merge detection, which sweeps the variants it leaves.
	cd apps/jobs && node dist/backfill-people.js
	cd apps/jobs && node dist/detect-merges.js
	cd apps/jobs && node dist/backfill-citations.js

.PHONY: backfill-sectors
backfill-sectors: ## Fill missing Company.primarySector from stored industry values
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-sectors.js

.PHONY: backfill-sectors-prod
backfill-sectors-prod: ## [VPS] Fill missing sectors inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-sectors.js

.PHONY: backfill-geography
backfill-geography: ## Fill missing Company/Investor countryCode from stored hq values (no network; re-runnable)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-geography.js

.PHONY: backfill-geography-prod
backfill-geography-prod: ## [VPS] Fill missing countries inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-geography.js

.PHONY: backfill-verticals
backfill-verticals: ## Derive Company.verticals from stored industry labels (no network; re-runnable, idempotent)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-verticals.js

.PHONY: backfill-verticals-prod
backfill-verticals-prod: ## [VPS] Derive company verticals inside the deployed jobs container (re-run after a mapping change)
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-verticals.js

.PHONY: audit-verticals
audit-verticals: ## Read-only vertical coverage audit (server-enforced read-only session; never writes)
	yarn workspace jobs build
	cd apps/jobs && node --env-file-if-exists=.env dist/audit-verticals.js

.PHONY: audit-verticals-prod
audit-verticals-prod: ## [VPS] Read-only vertical coverage audit inside the deployed jobs container (never writes)
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/audit-verticals.js

.PHONY: backfill-citations
backfill-citations: ## Mint Source/Citation rows for every ingested row (no network; re-runnable)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-citations.js

.PHONY: backfill-citations-prod
backfill-citations-prod: ## [VPS] Mint citations inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-citations.js

.PHONY: backfill-identifiers
backfill-identifiers: ## Mint EntityIdentifier rows from stored provenance (no network; re-runnable)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-identifiers.js

.PHONY: backfill-identifiers-prod
backfill-identifiers-prod: ## [VPS] Mint identifiers inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-identifiers.js

.PHONY: backfill-people
backfill-people: ## Collapse PersonRole rows into one Person per human (no network; re-runnable)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-people.js

.PHONY: backfill-people-prod
backfill-people-prod: ## [VPS] Collapse role rows into people inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-people.js

# Licensed partner snapshot (manual, never on a cron, never in SOURCE=all).
# Load the stage file into the `partner_stage` schema, run the stages in order
# (firms → funds → companies → commitments → metrics; STAGE= one or a comma
# list, empty = all), then drop the schema. See docs/DATA_REBUILD.md.
.PHONY: partner-stage-load
partner-stage-load: ## Load the partner stage file into schema partner_stage (FILE=partner-stage-….sql[.zst|.gz])
	@scripts/partner-stage.sh load "$(FILE)"

.PHONY: partner-stage-drop
partner-stage-drop: ## Drop schema partner_stage once the partner import is done
	@scripts/partner-stage.sh drop

.PHONY: partner-stage-status
partner-stage-status: ## Row counts of the loaded partner_stage schema (or "not loaded")
	@scripts/partner-stage.sh status

.PHONY: ingest-partner
ingest-partner: ## Import the licensed partner snapshot (STAGE=firms|funds|companies|commitments|metrics, empty = all)
	yarn workspace jobs build
	cd apps/jobs && PARTNER_STAGES=$(STAGE) node dist/backfill.js 1 10000000 PARTNER

.PHONY: backfill-fund-slugs
backfill-fund-slugs: ## Give every fund without one a /funds/<slug> page address (no network; re-runnable)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-fund-slugs.js

.PHONY: backfill-directory-counts
backfill-directory-counts: ## Recompute the /people and /investors sort counts (no network; re-runnable)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-directory-counts.js

.PHONY: backfill-registry-only
backfill-registry-only: ## Recompute the company indexing flags, registry-only + thin profile (noindex, out of the sitemap; no network; re-runnable)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-registry-only.js

# Reconstructs partner provenance for data loaded before ingest recorded it.
# Needs partner_stage loaded; run it BEFORE any further partner stage and before
# partner-stage-drop. Idempotent (a second run changes 0 rows).
.PHONY: backfill-partner-provenance
backfill-partner-provenance: ## Mark partner-only rows and partner-written fields (needs partner_stage; no network; re-runnable)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-partner-provenance.js

# Fills the industry and location the partner states on companies it matched
# but did not create (enrichment used to skip both). Needs partner_stage loaded;
# run before partner-stage-drop. Idempotent (a second run writes 0 rows).
.PHONY: backfill-partner-company-facts
backfill-partner-company-facts: ## Fill partner industry/location on matched companies left blank (needs partner_stage; no network; re-runnable)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-partner-company-facts.js

# Writes the partner's reported investor focus (stages, strategies, industries,
# geography, initial-equity / typical-commitment ranges) onto firms it owns or
# matched by domain. Needs a v2 partner_stage. No firms re-run, no people or
# contacts. Idempotent (a second run writes 0 rows).
.PHONY: backfill-partner-investor-focus
backfill-partner-investor-focus: ## Write the partner's reported investor focus onto owned/domain-matched firms (needs a v2 partner_stage; no network; re-runnable)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-partner-investor-focus.js

# Company-match repair: separates companies ingestion wrongly combined, from the
# partner's original identities, with a journaled, reversible apply. Runbook:
# docs/DATA_REBUILD.md → "Repairing wrongly combined companies". `fix` only ever
# audits. Writes need MODE=apply|rollback, the exact EXPECT_DB fingerprint and
# CONFIRM=yes. Results (OUT=) are private files under backups/ (gitignored).
REPAIR_CLI = node --env-file-if-exists=apps/jobs/.env apps/jobs/dist/company-match-repair.js
REPAIR_ARGS = --snapshot "$(SNAPSHOT)" --out "$(OUT)" --plan "$(PLAN)" --run "$(RUN)" --expect-db "$(EXPECT_DB)" \
	--confirm "$(CONFIRM)" --slug "$(SLUG)" --limit-groups "$(LIMIT_GROUPS)" --bindings "$(or $(BINDINGS),none)" \
	--limit-binding-batches "$(LIMIT_BINDING_BATCHES)" --label "$(LABEL)"

.PHONY: prepare-company-repair-snapshot
prepare-company-repair-snapshot: ## Build the private repair source bundle OFFLINE from the stage file (FILE=… OUT=…; no database)
	@test -n "$(FILE)" && test -n "$(OUT)" || { echo "usage: make prepare-company-repair-snapshot FILE=stage.sql.gz OUT=dir [EXPECT_SHA256=…]"; exit 2; }
	python3 -I scripts/prepare-company-repair-snapshot.py --input "$(FILE)" --out "$(OUT)" $(if $(EXPECT_SHA256),--expect-sha256 "$(EXPECT_SHA256)")

.PHONY: fix
fix: ## Read-only company-match audit (SNAPSHOT=bundle OUT=dir) — never writes
	yarn workspace jobs build
	$(REPAIR_CLI) audit --snapshot "$(SNAPSHOT)" --out "$(OUT)"

.PHONY: repair-company-matches
repair-company-matches: ## Company-match repair, explicit MODE=plan|apply|verify|rollback|fingerprint (see docs/DATA_REBUILD.md)
	@test -n "$(MODE)" || { echo "MODE is required: audit | plan | apply | verify | rollback | fingerprint"; exit 2; }
	yarn workspace jobs build
	$(REPAIR_CLI) "$(MODE)" $(REPAIR_ARGS)

.PHONY: test-company-repair
test-company-repair: ## Focused unit tests: identity policy, ingest, merge detector, repair planner, snapshot preparer
	python3 -m unittest discover -s scripts/tests
	cd apps/jobs && npx jest --coverage=false src/ingest/company-matcher src/ingest/ingest.service src/ingest/merge-detector src/repair src/sources/partner

.PHONY: test-company-repair-integration
test-company-repair-integration: ## Real-PostgreSQL repair suite in a task-owned throwaway database (dropped after)
	@scripts/test-company-repair-integration.sh company-match-repair

.PHONY: test-investor-focus-integration
test-investor-focus-integration: ## Real-PostgreSQL investor-focus suite in a task-owned throwaway database (dropped after)
	@scripts/test-company-repair-integration.sh investor-focus

.PHONY: test-eu-identity-integration
test-eu-identity-integration: ## Real-PostgreSQL EU identity suite (CORDIS + GLEIF + SIRENE join, register guard, registryOnly) in a throwaway database
	@scripts/test-company-repair-integration.sh eu-identity

.PHONY: test-fund-mandate-integration
test-fund-mandate-integration: ## Real-PostgreSQL fund-mandate suite in a task-owned throwaway database
	@scripts/test-company-repair-integration.sh fund-mandate

.PHONY: check-company-repair
check-company-repair: test-company-repair test-company-repair-integration ## Every required company-repair check (+ jobs lint, whitespace)
	yarn workspace jobs lint
	git diff --check

.PHONY: purge-sbir-people
purge-sbir-people: ## One-shot: delete SBIR person rows read from 'Contact Name' (federal program officers)
	yarn workspace jobs build
	cd apps/jobs && node dist/purge-sbir-people.js

.PHONY: purge-sbir-people-prod
purge-sbir-people-prod: ## [VPS] Delete the SBIR agency-contact person rows inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/purge-sbir-people.js

# Dry run by default (lists what would go and why rows are skipped);
# CONFIRM=yes deletes. Not part of ingest-all: the seed no longer returns projects.
.PHONY: purge-wikidata-projects
purge-wikidata-projects: ## One-shot: delete Wikidata EIB *project* rows (P31=Q170584). Dry run unless CONFIRM=yes
	yarn workspace jobs build
	cd apps/jobs && CONFIRM=$(CONFIRM) node dist/purge-wikidata-projects.js

.PHONY: purge-wikidata-projects-prod
purge-wikidata-projects-prod: ## [VPS] Purge the Wikidata project rows inside the deployed jobs container (dry run unless CONFIRM=yes)
	$(COMPOSE_STACK) run --rm -e CONFIRM=$(CONFIRM) jobs node apps/jobs/dist/purge-wikidata-projects.js

.PHONY: merge-candidates
merge-candidates: ## Propose duplicate pairs from shared domain / normalized name (re-runnable)
	yarn workspace jobs build
	cd apps/jobs && node dist/detect-merges.js

# The stage targets run psql inside the capbase-postgres container, so on a
# split topology run them on the DB box.
.PHONY: partner-stage-load-prod
partner-stage-load-prod: ## [VPS] Load the partner stage file into schema partner_stage (FILE=/path/outside/repo/…)
	@scripts/partner-stage.sh load "$(FILE)"

.PHONY: partner-stage-drop-prod
partner-stage-drop-prod: ## [VPS] Drop schema partner_stage after the partner import
	@scripts/partner-stage.sh drop

.PHONY: ingest-partner-prod
ingest-partner-prod: ## [VPS] Import the partner snapshot inside the deployed jobs container (STAGE=…)
	$(COMPOSE_STACK) run --rm -e PARTNER_STAGES=$(STAGE) jobs node apps/jobs/dist/backfill.js 1 10000000 PARTNER

.PHONY: backfill-partner-provenance-prod
backfill-partner-provenance-prod: ## [VPS] Mark partner-only rows and partner-written fields inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-partner-provenance.js

.PHONY: backfill-partner-company-facts-prod
backfill-partner-company-facts-prod: ## [VPS] Fill partner industry/location on matched companies inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-partner-company-facts.js

# Synthetic investor focus on four local firms, to check the Investment focus
# section before real data (prints their slugs). LOCAL ONLY: refuses on the VPS
# (infra/env/app.env present) and on any container but the local Postgres.
.PHONY: investor-focus-fixture
investor-focus-fixture: ## [local] Load synthetic investor focus on four firms (prints their slugs)
	@$(call investor_focus_local_only)
	@docker exec -i capbase-postgres sh -c 'psql -q -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"' < scripts/fixtures/investor-focus-fixture.sql

.PHONY: investor-focus-fixture-remove
investor-focus-fixture-remove: ## [local] Remove the synthetic investor focus rows
	@$(call investor_focus_local_only)
	@docker exec -i capbase-postgres sh -c 'psql -q -U "$$POSTGRES_USER" -d "$$POSTGRES_DB" -c "DELETE FROM \"InvestorFocus\" WHERE \"externalId\" LIKE '"'"'fixture:%'"'"'" -c "SELECT count(*) AS fixture_rows_left FROM \"InvestorFocus\" WHERE \"externalId\" LIKE '"'"'fixture:%'"'"'"'

.PHONY: fund-mandate-fixture
fund-mandate-fixture: ## [local] Load synthetic fund mandates on four funds (prints their slugs)
	@$(call investor_focus_local_only)
	@docker exec -i capbase-postgres sh -c 'psql -q -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"' < scripts/fixtures/fund-mandate-fixture.sql

.PHONY: fund-mandate-fixture-remove
fund-mandate-fixture-remove: ## [local] Remove the synthetic fund mandates
	@$(call investor_focus_local_only)
	@docker exec -i capbase-postgres sh -c 'psql -q -U "$$POSTGRES_USER" -d "$$POSTGRES_DB" -c "UPDATE \"Fund\" SET \"detailedStrategy\" = NULL, industries = '"'"'{}'"'"', verticals = '"'"'{}'"'"', \"geographicFocus\" = '"'"'{}'"'"', \"geographicExposure\" = '"'"'{}'"'"', domicile = NULL, structure = NULL, \"legalStructure\" = NULL, \"mandateReportedOn\" = NULL WHERE \"mandateReportedOn\" = DATE '"'"'2000-01-01'"'"'" -c "SELECT count(*) AS fixture_rows_left FROM \"Fund\" WHERE \"mandateReportedOn\" = DATE '"'"'2000-01-01'"'"'"'

define investor_focus_local_only
if [ "$${PG_CONTAINER:-capbase-postgres}" != "capbase-postgres" ]; then echo "❌ refusing: PG_CONTAINER is not the local capbase-postgres"; exit 1; fi; \
if [ -f infra/env/app.env ]; then echo "❌ refusing: infra/env/app.env exists — this looks like the VPS"; exit 1; fi
endef

.PHONY: backfill-partner-investor-focus-prod
backfill-partner-investor-focus-prod: ## [VPS] Write the partner's reported investor focus inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-partner-investor-focus.js

# Company-match repair on the VPS: the CLI in the already deployed jobs image,
# bundle/plan mounted read-only, results to OUT (0700, owned by you). Needs
# REPAIR_TARGET_ID (or REPAIR_TARGET_ID_FILE) provisioned for the production DB.
.PHONY: fix-prod
fix-prod: ## [VPS] Read-only company-match audit inside the deployed jobs image (SNAPSHOT=… OUT=…)
	@MODE=audit COMPOSE_STACK='$(COMPOSE_STACK)' SNAPSHOT="$(SNAPSHOT)" OUT="$(OUT)" scripts/company-repair-prod.sh

.PHONY: repair-company-matches-prod
repair-company-matches-prod: ## [VPS] Company-match repair inside the deployed jobs image (explicit MODE=…; writes need EXPECT_DB + CONFIRM=yes)
	@MODE="$(MODE)" COMPOSE_STACK='$(COMPOSE_STACK)' SNAPSHOT="$(SNAPSHOT)" OUT="$(OUT)" PLAN="$(PLAN)" RUN="$(RUN)" \
	  EXPECT_DB="$(EXPECT_DB)" CONFIRM="$(CONFIRM)" SLUG="$(SLUG)" LIMIT_GROUPS="$(LIMIT_GROUPS)" BINDINGS="$(BINDINGS)" \
	  LIMIT_BINDING_BATCHES="$(LIMIT_BINDING_BATCHES)" LABEL="$(LABEL)" scripts/company-repair-prod.sh

.PHONY: backfill-fund-slugs-prod
backfill-fund-slugs-prod: ## [VPS] Give every fund a page slug inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-fund-slugs.js

.PHONY: backfill-directory-counts-prod
backfill-directory-counts-prod: ## [VPS] Recompute the directory sort counts inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-directory-counts.js

.PHONY: backfill-registry-only-prod
backfill-registry-only-prod: ## [VPS] Recompute the company indexing flags (registry-only + thin profile) inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-registry-only.js

.PHONY: merge-candidates-prod
merge-candidates-prod: ## [VPS] Propose duplicate pairs inside the deployed jobs container
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/detect-merges.js

# ---------------------------------------------------------------------------
# Production-like stack (everything in Docker)
# ---------------------------------------------------------------------------

.PHONY: up
up: ## Build images and start the full stack (postgres + api + web + jobs)
	$(COMPOSE) up -d --build --wait

.PHONY: seed
seed: ## One-shot: load demo data into the running stack
	$(COMPOSE) --profile seed run --rm seed

.PHONY: down
down: ## Stop the stack (keeps the database volume)
	$(COMPOSE) down

.PHONY: clean
clean: ## DESTRUCTIVE: stop the LOCAL stack AND delete its database volume (CONFIRM=yes)
	@if [ "$(CONFIRM)" != "yes" ]; then \
		echo "❌ This deletes the local capbase-pgdata volume (all local data)."; \
		echo "   Re-run with: make clean CONFIRM=yes"; \
		echo "   (There is deliberately no prod equivalent — never run 'down -v' on the VPS.)"; \
		exit 1; \
	fi
	$(COMPOSE) down -v

.PHONY: logs
logs: ## Tail logs from all running services
	$(COMPOSE) logs -f

.PHONY: ps
ps: ## Show status of the stack
	$(COMPOSE) ps

# ---------------------------------------------------------------------------
# Production deployment. Single VPS is the golden path (`make deploy-all`);
# the split two-box topology still works. Run these ON the target VPS after
# `git pull`. See infra/README.md.
# ---------------------------------------------------------------------------

# Release tag for the app images: the commit being deployed (+ -dirty when the
# VPS checkout has local edits, so a tag never claims code it doesn't contain).
GIT_SHA ?= $(shell git describe --always --dirty --abbrev=12 --exclude='*' 2>/dev/null || echo unknown)
RELEASE  = IMAGE_TAG=$(GIT_SHA) GIT_SHA=$(GIT_SHA)

COMPOSE_DB  := $(COMPOSE) -p capbase -f infra/docker-compose.db.yml --env-file infra/env/db.env
COMPOSE_APP := $(COMPOSE) -p capbase -f infra/docker-compose.app.yml --env-file infra/env/app.env
COMPOSE_ALL := $(COMPOSE) -p capbase \
	-f infra/docker-compose.db.yml -f infra/docker-compose.app.yml -f infra/docker-compose.all.yml \
	--env-file infra/env/all.env

# Topology detection. infra/env/app.env present → split VPS (this box runs only
# the app stack). Otherwise → single VPS, the golden path, where "the stack"
# includes Postgres — so deploy-down/logs/ps/seed must cover it too.
ifneq ($(wildcard infra/env/app.env),)
  DEPLOY_ENVF   := infra/env/app.env
  COMPOSE_STACK := $(COMPOSE_APP)
else
  DEPLOY_ENVF   := infra/env/all.env
  COMPOSE_STACK := $(COMPOSE_ALL)
endif

.PHONY: deploy-db
deploy-db: ENVF := infra/env/db.env
deploy-db: check-env ## [DB VPS] Start Postgres (reads infra/env/db.env)
	$(COMPOSE_DB) up -d --wait postgres

.PHONY: deploy-app
deploy-app: ENVF := infra/env/app.env
deploy-app: check-env ## [App VPS] Build + start web/api/jobs/nginx (reads infra/env/app.env)
	$(RELEASE) $(COMPOSE_APP) up -d --build
	@scripts/release-images.sh promote $(GIT_SHA)

.PHONY: deploy-all
deploy-all: ENVF := infra/env/all.env
deploy-all: check-env ## [1 VPS] Build, back up, then start EVERYTHING incl. Postgres (SKIP_BACKUP=1 to skip)
# Build first so the backup → migrate window is seconds, not a whole build.
# Images are tagged with the commit SHA so `deploy-rollback` can go back.
	$(RELEASE) $(COMPOSE_ALL) build
	@scripts/predeploy-backup.sh
	$(RELEASE) $(COMPOSE_ALL) up -d
# nginx resolves `web`/`api` once at startup and isn't recreated here; the new
# containers may get different IPs, so reload it or it proxies to a stale one (502).
	$(COMPOSE_ALL) exec nginx nginx -s reload
	@scripts/release-images.sh promote $(GIT_SHA)

.PHONY: deploy-rollback
deploy-rollback: ## [VPS] Re-run api/web/jobs on an earlier release's images, no rebuild (SHA=…)
	@test -n "$(SHA)" || { echo "❌ SHA= is required — see: make deploy-releases"; exit 1; }
	@scripts/release-images.sh check $(SHA)
	@echo "⚠️  Code rolls back; the database does NOT. If the newer release migrated the"
	@echo "   schema, restore its capbase-predeploy-* backup too (infra/README.md → Rollback)."
	IMAGE_TAG=$(SHA) GIT_SHA=$(SHA) $(COMPOSE_STACK) up -d --no-build api web jobs
	$(COMPOSE_STACK) exec nginx nginx -s reload
	@scripts/release-images.sh promote $(SHA)

.PHONY: deploy-releases
deploy-releases: ## [VPS] List the app releases still on disk (rollback targets)
	@scripts/release-images.sh list

.PHONY: deploy-tls
deploy-tls: ## [App/1 VPS] One-time Let's Encrypt cert bootstrap (needs DNS + ports 80/443)
	sh infra/certbot/init-letsencrypt.sh

.PHONY: nginx-cloudflare-ips
nginx-cloudflare-ips: ## [laptop] Regenerate nginx's Cloudflare real-IP ranges (commit the result)
	@scripts/cloudflare-ips.sh

# IndexNow (Bing, Yandex, Seznam, Naver; not Google). SINCE=N sends only URLs whose
# sitemap lastmod is in the last N days; DRY=1 counts without sending.
.PHONY: indexnow
indexnow: ## [laptop] Submit the live sitemap to IndexNow (SINCE=7 for recent changes, DRY=1 to preview)
	@node scripts/indexnow.mjs $(if $(SINCE),--since $(SINCE)) $(if $(DRY),--dry-run)

.PHONY: deploy-secrets
deploy-secrets: ## [VPS] Generate strong POSTGRES_PASSWORD / JWT_SECRET / ADMIN_PASSWORD into infra/env/all.env
	@scripts/gen-secrets.sh

.PHONY: rotate-admin-password
rotate-admin-password: ## Rotate the /admin password (ADMIN_EMAIL=… [VPS=user@host])
	@scripts/rotate-admin-password.sh \
		$(COMPOSE_STACK) --profile admin run --rm rotate-admin

.PHONY: deploy-seed
deploy-seed: check-admin-password ## [VPS] Seed the admin user (Flow B only — a restored dump already has it)
	$(COMPOSE_STACK) --profile seed run --rm seed

# Refuse to seed with the known-weak default. 001-admin-user.ts falls back to
# `admin12345` when ADMIN_PASSWORD is unset — fine locally, fatal in production.
.PHONY: check-admin-password
check-admin-password:
	@pw="$$(sed -n 's/^ADMIN_PASSWORD=//p' $(DEPLOY_ENVF) | tail -1)"; \
	if [ -z "$$pw" ] || [ "$$pw" = "admin12345" ] || [ $${#pw} -lt 16 ]; then \
		echo "❌ ADMIN_PASSWORD in $(DEPLOY_ENVF) is unset, the default, or under 16 chars."; \
		echo "   Run: make deploy-secrets   (or set it by hand)"; \
		exit 1; \
	fi

.PHONY: deploy-logs
deploy-logs: ## [VPS] Tail logs from the whole stack (incl. Postgres on a single VPS)
	$(COMPOSE_STACK) logs -f

.PHONY: deploy-ps
deploy-ps: ## [VPS] Show status of the deployed stack
	$(COMPOSE_STACK) ps

.PHONY: deploy-down
deploy-down: ## [VPS] Stop the stack (keeps the database volume — never uses -v)
	$(COMPOSE_STACK) down

.PHONY: deploy-doctor
deploy-doctor: ## [VPS] Report disk, volume size, log sizes, container health, backup age
	@scripts/deploy-doctor.sh

# ---------------------------------------------------------------------------
# Error tracking: self-hosted GlitchTip at errors.capbase.fyi (single VPS).
# An overlay on the same compose project, so `deploy-all` leaves it running.
# ---------------------------------------------------------------------------

COMPOSE_GLITCHTIP := $(COMPOSE_ALL) -f infra/docker-compose.glitchtip.yml

.PHONY: deploy-glitchtip-init
deploy-glitchtip-init: ## [1 VPS] One-time GlitchTip setup: secrets, database, first boot, admin account
	@ENVF=infra/env/all.env scripts/glitchtip-init.sh

.PHONY: deploy-glitchtip
deploy-glitchtip: ## [1 VPS] (Re)start GlitchTip after a pull or version bump
	$(COMPOSE_GLITCHTIP) up -d glitchtip glitchtip-valkey

.PHONY: deploy-glitchtip-logs
deploy-glitchtip-logs: ## [1 VPS] Tail GlitchTip logs
	$(COMPOSE_GLITCHTIP) logs -f glitchtip

# ---------------------------------------------------------------------------
# Backups (age public-key encryption; the identity never touches the VPS)
# ---------------------------------------------------------------------------

BACKUP_HOUR ?= 3

.PHONY: backup-keygen
backup-keygen: ## [laptop] Generate the age keypair for backup encryption (run this FIRST, once)
	@scripts/backup-keygen.sh

.PHONY: deploy-backup
deploy-backup: ## [VPS] Run one encrypted, verified backup now
	@scripts/db-backup.sh

.PHONY: deploy-backup-verify
deploy-backup-verify: ## Full round-trip check (FILE=….dump.age IDENTITY=~/.capbase/backup-identity.key)
	@scripts/db-backup-verify.sh

.PHONY: deploy-backup-cron
deploy-backup-cron: ## [VPS] Install the nightly backup cron (needs sudo; BACKUP_HOUR=3)
	@test -f infra/backup/recipients.txt || { \
		echo "❌ infra/backup/recipients.txt missing — run 'make backup-keygen' on your laptop first"; exit 1; }
	@printf '# Capbase nightly DB backup — installed by `make deploy-backup-cron`\nSHELL=/bin/bash\nPATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\n0 %s * * * root cd %s && ./scripts/db-backup.sh >> /var/log/capbase-backup.log 2>&1\n' \
		"$(BACKUP_HOUR)" "$(CURDIR)" | sudo tee /etc/cron.d/capbase-backup >/dev/null
	@sudo chmod 0644 /etc/cron.d/capbase-backup
	@echo "==> Installed /etc/cron.d/capbase-backup (daily 0$(BACKUP_HOUR):00 → /var/log/capbase-backup.log)"

# Guard: env file must exist and have no CHANGE_ME placeholders left.
.PHONY: check-env
check-env:
	@test -f "$(ENVF)" || { echo "❌ $(ENVF) missing — copy $(ENVF).example and fill it in"; exit 1; }
	@if grep -qE 'CHANGE_ME' "$(ENVF)"; then \
		echo "❌ $(ENVF) still has CHANGE_ME placeholders."; \
		echo "   Did you set DATABASE_URL after deploying the DB? See infra/README.md."; \
		exit 1; \
	fi

# ---------------------------------------------------------------------------
# Help
# ---------------------------------------------------------------------------

.PHONY: help
help: ## List available commands
	@grep -hE '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| sort \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-22s\033[0m %s\n", $$1, $$2}'


# Explicit, bounded pilot cohort comes from the jobs environment, never all companies.
.PHONY: enrich-technologies enrich-technologies-prod
enrich-technologies: ## Scan website technologies (LIMIT=5 DRY_RUN=1 SLUG=...)
	yarn workspace jobs build
	cd apps/jobs && node dist/backfill-technologies.js --limit $(or $(LIMIT),5) $(if $(filter 1,$(DRY_RUN)),--dry-run) $(if $(SLUG),--slug $(SLUG))

enrich-technologies-prod: ## [VPS] Bounded website scan inside deployed jobs stack
	$(COMPOSE_STACK) run --rm jobs node apps/jobs/dist/backfill-technologies.js --limit $(or $(LIMIT),5) $(if $(filter 1,$(DRY_RUN)),--dry-run) $(if $(SLUG),--slug $(SLUG))

.PHONY: test-monitoring-integration
test-monitoring-integration: ## Saved searches, monitoring and digest in a throwaway PostgreSQL database
	@scripts/test-monitoring-integration.sh
