# Rebuilding the dataset from scratch

Every row Capbase publishes is derived from a free, public, redistributable
source. Nothing is hand-curated, so the whole database can be rebuilt from an
empty Postgres with the commands below — locally or on production.

## What comes from where

| Source | Produces | Cadence | Volume (Aug 2026) |
|---|---|---|---|
| `SEC_EDGAR` | Companies + funding rounds + people, from Form D filings | Daily index; walk N days | 4.8k companies, 5.3k rounds |
| `WIKIDATA` | Company metadata, investors, founders/CEOs, acquisitions, exits, **and** ~640 investor firms enumerated by `P31` class | Snapshot; changes slowly | 6.3k companies, ~1.5k investor edges |
| `SEC_ADV` | **Investor firms only** (VC/PE), from the monthly Investment Adviser bulk files | Monthly full snapshot | ~7.0k firms |
| `SEC_ADV_FUNDS` | **Private funds only** — one row per fund a firm reports on Form ADV Schedule D 7.B.(1), with its type and gross assets | Frozen archive cut; re-cut occasionally | ~95k funds across ~5.5k managers |
| `SEC_FORM_C` | Regulation Crowdfunding issuers + their raises + signing officers, from the quarterly Form C data sets | 41 quarterly snapshots (2016Q2→) | 9.0k issuers, 4.3k rounds, 19.6k people |
| `SBIR` | Deep-tech companies + their federal research awards (`kind: 'Grant'`), from the monthly SBIR.gov bulk file | Monthly full snapshot | 15.3k companies, 124k grant rounds ($56bn) |
| `SEC_S1` | **Investor→company edges only**, from S-1 principal-stockholder tables | Document walk from `S1_START_DATE` | ~1,000 filings/year |
| `INNOVATE_UK` | UK businesses + their Innovate UK awards (`kind: 'Grant'` in GBP, Innovation Loans as `Debt`), from UKRI's two funded-projects workbooks | Full snapshot, refreshed in place | 20.9k companies, 44.4k awards (£10.2bn) |
| `COMPANIES_HOUSE` | UK companies: the register's large-company slice (FULL/GROUP/MEDIUM accounts) **plus every company number already held** | Monthly full snapshot | ~107k kept of 5.7M rows |
| `CORDIS` | EU-funded private companies (any country) + their FP7 / H2020 / Horizon Europe grants (`kind: 'Grant'` in EUR), keyed on the PIC; SIREN / org number read from FR / NO VAT numbers | Monthly full snapshot | 47.6k firms, 127k grants (Dec 2026) |
| `GLEIF` | **Identifiers only** (match-only): LEIs and register numbers attached to companies already held | Golden copy, three times a day | 3.5M LEIs scanned |
| `BRREG` | Norwegian companies: AS/ASA with ≥ 20 employees **plus every organisation number held** | Nightly full file | ≈17.4k slice |
| `SIRENE` | French companies: active sociétés commerciales with 50+ staff **plus every SIREN held**, head-office town from the establishments file | Monthly stock | ≈28M + ≈40M rows scanned |

Two properties make this reproducible:

- **Every ingested row carries provenance** — `externalSource` + `externalId`, with
  a `@@unique` on the pair. Re-running a source updates rows in place instead of
  duplicating them, so all the commands below are safe to repeat.
- **Ingested rows are auto-`APPROVED`**; only human contributions enter the
  moderation queue. A rebuild therefore produces a fully public dataset with no
  manual step.

**Where investor→portfolio-company edges come from.** Form D discloses the issuer
and its officers, never who bought; Form ADV discloses a firm's funds and service
providers, never its portfolio. Two sources do disclose edges: Wikidata's ~1,500
`P1951` statements, and **S-1 principal-stockholder tables**, which name the firms
that own a company about to register securities. `SEC_S1` publishes an edge only
when the holder resolves to a firm already in the investor universe — an ownership
table gives no type signal at all (a row can be a VC fund, a corporate parent, a
family trust or a founder), and `InvestorType` must come from source structure,
never from a name. Everything beyond those two is crowdsourced, which is why an
investor profile with an empty portfolio renders a "contribute" empty state rather
than being hidden.

**Form C proceeds are text-extracted, and an offering without one gets no round.**
The crowdfunding data sets publish the *target* and *maximum* offering amounts as
columns and never the proceeds; the money that actually arrived appears as prose on
a `C-U` progress update ("has raised a total of $119,700."). About 88% of C-U
filings yield an amount; the rest are honest misses — "Offering closed
unsuccessfully", "End of offering" — and those offerings contribute the issuer's
metadata and officers but **no funding round**. Printing a target as though it were
proceeds would make ~6,000 offerings look funded that never closed.

**SBIR awards are grants, and grants are not raises.** Every SBIR/STTR round lands
with `kind: 'Grant'` and the firm's `totalRaisedUsd` set to `0`. Grants are real
capital events and render on the company's funding ladder with a `Grant` tag, but
`MarketService` excludes them from the market tape's deal count, and the tape's
raised total sums `Company.totalRaisedUsd`, which SBIR never writes. Without that,
adding SBIR would have moved the deal count from 9,880 to 134,359 and silently
absorbed $56bn of federal money into "capital raised".

**SBIR people are principal investigators, not the award's contact.** The bulk
file's `Contact Name`/`Contact Title` pair was read here until 2026-09-06 and was
wrong: it is populated almost only for DoD and NASA awards and names the federal
desk that processed the grant. It put 10,963 rows in the corpus led by NSF program
directors appearing at 299, 249 and 222 distinct companies each. `PI Name` is on
every award and is firm-specific (of 3,392 distinct PIs, 3,373 appear at exactly
one firm and none at three), so that is the column the parser reads, with the role
as the constant `Principal investigator` — `PI Title` is present on only 70 of
3,940 rows, so requiring it would drop 98% of them.

A **from-scratch rebuild needs nothing extra**: the fixed parser never writes the
agency rows. A database that predates the fix is corrected once with
`make purge-sbir-people` (`-prod` on the VPS), which deletes those rows and their
citations and is idempotent. It is deliberately **not** a step of `ingest-all`.

**Funds come from two SEC sources and neither is sufficient alone.** Form ADV
Schedule D 7.B.(1) names each private fund a filer reports and gives its type and
gross asset value — but Form ADV never asks when a fund was raised or how much it
targeted, so it supplies **no vintage and no fund size**. Pooled-fund Form D
filings supply exactly those (`yearOfInc`, `totalOfferingAmount`,
`totalAmountSold`) but **never name the manager** — a fund's Form D lists the GP's
individuals, not the firm. The two are joined on the fund's own name, which works
for about 35% of pooled filings in the years the ADV archive covers.

Four consequences worth knowing before reading the numbers:

- **The ADV archive is frozen at 2011-11-05 → 2024-12-31** and is re-cut only
  occasionally. A fund that closed in 2025 or 2026 has a Form D but no ADV row, so
  it is skipped until the SEC publishes the next cut. `ADV_ARCHIVE=` pins a cut for
  a reproducible run; every run logs the label and both URLs it resolved.
- **A pooled Form D with no matching ADV fund is dropped, not attached to a guessed
  manager.** Prefix-matching the fund's name against the investor index was measured
  at +0.8% coverage and its very first hit was a false positive (`Venture Capital
  Portfolio TE 2023 LP` → an `Investor` row literally named "venture capital").
  Every `Fund.managerId` is structural or the row does not exist.
- **A fund name claimed by two different managers matches neither.** 191 of 94,399
  normalized ADV fund names collide, and they are degenerate (`fund 5`, `fund b`,
  `94`); since a Form D filing carries no manager to disambiguate with, an ambiguous
  name must resolve to nothing.
- **AngelList-style SPV platforms are tens of thousands of the rows.** "Platform
  Advisor, LLC" (CRD 167700) alone reports 22,277 funds named `AL-<COMPANY>-FUND,
  LLC`, some with gross assets of $101; Gaingels, Alumni Ventures, EquityBee and
  Microangel are the same shape. They are genuinely reported private funds and a
  size floor would discard real small funds too, so they are all ingested and
  handled in presentation — fund lists sort by gross assets and paginate.

Also note that `Gross Asset Value` is **NAV as of the filing, not capital raised**.
It sits in its own column (`grossAssetsUsd`) precisely so it is never read as a
fund size.

**The UK sources key on the Companies House number, and their order matters.**
Innovate UK publishes each participant's `CRN`, which is the only identity it uses
(no name fallback); Companies House is the register itself. `COMPANIES_HOUSE` keeps
every number we already hold whatever the company's size, so it must run **after**
`INNOVATE_UK` and `WIKIDATA` (whose P2622 is the same number) — in one run that is
`IngestModule` registration order, in `ingest-all` it is the line order. Run it first
and it simply enriches fewer rows; nothing breaks. About 4k grantee numbers are
dissolved companies the live register no longer lists, so they keep only what
Innovate UK said about them.

**A name never combines two companies.** Ingest associates a record with an
existing company only through structure (`apps/jobs/src/ingest/company-matcher.ts`):
its own provenance key, a recorded binding, legal identifiers that all name one
row, or a domain exactly one row holds. Two rows that share only a name stay two
rows, and the rare same-name, compatible-country pair (at most three holders) is
proposed to `/admin/merges` instead. A legal identifier on a row holding a
*different* Companies House number is a conflict, not a match — Costain Limited
00610201 and 01393773 stay apart. Expect more separate profiles than the old
name-matching rebuild produced; that is the price of never folding a namesake in.

**Grants in pounds, compared in dollars.** An Innovate UK award keeps its published
amount in `FundingRound.amountLocal` with `currency: 'GBP'`; `amountUsd` is that
amount at the ECB reference rate on the project's start date (`util/fx.ts`, the full
rate history downloaded once per run). Grants stay out of the market tape exactly
like SBIR's; the 345 Innovation Loans are `Debt`, so they count as raised capital.

**The EU sources join on register numbers, and their order matters too.** CORDIS
keys a grantee on its PIC and, when its French or Norwegian VAT number checks, records
the SIREN / organisation number the VAT embeds (never the VAT itself: VAT groups share
one). GLEIF never creates a company: it attaches an LEI and the register number its
Registration Authority states to a row we already hold. The registers then keep every
number held. Hence `CORDIS → GLEIF → COMPANIES_HOUSE → BRREG → SIRENE`, and GLEIF a
second time at the end of a first load so it reaches the registers' own new rows
(`make ingest-eu`). Two different numbers in one register scheme are two companies,
whatever their names (`REGISTER_SCHEMES`). Register-only rows are `noindex` and out of
the sitemap (`Company.registryOnly`, refreshed at the end of every run and by
`make backfill-registry-only`).

**Wikidata projects are not companies.** The EIB lists itself as investor (P1951)
on ~5.6k *project* items, which the old seed ingested; the seed now excludes
`P31 = Q170584`, and `make purge-wikidata-projects` (dry run; `CONFIRM=yes`
deletes; skips any row a human or another source touched) removes the old ones.
It is a one-shot correction, not part of `ingest-all`.

**Country is derived, never guessed.** `countryCode` is written by each source from a
structured field and backfilled for older rows by `make backfill-geography` (no
network, only `countryCode IS NULL` rows). Wikidata rows whose item has no P17 stay
null — most are EIB-financed *projects*, not companies.

## Memory: the 1 GB jobs container

`JOBS_MEM_LIMIT=1g` gives Node a V8 heap ceiling of ~549 MB (measured with
`docker run --memory=1g`). The two UK snapshot runs are the largest in the
pipeline; rehearse them locally under the same ceiling:

```bash
cd apps/jobs && node --max-old-space-size=540 dist/backfill.js 1 1000000 INNOVATE_UK
cd apps/jobs && node --max-old-space-size=540 dist/backfill.js 1 1000000 COMPANIES_HOUSE
```

The EU sources, measured on the full local dataset (Dec 2026) under
`--max-old-space-size=540`:

| Source | Scanned | Kept | Duration | Peak RSS |
|---|---|---|---|---|
| CORDIS | 470k participations, 85.6k projects | 47.6k firms, 127k grants | 16m37s | 752 MB |
| GLEIF | 3.51M LEIs | 24.8k (first pass), 36.4k (second) | 4m47s | 756–774 MB (one re-run 1.55 GB, not reproduced) |
| BRREG | 1.18M units | 17.8k | 9m56s | 766 MB |
| SIRENE | 30.4M units + 44.7M establishments | 41.4k (39.3k slice, 2.1k held) | 17m12s | 873 MB |

A non-streaming source that needs no crosswalk (SBIR) fetches *before* the match
indexes load, so its parse never shares the heap with them, but then loads all four
indexes. The registers and CORDIS stream 500 records at a time against the company
and investor indexes only. CORDIS aggregates all three programmes first: the numbers
above are from before it streamed, and on prod (Dec 2026, ~390k companies) that
materialising run ran out of heap once the indexes loaded.

## Full rebuild, local

```bash
make db-up            # start Postgres and apply all migrations
make db-seed          # admin user (+ demo data when SEED_DEMO=true)
make ingest-all       # every source, then backfill sectors
```

`make ingest-all` accepts `DAYS=` to size the SEC Form D window (default 3650,
i.e. ten years). A ten-year Form D walk takes hours because of the 10 req/s SEC
rate limit; use `DAYS=90` for a quick, representative dataset.

**The order inside `ingest-all` is forced, not stylistic.** `SEC_ADV` runs first
because a fund with no manager in the `Investor` table is dropped; `SEC_ADV_FUNDS`
runs next because the Form D walk can only date and size a fund that has already
been named. Running the Form D walk first still produces every company and round —
it just contributes no vintages.

**Turn revision recording off for a full rebuild.** Ingest normally writes a
public `Revision` whenever it changes an already-published company field, so the
profile timeline attributes the change to its source. A rebuild creates the
entire corpus at once, and a "history" of that creation is noise, not signal —
and it is the slowest possible time to be writing it. Prefix the rebuild with
`INGEST_RECORD_REVISIONS=false`:

```bash
INGEST_RECORD_REVISIONS=false make ingest-all
```

Leave it at its default (`true`) for the daily cron and for incremental
backfills against a live dataset, where the changes are real edits to published
figures.

## Identifiers

`make backfill-identifiers` (a step of `make ingest-all`, just before citations)
populates the `EntityIdentifier` crosswalk — the table that lets a Capbase row be
joined to anything else, and that gives ingest a match key stronger than a
normalized name. Like the citation backfill it touches **no network**: every
value is derived from a column already on the row (the `externalId` that *is* a
CIK for the SEC sources and a QID for Wikidata, the `uei:`/`duns:` prefix SBIR
keys firms on, `crdNumber`/`cikNumber` on investors, and `domain` on both).

Two rules make it safe to re-run and safe to trust:

- A value that fails validation is **counted and skipped, never stored**. A
  malformed identifier in the crosswalk would join two unrelated entities, which
  is worse than having no identifier. An SBIR firm keyed on a normalized name
  (`name:…`) therefore contributes nothing, which is correct — a name is not an
  identifier.
- A value already held by a **different row of the same type** is not overwritten.
  That collision is exactly the duplicate the merge queue exists for, so it
  records a `MergeCandidate` with `signal='identifier'` and moves on. Because
  the table is unique per `(scheme, value, entityType)`, a collision can never
  land in it — the failed write is the only moment it is visible, which is why
  detection happens here rather than in a later scan.

Uniqueness is **per entity type, not global**. Four domains, two CIKs and one QID
are held by a company row and an investor row at the same time (Wefunder,
Republic, Shadow, Red Cell) — one organisation that both raises and invests, not
a duplicate. A global unique would reject that legitimate data on the first run.

Run it before `backfill-citations`, before `make backfill-people` (whose QID
pass writes through the same crosswalk), and before `make merge-candidates`,
which reads what it wrote.

## People

`make backfill-people` collapses the `PersonRole` rows — one row per role a
source published — into one `Person` per human. Like the two backfills above it
touches **no network**: the only identifier any source publishes for a human is
the Wikidata QID, and that is already embedded in the row's `externalId`
(`${companyQid}:person:${personQid}:${role}`).

Dedup is **identifier, then exact normalized full name**, in that order. A QID is
the publisher's statement about *which* human this is, so it must claim the
identity first — otherwise a name-keyed person is created and the QID lands on a
second row for the same person. An exactly-equal normalized name then collapses
the rest, which is what turns 75 Gaingels SPV filings signed by one person into
one profile.

Nothing looser runs automatically. A middle initial or a different spelling
(`Adam Larson` vs `Adam J. Larson`) stays two people and becomes a
`MergeCandidate` for a human, scoped to *one organisation* — the same first and
last name at two different companies is a common name, not a duplicate. Groups
over 8 people share a generic name and are skipped and logged rather than queued.

This is what made the name rule defensible in the first place: with the SBIR
agency contacts still in the corpus, 6,530 rows shared a name across nine or more
companies. Without them the 9+ bucket is 23 name keys and every one is a real
single human. **Run the purge first.**

Idempotent: a role that already carries a `personId` is skipped, so a second run
creates nothing.

## Merge candidates

`make merge-candidates` proposes duplicate pairs into the `/admin/merges` queue.
It covers only the two **weak** signals, a shared domain and a shared normalized
name. The identifier signal is deliberately absent: `EntityIdentifier` is unique
per `(scheme, value, entityType)`, so a duplicate identifier can never land in
the table and there is nothing for a scan to find — `writeIdentifier` records
those candidates at the instant the write fails, which is the only moment they
are visible.

Ingest no longer combines companies on a name at all, so equal names now
legitimately survive ingestion and this sweep is where they surface. Its key is
deliberately **loose**: punctuation becomes a space (`HeavyTech,Inc.` meets
`HeavyTech, Inc.`) and every legal suffix — `ag` and `sa` included — is
stripped, so it proposes, for a human, pairs ingest's conservative
`companyIdentityKey` keeps apart ("Indigo Ag Inc." / "Indigo").

Groups larger than 8 rows are skipped and logged rather than queued — a name
shared by nine rows is a generic string, and one such group would put 36 pairs
in front of a moderator. Re-runnable: `recordCandidate` orders each pair
canonically, upgrades a weak signal to a stronger one but never the reverse, and
leaves a pair an admin already decided alone, so a rejection is never
re-proposed.

## Citations

`make backfill-citations` (the last step of `make ingest-all`) mints the
`Source` and `Citation` rows that put a source link next to every ingested fact.
It touches no network: every URL is *constructed* from identifiers the rows
already carry — CIK + accession for a Form D filing, the QID for Wikidata, the
CRD for Form ADV, the EDGAR file number for a Reg CF offering, the filer's CIK for
a Form C or S-1 company. It is idempotent, so re-run it after any incremental
ingest to cite the newly created rows.

SBIR rows are the one case with no per-row public page: the bulk award file has no
per-award URL that can be derived from what it publishes. Those rows cite **the
dataset itself**, with the award's contract number as the citation's reference.
That is honest — the file *is* the document the fact came from — and it is the
same rule as everywhere else: a guessed award URL would be worse than none.

A row is skipped (and counted in the run's log) when no URL can be derived — most
often a SEC round whose company was created by a different source, so there is no
CIK to build the archive path from. A wrong link is worse than no link on a
feature whose whole purpose is traceability.

## Full rebuild, production

```bash
make deploy-all                # whole stack incl. Postgres (migrations run on api boot)
make deploy-seed               # admin user
make ingest-prod DAYS=1 LIMIT=1000000 SOURCE=SEC_ADV        # managers first…
make ingest-funds-prod                                     # …then their funds…
make ingest-prod DAYS=3650 LIMIT=1000000 SOURCE=SEC_EDGAR  # …then vintages/sizes
make ingest-prod DAYS=1 LIMIT=1000000 SOURCE=WIKIDATA
make ingest-prod DAYS=1 LIMIT=1000000 SOURCE=SEC_FORM_C
make ingest-prod DAYS=1 LIMIT=1000000 SOURCE=SBIR
make ingest-uk-prod             # Innovate UK → Companies House (after WIKIDATA)
make ingest-eu-prod             # CORDIS → GLEIF → BRREG → SIRENE → GLEIF
make ingest-prod DAYS=1 LIMIT=1000000 SOURCE=SEC_S1
make backfill-sectors-prod
make backfill-geography-prod    # countryCode for rows a source didn't stamp
make backfill-identifiers-prod  # the CIK/QID/CRD/UEI crosswalk
make backfill-people-prod       # one Person per human, from the role rows
make merge-candidates-prod      # propose duplicate pairs for the admin queue
make backfill-registry-only-prod  # register-only rows out of the sitemap
make backfill-citations-prod    # source links for every ingested row
```

This is "Flow B" in [`infra/README.md`](../infra/README.md); `make deploy-all` is
the single-VPS command (`make deploy-db` is the split-topology equivalent).
`deploy-seed` refuses to run with a weak `ADMIN_PASSWORD`.

Migrations are applied automatically by the api container (`prisma migrate
deploy`), including the `add_investor_entity` data steps — the EIB purge and the
investor backfill run exactly once, wherever they are applied.

## Just the investors

```bash
make ingest-investors          # local
make ingest-investors-prod     # in the jobs container
```

Takes roughly a minute: two ZIP downloads plus one SPARQL sweep.

## Reproducing a specific snapshot

SEC Form ADV is republished monthly and the SEC keeps prior months online, so a
run can be pinned to an exact snapshot:

```bash
ADV_SNAPSHOT=ia07012026 make ingest SOURCE=SEC_ADV LIMIT=1000000 DAYS=1
```

The per-fund Schedule D detail is a different, larger publication — the Form ADV
Part 1 data archives on the SEC's FOIA page — re-cut occasionally rather than
monthly, with the range it covers in the filename. Pin one the same way:

```bash
ADV_ARCHIVE=20111105-20241231 make ingest SOURCE=SEC_ADV_FUNDS LIMIT=1000000 DAYS=1
```

Those archives are 700 MB and 429 MB; the source reads the four members it needs
(~180 MB compressed) by HTTP range request, never downloading either archive.

Every run logs the snapshot it resolved and the two URLs it fetched, so any
past run can be reproduced from its logs:

```
[AdvClient] ADV snapshot ia07012026 (latest): https://…/ia07012026.zip + https://…/ia07012026-exempt.zip
```

Leave `ADV_SNAPSHOT` unset to always track the newest month. Note the published
filenames are **not** pattern-stable (`ia07012026.zip`, `ia060126_0.zip`,
`ia020226-exemptzip.zip` all appear on one page), so the client scrapes the index
page for links rather than constructing a URL from a date.

`SEC_EDGAR` is pinned by its `DAYS` window; `WIKIDATA` is live and cannot be
pinned — it reflects Wikidata at the moment of the run.

## Repairing wrongly combined companies

Until the identity policy above, a name match could fold one company into
another, and the partner's company ids and domains were then recorded on the
wrong row, which made every later run trust the mistake. Indigo Ag Inc.
(`155553`) absorbed two unrelated "Indigo" companies (`723159`, `787691`) this
way: their rounds, holdings and USD 58M of raised total sat on its profile. The
`company-match-repair` CLI separates such companies from the partner's original
identities **in place**: rows move, nothing is deleted, and every group is
journaled and reversible. **Never restore a dump to undo or redo a repair**
(`deploy-restore` replaces every live user and contribution); use the rollback
below.

**Modes** (`node apps/jobs/dist/company-match-repair.js <mode>`, wrapped by make):

| Mode | Writes? | What it does |
|---|---|---|
| `audit` (`make fix`, `make fix-prod`) | never | Groups every partner company association (provenance key, PARTNER identifier, the source's own rounds and holdings, bindings) into connected components and classifies them: `consistent`, `repairable`, `review_required`, `source_missing`. |
| `plan` | never | The audit plus an immutable `plan.json` of typed operations, bound to this database's fingerprint and the bundle hash. `SLUG=` plans one group; `LIMIT_GROUPS=` the first N; `BINDINGS=certify\|hold\|all` adds binding batches. |
| `apply` | yes | One SERIALIZABLE transaction per group, journaled in `CompanyRepairGroup`. Needs `PLAN=`, `EXPECT_DB=` (the fingerprint) and `CONFIRM=yes`. Re-running it resumes; an applied group is skipped. |
| `verify` | never | Re-checks every applied group from the journal (owners, slugs, identifiers, citations, bindings; with `PLAN=`, conservation and totals). Nonzero exit on an integrity failure. |
| `rollback` | yes | Exact inverse operations, newest group first, refusing any group edited since. History is kept; a "reversed" entry is appended. |
| `fingerprint` | never | Prints the target fingerprint for `EXPECT_DB`. |

Exit codes: `0` ok, `1` error or integrity failure, `2` usage, `3` conflicts or
refusals (the rest committed), `75` the ingest lock is busy (nothing done).

Read sessions are read-only at the server (`default_transaction_read_only`),
and the CLI boots no Nest context: no scheduler, no provider client, no error
reporter. Writes hold the ingest advisory lock (the cron skips while they run),
lock the group's company rows and children `FOR UPDATE` (so an API approval or a
child insert waits), re-read the group and refuse it if anything changed since
the plan, then compare-and-set every row.

**What a repair does to a repairable group.** The incumbent keeps its id, slug,
prose and its anchor identity's rounds. Each other source identity gets a new
partner-only company (`<name>-<source id>`, its own sanitized prose and facts)
and its rounds, holdings, PARTNER/DOMAIN identifiers and child revisions move to
it by id — round investors and citations follow the unchanged round ids. The
incumbent's total drops by exactly the moved raises (never below what remains
itemised) when the partner provably wrote it; history gets `REPAIR` entries
(names, slugs and counts only). Same-domain aliases, aliases without a website,
human edits or children, other sources' children, reviewed merges, totals another
writer touched, deals that were folded into a public round (never reconstructed
from date/amount proximity), and identities absent from the bundle all stay
`review_required` or `source_missing`, and their aliases get a private hold so
the next partner run cannot write through them. Ingest also refuses, rather
than moves, a round or holding whose key already sits on another company.

**The source bundle.** The repair reads the partner's original identities from
a private, hashed bundle built offline from the stage file — never by loading the
stage into production:

```bash
make prepare-company-repair-snapshot \
  FILE=$HOME/capbase-partner-data/partner-stage-20261014.sql.gz \
  EXPECT_SHA256=e9d52121804c42f5372ed33055273adf847070539139528e0303df9ddb4e14bc \
  OUT=backups/company-repair/source-20261014
```

It keeps companies, deals, deal investors and firm identities only (people,
contacts, funds and firm prose are skipped in the stream), takes ~40 s and
~400 MB on disk, and is byte-identical on every run. The raw-dump fallback
(`--raw-tar … --builder …`) runs the original builder in a throwaway PostgreSQL
17 container; `--compare` against the stage-built bundle must report identical
tables.

**Rehearsal (local, on a clone — never the dev database).**

```bash
docker exec capbase-postgres psql -U capbase -d postgres -c \
  'CREATE DATABASE capbase_repair_rehearsal TEMPLATE capbase'   # needs no open connections
export DATABASE_URL=postgresql://capbase:capbase@localhost:5433/capbase_repair_rehearsal
export REPAIR_TARGET_ID=rehearsal-<uuid>                         # a new one for every clone
S=backups/company-repair/source-20261014 R=backups/company-repair/rehearsal
make fix SNAPSHOT=$S OUT=$R/audit
make repair-company-matches MODE=plan SNAPSHOT=$S OUT=$R/plan-indigo SLUG=indigo-ag-inc
FP=$(make -s repair-company-matches MODE=fingerprint | tail -1)
make repair-company-matches MODE=apply PLAN=$R/plan-indigo/plan.json EXPECT_DB=$FP CONFIRM=yes OUT=$R/apply
make repair-company-matches MODE=verify RUN=<run id from apply> PLAN=$R/plan-indigo/plan.json OUT=$R/verify
```

Measured on the full local dataset (2026-11-02): 198,463 groups, 190,144 clean
partner anchors after the repair, 613 repairable groups (1,236 rounds and 2,514
holdings moved to 665 new companies), 7,377 certified single associations, 1,582
left for review. The plan peaks at ~400 MB RSS under `--max-old-space-size=540`
and takes ~85 s; applying everything took ~65 s, ~350 MB of WAL and ~14 MB of
database growth; rolling it all back took ~45 s. Round, holding, round-investor,
citation and identifier counts and the total of every round amount were
unchanged, a second audit found 0 repairable groups, and a 10,000-company partner
re-ingest afterwards changed no repaired owner, total or identifier (it held the
37 records under review).

**Production.** The repair is owner-gated: deploy, back up, audit, then canary,
then batches — the order and the stage-file steps are in the private operations
note. On the VPS the targets run the CLI in the deployed jobs image with the
bundle and plan mounted read-only (`scripts/company-repair-prod.sh`):

```bash
export REPAIR_TARGET_ID=<the production target id, kept outside the database>
make fix-prod SNAPSHOT=~/repair/source-20261014 OUT=~/repair/audit
make repair-company-matches-prod MODE=plan SNAPSHOT=… OUT=~/repair/canary SLUG=indigo-ag-inc
make repair-company-matches-prod MODE=fingerprint
make repair-company-matches-prod MODE=apply PLAN=~/repair/canary/plan.json EXPECT_DB=<fp> CONFIRM=yes OUT=~/repair/apply
make repair-company-matches-prod MODE=verify RUN=<id> PLAN=~/repair/canary/plan.json OUT=~/repair/verify
# then: MODE=plan LIMIT_GROUPS=25 → apply → verify, repeated from the new state;
# finally MODE=plan BINDINGS=all → apply → verify for the certifications and holds.
make repair-company-matches-prod MODE=rollback RUN=<id> EXPECT_DB=<fp> CONFIRM=yes   # only if needed
```

A plan made on a clone never applies to production: its fingerprint differs.
Plan from production's own state. Keep partner re-imports off until the bindings
batch has run, and never apply two overlapping plans at once.

## Partner investor focus (stage v2)

The firms' reported investment focus (stages, strategies, industries, verticals,
geography, initial-equity / typical-commitment ranges) needs a **v2** partner
stage — one with `partner_stage.meta` (version 2) and `partner_stage.firm_focus`.
`make partner-stage-status` prints the version and the focus rows per role. A v1
stage still runs every other partner stage and backfill (v2 is a superset).

Run it after the firms stage and before `partner-stage-drop`. It does not re-run
the firms stage, so people and private contacts are never touched:

```bash
make partner-stage-load FILE=…/partner-stage-<date>-v2.sql.zst
make backfill-partner-investor-focus        # -prod on the VPS
make backfill-partner-investor-focus        # again: expect "written 0"
```

The summary counts `written / unchanged / stale / weak / unresolved` roles and
firms, plus the parser's issues (`amount-invalid`, `range-implausible`,
`range-inverted`, `labels-dropped`). `weak` is a firm the partner reached only by
name — deliberately left without focus. To undo it:
`DELETE FROM "InvestorFocus" WHERE "externalSource" = 'PARTNER'` (no other writer).

## Partner fund mandate (stage v3)

A fund's reported mandate and structure (detailed strategy, industries,
verticals, geographic focus and exposure, domicile, structure, legal structure)
needs a **v3** partner stage — `partner_stage.meta` version 3 plus
`partner_stage.fund_mandate`. v3 is a superset of v2, so it also serves the
investor-focus backfill. On a v1/v2 stage the funds stage runs as before and logs
"fund mandate not staged".

There is no separate backfill: the **funds stage** carries the mandate. It writes
only `Fund` rows (no people, contacts, commitments or metrics), so re-running it
alone is the targeted path:

```bash
make partner-stage-load FILE=…/partner-stage-<date>-v3.sql.zst
make partner-stage-status                   # stage_version 3, fund_mandate_rows
make ingest-partner STAGE=funds             # -prod on the VPS
make ingest-partner STAGE=funds             # again: every value unchanged
```

The stage's last line reports `N with a mandate (issues: labels-dropped …,
legal-misfiled …)`; a run against an older snapshot logs "Fund mandate: N stale"
and leaves the newer mandate alone. To undo it, reset the nine columns where
`"mandateReportedOn" IS NOT NULL` and drop those names from `partnerFields`
(the partner is their only writer).

## Shipping the local dataset to production

Re-ingesting on prod (above) is the canonical path — every row is reproducible, and
it costs nothing but time. Copying the local database is the *fast* path: it takes
about a minute instead of hours of throttled SEC requests, and it guarantees prod
matches exactly what you have been looking at locally.

```bash
make db-dump-prod                               # demo + e2e data stripped, local DB untouched
make deploy-restore \
  FILE=backups/capbase-prod-20261003-032450.dump \
  VPS=user@host \
  CONFIRM=yes
make rotate-admin-password VPS=user@host   # ← NOT optional
```

`deploy-restore` streams the dump over SSH into the VPS's **own** Postgres
container. Production Postgres is bound to `127.0.0.1`, so nothing dials it from
outside — which is also why `make db-restore-remote` (it connects to a
`URL=` from the *local* container) no longer reaches a hardened production box.
`db-restore-remote` stays for tunnelled or split-topology targets.

- The dump is `-Fc` (custom format, compressed) and includes `_prisma_migrations`,
  so after a restore the api container's `prisma migrate deploy` on boot is a
  no-op — migration history arrives intact.
- The restore uses `--clean --if-exists`, so it works whether the target is empty
  or already migrated/populated.
- **It is destructive**: every row in the target is replaced, including `User`
  accounts. It refuses to run without `CONFIRM=yes`.
- **Rotating the admin password afterwards is mandatory.** The dump carries your
  local `User` rows, so production's admin login becomes whatever your dev box
  used. It rotates `ADMIN_EMAIL` (default `admin@capbase.fyi`), which is the
  local admin's email too — pass `ADMIN_EMAIL=` only if yours differs.
  `deploy-restore` prints the user table it just installed to make this
  impossible to miss.
- **No seeding is needed.** `SeedHistory` came across in the dump, so
  `make deploy-seed` would skip every phase anyway.
- `DATA_ONLY=1 make db-dump` produces a rows-only dump (no schema, no migration
  history) for loading into a database whose schema is already migrated.

Restoring into the local database instead — handy for rolling back an experiment:

```bash
make db-restore FILE=backups/capbase-20260802-225820.dump
```

`backups/` is gitignored; move dumps over `scp` rather than committing them.

## Verifying a rebuild

```sql
-- Investor universe, by type.
SELECT type, count(*) FROM "Investor" GROUP BY type ORDER BY 2 DESC;

-- Must be zero: the EIB is a development lender, not an equity investor.
SELECT count(*) FROM "InvestorHolding" WHERE name = 'European Investment Bank';

-- Must be zero: every holding resolves to a first-class Investor.
SELECT count(*) FROM "InvestorHolding" WHERE "investorId" IS NULL;

-- Must be zero: a shared domain would merge unrelated firms (see util/domain.ts).
SELECT domain, count(*) FROM "Investor"
WHERE domain IS NOT NULL GROUP BY domain HAVING count(*) > 1
ORDER BY 2 DESC LIMIT 10;
```

Expected shape after a full rebuild (August 2026 sources):

| Table | Rows |
|---|---|
| `Company` | ~35,000 |
| `FundingRound` | ~134,000 (of which ~124,000 are `kind: 'Grant'`) |
| `Investor` | ~7,400 |
| `InvestorHolding` | ~1,150 plus whatever `SEC_S1` resolved |
| `Fund` | ~95,000 across ~5,500 managers |

```sql
-- Must be zero: SBIR contributes grants, never raised capital.
SELECT count(*) FROM "FundingRound" WHERE "externalSource" = 'SBIR' AND kind <> 'Grant';
SELECT coalesce(sum("totalRaisedUsd"), 0) FROM "Company" WHERE "externalSource" = 'SBIR';

-- Must be zero: a Reg CF raise cannot exceed the statutory ceiling.
SELECT count(*) FROM "FundingRound"
WHERE "externalSource" = 'SEC_FORM_C' AND "amountUsd" > 5250000;

-- Must be zero: an S-1 edge only ever attaches to a firm we already knew.
SELECT count(*) FROM "InvestorHolding"
WHERE "externalSource" = 'SEC_S1' AND "investorId" IS NULL;

-- Must be zero: "Indefinite" offerings record no target, never a $0 one.
SELECT count(*) FROM "Fund" WHERE "targetUsd" = 0;

-- How many funds carry a vintage — i.e. how many matched a pooled Form D.
SELECT count(*) FILTER (WHERE "vintageYear" IS NOT NULL), count(*) FROM "Fund";
```

## Gotchas

- **SEC rate limit** — 10 req/s per IP across every `sec.gov` host, and a
  descriptive `SEC_USER_AGENT` with a contact email is mandatory. Both clients
  throttle to ~6 req/s; do not run two backfills against SEC at once.
- **The ADV files are latin-1**, not UTF-8. Decoding them as UTF-8 mangles firm
  names.
- **`make db-reset` is destructive** and re-runs every seed phase. It does not
  re-ingest — follow it with `make ingest-all`.
- **A Form D ten-year walk is long.** So is a 2015-onward S-1 walk (~11,000
  documents at ~800 KB each, six a second). The bulk-file sources are fast: Form C
  is 41 requests totalling 13 MB, and SBIR is one 91 MB stream. For SBIR the long
  pole is the 124,000 round upserts, not the download.
- **The SBIR file is never buffered.** It is ~91 MB, 55 of its records span more
  than one physical line (so a line split is wrong), and `JOBS_MEM_LIMIT` defaults
  to `1g`. `util/csv.ts`'s `createCsvParser` streams it and the source
  aggregates per firm as rows arrive; a full run completes under
  `--max-old-space-size=512`.

## Adding a source to an existing dataset

> **Production is live: prefer the in-place route.** Since the UK sources shipped,
> new sources reach production as an additive migration (applied by `deploy-all`)
> plus re-runnable `*-prod` make targets run in the deployed jobs container — no
> dump, no restore, nothing on prod overwritten. The worked example is
> [`infra/README.md` → Adding a data source to a live production](../infra/README.md#adding-a-data-source-to-a-live-production).
> The dump-and-restore route below predates that and wipes every prod-side change.

The rebuild commands above create a corpus from nothing. Adding one new source to
a corpus you already have is a different job, and `make ingest-all` is the wrong
tool for it — it would re-walk ten years of Form D daily indexes for hours to
arrive back where it started. Run just the new source, locally, then ship the
result:

```bash
INGEST_RECORD_REVISIONS=false make ingest SOURCE=SEC_FORM_C DAYS=1 LIMIT=1000000
make backfill-sectors
make backfill-identifiers
make backfill-people
make merge-candidates
make backfill-citations
make db-dump
make deploy-restore FILE=backups/capbase-<stamp>.dump VPS=user@host CONFIRM=yes
```

This is the right call for the bulk sources in particular: SBIR alone is a 91 MB
download and 124,000 upserts, and paying for it twice buys nothing. The dump
carries `_prisma_migrations`, so any migration the new source needed arrives with
the data and the api container's `prisma migrate deploy` is a no-op on next boot.

**Two caveats before running it.** `deploy-restore` replaces *every* row in
production, including the `User` table and any contribution or moderation made on
prod since the last dump — so either accept that, or take a production backup first
(`make deploy-backup`) and reconcile. And the local database must be on the same
migration as the deployed code, which it will be if the migration was applied
locally before the ingest ran.
