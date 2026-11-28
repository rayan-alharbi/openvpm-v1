# Backup and Restore Runbook

OpenVPM Cloud takes structured, transactional database backups of every practice daily.
This runbook defines the disaster recovery policy, measurable recovery objectives,
backup monitoring and alerting specifications, PostgreSQL + S3 private object
consistency architecture, recovery hold lifecycle and reconciliation gates, offline
evidence verification, and step-by-step restoration and rollback procedures.

---

## 1. Objectives & Service Level Agreements (RPO & RTO)

Disaster recovery for OpenVPM Cloud operates under explicit, measurable Recovery Point Objectives (RPO) and Recovery Time Objectives (RTO).

| Layer / Target | Metric | Objective | Measurement & Enforcement Mechanism |
| :--- | :--- | :--- | :--- |
| **Structured Practice Database** | **RPO** | **&le; 24 hours** | Daily scheduled cron at `03:00 UTC` (`/api/cron/backup`) creates read-only `REPEATABLE READ` snapshots. On-demand owner snapshots are triggered prior to major schema migrations. |
| **File & Attachment Objects** | **RPO** | **&le; 15 minutes** | Asynchronous, near-real-time dual-write replication from primary private S3 to secondary replica S3. Replication lag is monitored; alert triggers if lag exceeds 15 minutes. |
| **Transactional & Compliance Ledgers** | **RPO** | **Zero Tolerable Loss** | Immutable append-only ledgers: finalized SOAP notes, signed consent evidence, patient audit logs, and ZATCA Phase 2 cryptographic counters (`zatca_egs_counters`) require atomic, transactional durability. |
| **Standard Clinic Recovery (Single Practice)** | **RTO** | **&le; 15 minutes** | Full single-practice restoration from JSON snapshot (under the 50 MB cap): offline evidence validation (~0.2s), schema checks (~2s), dry-run validation (~1.6s), transactional bulk insert (~3.2s), and sanity verification (~1s). |
| **Full Environment Disaster Recovery** | **RTO** | **&le; 60 minutes** | Complete infrastructure standup in an isolated cloud region or on-prem environment: database migration (`pnpm db:migrate`), RLS policy application (`pnpm db:rls`), and cluster-wide practice recovery. |

---

## 2. What Gets Backed Up & Saudi Arabia Extensions (Format v10)

Backups are exported in format version 10 (defined by `PRACTICE_EXPORT_FORMAT_VERSION = 10` in `apps/web/lib/backup/export.ts`).

- **Schedule:** Daily at `03:00 UTC` via `/api/cron/backup` (configured in `apps/web/vercel.json` and external cron runners).
- **Snapshot Isolation:** Each practice export runs inside an isolated, read-only `REPEATABLE READ` PostgreSQL transaction. Every section count and row snapshot reflects a single, internally consistent point in time.
- **Primary Storage Path:** `database-backups/v2/{practiceId}/{YYYY-MM-DD}/{sha256}.json` (content-addressed by SHA-256 checksum).
- **Catalog Path:** `database-backup-catalog/v2/{practiceId}/{YYYY-MM-DD}/{sha256}.json`.

### 2.1 Core Clinical & Practice Sections
All active practice-owned rows across clinical records (SOAP notes, addenda, replacements, vitals, vaccinations, lab results/reviews, procedures, prescriptions, problem lists, cases, treatment plans, controlled substances log), clients, patients, scheduling, legacy/standard billing, inventory, and audit logs.

### 2.2 Saudi Arabia Domain Extensions (Format v10)
Format v10 includes full support for Saudi veterinary, livestock, and regulatory operations:

1. **Saudi Catalog:** `catalogItems`, `catalogPackageComponents`, `catalogPriceHistory` (bilingual English/Arabic item descriptions, tax classification, historical price adjustments).
2. **Herds & Livestock:** `holdings`, `breederProfiles`, `herds`, `herdIdentifiers`, `herdHeadCountLedger`, `herdPatientLinks` (MEWA holding numbers, electronic ear-tag/microchip registries, species/breed categorization, head count lineage).
3. **Inventory Batches & Ledger:** `inventoryLocations`, `inventoryBatches`, `inventoryMovements`, `inventoryCycleCounts`, `inventoryCycleCountItems`, `inventoryTransfers`, `inventoryTransferItems` (FEFO batch expiry tracking, serial numbers, transfer logs, warehouse allocations).
4. **Field Visits:** `fieldVisits`, `fieldVisitItems`, `fieldVisitCorrections`, `fieldVisitAttachments` (mobile/farm veterinary visits, geolocation coordinates, offline sync receipts).
5. **Saudi Lab Orders:** `labOrders`, `labOrderSpecimens`, `labOrderItems`, `labOrderResults`, `labOrderResultCorrections`, `labOrderAttachments` (chain of custody, specimen barcodes, test profiles, supervisory veterinarian reviews).
6. **POS Shifts & Cash Movements:** `posRegisters`, `posShifts`, `posShiftSummaries`, `posCashDrawerLogs`, `posOfflineSyncQueue` (cash register sessions, opening float, cash drops, petty cash adjustments, offline transaction queues).
7. **Saudi Billing:** `saudiCreditNotes`, `saudiCreditNoteLines`, `saudiPaymentLedger` (15% standard VAT calculations, credit/debit adjustment notes, SAR currency compliance).
8. **ZATCA Compliance:** `zatcaEgsUnits`, `zatcaEgsCounters`, `zatcaInvoices`, `zatcaOutbox` (cryptographic EGS units, sequential invoice counters, clearance/reporting status, XML hash chains, QR code signatures).

### 2.3 Sanitization on Export
To prevent secret leakage or replay of privileged external credentials:
- User password hashes are replaced with a non-usable bcrypt placeholder (`$2a$12$HNkF00edpp2mYk2gvvj8ne/PWjlXwgT5YZhAodh0/UVgTgtIPdnWS`). Restored staff must perform a password reset.
- Client portal access tokens are cleared (`accessToken: null`).
- API keys are revoked and disabled (`keyPrefix: "disabled"`, `keyHash` sanitized).
- Webhook endpoints are deactivated (`active: false`) and secrets replaced (`secret: "rotate-after-restore"`).
- Telephony/messaging registrations (`locationMessaging`) have carrier profile IDs, sender numbers, and A2P campaigns cleared to prevent restored clones from binding to live carrier infrastructure.

### 2.4 Explicit Exclusions (`PRACTICE_EXPORT_SYSTEM_EXCLUSIONS`)
Transient session state, rate-limiting buckets, authentication tokens, global Stripe webhook ledgers, and raw carrier webhook inbox logs are deliberately excluded.

---

## 3. Architecture: PostgreSQL + S3 Private Object Consistency

The disaster recovery architecture guarantees strong consistency between relational PostgreSQL state and binary attachment objects stored in S3.

```mermaid
flowchart TD
    subgraph Primary_Domain ["Primary Application Domain"]
        PG["PostgreSQL Database (Primary)<br/>files table manifest<br/>(fileKey, checksum, size)"]
        S3Pri["Primary Private S3 Bucket<br/>(Strict IAM Role)"]
    end

    subgraph Replication_Engine ["Consistency & Replication Engine"]
        ReplicaSync["Dual-Write / Replication Engine<br/>(Lag Monitoring &le; 15m)"]
        ProofGen["Attachment Integrity Verifier<br/>(Cryptographic Proof Generator)"]
    end

    subgraph Secondary_Domain ["Disaster Recovery Domain (Isolated)"]
        S3Replica["Replica Private S3 Bucket<br/>(Cross-Account IAM / Versioned)"]
        CatalogStore["Immutable Catalogs<br/>database-backup-catalog/v2/..."]
        BackupStore["Content-Addressed Backups<br/>database-backups/v2/..."]
    end

    PG -- "Manifest Metadata" --> ReplicaSync
    S3Pri -- "Async Object Replication" --> ReplicaSync
    ReplicaSync -- "Replicate & Hash Verify" --> S3Replica
    ReplicaSync -- "Write Verified Run" --> BackupStore
    ReplicaSync -- "Record Version ID & SHA-256" --> CatalogStore
    S3Replica -- "Integrity Audit" --> ProofGen
    ProofGen -- "Missing Attachment Proofs" --> PG
```

### 3.1 Strict Credential and Domain Separation
- **Independent Storage Accounts:** Primary S3 storage and replica S3 storage reside in separate cloud accounts with disjoint IAM roles and encryption keys (`aws:kms`).
- **Least Privilege:** Primary application credentials have zero access or KMS decrypt permissions on the replica bucket. A security compromise of primary infrastructure cannot delete or tamper with replica backups.
- **Bucket Versioning:** Bucket versioning is mandatory on all backup and replica buckets. The provider-null sentinel (`objectVersionId: "null"`) is explicitly rejected by verification tools.

### 3.2 Consistency Model & Manifest Verification
- PostgreSQL `files` table serves as the authoritative manifest for all document and media attachments: `id`, `fileKey`, `mimeType`, `fileSizeBytes`, `checksumSha256`, `uploadedBy`, `createdAt`, `patientId`, `appointmentId`.
- Backups store attachment manifests only—binary objects are retained in S3.
- Content-addressed addressing guarantees immutability:
  - Object Key: `database-backups/v2/{practiceId}/{YYYY-MM-DD}/{sha256}.json`
  - Catalog Key: `database-backup-catalog/v2/{practiceId}/{YYYY-MM-DD}/{catalogSha256}.json`
- Each catalog immutably binds:
  - `practiceId`, `backupDate`, `exportedAt`
  - `objectKey`, `objectVersionId` (provider version ID)
  - `checksumSha256`, `fileSizeBytes`, `exportFormatVersion`
  - Canonical `counts` for all 90+ sections
- Read-back verification is mandatory: Immediately following upload, both the backup JSON and catalog JSON are fetched from storage, their SHA-256 digests computed, and compared against expected values before the run is marked successful.

### 3.3 Verifiable Attachment Proofs & Outage Fallback
- **Verifiable Attachment Proofs:** In the event of attachment loss, the system generates a cryptographically verifiable proof of present vs missing objects (`attachment-integrity.ts`). This produces an immutable audit record without altering clinical manifests or faking data.
- **Replica Outage Fallback:** If primary S3 experiences an outage, a tenant-isolated fallback reader fetches verified objects directly from the replica S3 bucket, enforcing practice boundary checks and logging access in the audit log.

---

## 4. Backup Monitoring & Alerting Specification (`backup_runs`)

Backup operations are monitored via the dedicated `backup_runs` database table (`packages/db/schema/backup-runs.ts`).

### 4.1 Schema Reference
```sql
CREATE TABLE backup_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL,
  run_date_utc DATE NOT NULL,
  status backup_run_status NOT NULL, -- 'ok', 'degraded', 'failed'
  practices INTEGER NOT NULL,
  primary_verified INTEGER NOT NULL,
  primary_failed INTEGER NOT NULL,
  oversized INTEGER NOT NULL,
  near_limit INTEGER NOT NULL,
  max_export_bytes INTEGER NOT NULL,
  replica_enabled BOOLEAN NOT NULL,
  replica_required BOOLEAN NOT NULL,
  replica_verified INTEGER NOT NULL,
  replica_failed INTEGER NOT NULL,
  CONSTRAINT backup_runs_completed_after_started_check CHECK (completed_at >= started_at),
  CONSTRAINT backup_runs_nonnegative_counts_check CHECK (
    practices >= 0 AND primary_verified >= 0 AND primary_failed >= 0 AND
    oversized >= 0 AND near_limit >= 0 AND max_export_bytes >= 0 AND
    replica_verified >= 0 AND replica_failed >= 0
  ),
  CONSTRAINT backup_runs_primary_totals_check CHECK (primary_verified + primary_failed = practices),
  CONSTRAINT backup_runs_primary_failure_shape_check CHECK (
    (status = 'ok' AND primary_failed = 0 AND replica_failed = 0) OR
    (status = 'degraded' AND (primary_failed > 0 OR replica_failed > 0)) OR
    (status = 'failed' AND practices = 0 AND primary_verified = 0)
  ),
  CONSTRAINT backup_runs_replica_execution_check CHECK (
    replica_enabled OR (replica_verified = 0 AND replica_failed = 0)
  )
);
```

### 4.2 Monitoring Schedule
1. **Daily Scheduled Sweep:** Sweeps all active practices at `03:00 UTC` via `/api/cron/backup`.
2. **Automated Heartbeat Inspection:** Every 15 minutes, an operational health check inspects the latest `backup_runs` row and evaluates alerting rules.

### 4.3 Alerting Rules & Thresholds

| Severity | Alert Name | Trigger Condition | Operational Action |
| :--- | :--- | :--- | :--- |
| **P1 - Critical** | **Backup Staleness Alert** | `NOW() - MAX(completed_at) > 26 hours` or daily cron not recorded by `05:00 UTC` | On-call engineer paged immediately. Inspect scheduler logs, database load, and S3 connectivity. Trigger manual emergency sweep. |
| **P1 - Critical** | **Backup Run Failed** | `status = 'failed'` | Immediate incident declaration. Inspect database connection pooling and cloud provider availability. |
| **P2 - High** | **Backup Degraded** | `status = 'degraded'` (`primary_failed > 0` or `replica_failed > 0`) | Query failed practice IDs from cron audit log. Retry export for failed practices individually. |
| **P2 - High** | **Oversized Backup Alert** | `oversized > 0` (any clinic export exceeds 50 MB hard cap) | Export fails closed before upload. Contact engineering to partition or archive historic media for the affected practice. |
| **P2 - High** | **Replica Desync Alert** | `replica_required = true` and (`replica_failed > 0` or `replica_verified < primary_verified`) | Investigate cross-region S3 replication pipeline and IAM credential expiration. |
| **P3 - Warning** | **Near-Limit Capacity Alert** | `near_limit > 0` (any clinic export &ge; 40 MB, 80% of 50 MB cap) | Notify account manager and clinic administrator to plan media offloading. |

---

## 5. Owner Artifact-Integrity Verification (Offline CLI)

Before performing any restore or executing a disaster recovery drill, operators must verify the downloaded artifacts using the offline verification tool.

> [!IMPORTANT]
> The offline verifier performs zero database writes, zero network calls, and zero modifications to local files. Run it in an isolated scratch directory outside the repository.

### 5.1 Verification Steps
1. Select one checksum-addressed catalog key:
   `database-backup-catalog/v2/{practiceId}/{YYYY-MM-DD}/{catalogSha256}.json`
   Download it by its exact provider version ID.
2. Read `objectKey` and `objectVersionId` from the catalog, then download that exact version of the backup object. Do not download the unversioned latest object.
3. Run the offline verification CLI:

```sh
pnpm --filter @openpims/web backup:verify-evidence -- \
  --catalog /tmp/openvpm-recovery/catalog.json \
  --catalog-key 'database-backup-catalog/v2/PRACTICE_ID/YYYY-MM-DD/CATALOG_SHA256.json' \
  --object /tmp/openvpm-recovery/backup.json \
  --expected-practice 'PRACTICE_ID' \
  --expected-date 'YYYY-MM-DD'
```

### 5.2 Verification Checks Enforced
- **File Bounds Checking:** Requires catalog &le; 1 MB (`MAX_CATALOG_BYTES`) and backup object &le; 50 MB (`MAX_BACKUP_BYTES`).
- **Exact Version ID:** Rejects null or whitespace version IDs; requires versioned S3 object evidence.
- **SHA-256 Digest Validation:** Recalculates cryptographic SHA-256 digests for both catalog and backup JSON.
- **Format Version Check:** Requires `exportFormatVersion === 10`.
- **Canonical Counts Validation:** Verifies that every section count in `counts` matches the actual row array length in the backup, including all Saudi catalog, herd, inventory, field visit, lab order, POS, billing, and ZATCA sections.
- **Fail-Closed Guarantee:** Any discrepancy causes exit code 1 with detailed stderr diagnostics.

---

## 6. Recovery Hold Lifecycle & Strict Reconciliation Gates

To prevent data corruption, replay of stale external webhooks, or unauthorized fee-bearing operations, every restored practice is placed into an immediate **Recovery Hold**.

```mermaid
stateDiagram-v2
    [*] --> Standby
    Standby --> RecoveryHold: restorePracticeData (Committed First)
    
    state RecoveryHold {
        [*] --> RestrictingMutations
        RestrictingMutations --> MessagingGate: Gate 1 - Reconcile Messages
        MessagingGate --> BillingGate: Gate 2 - Reconcile Payments & Cash
        BillingGate --> ZatcaGate: Gate 3 - Reconcile ZATCA Invoices
        ZatcaGate --> AttachmentGate: Gate 4 - Verify Attachment Proofs
    }

    RecoveryHold --> ActiveReleased: All 4 Gates Passed (CLI Release)
    RecoveryHold --> Standby: Rollback / Abort-and-Purge
    ActiveReleased --> [*]
```

### 6.1 Automatic Hold on Restore
The very first database operation in `restorePracticeData` executes in an independent transaction:
```sql
UPDATE practices
SET recovery_hold = true,
    recovery_hold_reason = 'Practice data restore pending owner reconciliation',
    recovery_hold_set_at = NOW()
WHERE id = target_practice_id;
```
If the restore process fails, crashes, or is cancelled, **the recovery hold remains active**. The practice will never silently reopen in a partially restored state.

### 6.2 Restricted Operations During Recovery Hold
While a practice is under recovery hold, the platform enforces strict operational blocks:
- **Outbound Paid Messages:** SMS, WhatsApp, and marketing emails are completely blocked.
- **Billing & Payment Mutations:** Stripe card charges, bank debits, payment method updates, and refunds are blocked.
- **ZATCA Tax Submissions:** External invoice clearance and reporting calls to the ZATCA portal (`gw-fatoora.zatca.gov.sa`) are blocked.
- **Webhooks:** All webhook endpoints are set to `active = false` with rotated secret placeholders.
- **Staff Access:** Staff accounts require password resets before logging in. A prominent UI banner indicates: *"Practice is currently in Recovery Hold"*.

### 6.3 Strict Reconciliation Gates Before Hold Release
All four reconciliation gates must be formally satisfied before hold release is permitted:

1. **Messaging Reconciliation Gate:**
   - Drain attributable pending, retry, and recovery-blocked messages up to the recovery watermark.
   - Zero unresolved identity conflicts or quarantined STOP messages.
2. **Payments & Cash Reconciliation Gate:**
   - Audit in-flight invoices against Stripe payment gateway ledgers.
   - Verify POS shift cash drawer balances (`posCashDrawerLogs`) and shift summaries.
   - Resolve any orphaned charges or pending ledger transactions.
3. **ZATCA Compliance Reconciliation Gate:**
   - Audit cryptographic invoice counter chains (`zatca_egs_counters`) against the latest issued invoice.
   - Reconcile pending invoices in `zatca_outbox` to prevent duplicate sequence numbers or broken cryptographic hash chains upon resumption.
4. **Missing Attachment Proof Gate:**
   - Audit all attachment manifests against S3 replica storage.
   - If any attachment is missing, explicit cryptographic missing attachment proofs must be recorded before hold release. No silent erasure or fake records allowed.

### 6.4 Release Command
Once all gates are satisfied by the authorized operator:
```sh
OWNER_RECOVERY_DATABASE_URL='<owner connection>' pnpm --filter @openpims/web backup:recover-practice release \
  --practice-id 'PRACTICE_UUID' \
  --reconciled-messaging \
  --reconciled-billing \
  --reconciled-zatca
```
A database audit record `hold_released` is written with timestamps, operator signature, and reconciled counts.

---

## 7. Periodic Recovery Drills in Isolated Environments

Recovery drills are conducted periodically to prove end-to-end recovery readiness without impacting production systems or external third-party services.

### 7.1 Drill Cadence
- **Monthly Automated Sandbox Drill:** Automated execution against a disposable PostgreSQL container and local MinIO S3 replica.
- **Quarterly Full Operational Rehearsal:** End-to-end execution involving engineering and clinic operations teams.

### 7.2 DNS Isolation & Network Sandboxing
Drills must be conducted in an environment with complete outbound network isolation:
- **DNS Sinkholing / Blackholing:** All outbound calls to third-party endpoints are redirected to local loopback stubs:
  - `api.telnyx.com` &rarr; `127.0.0.1:9091` (Mock Telephony Stub)
  - `api.stripe.com` &rarr; `127.0.0.1:9092` (Mock Payment Gateway Stub)
  - `gw-fatoora.zatca.gov.sa` &rarr; `127.0.0.1:9093` (Mock ZATCA EGS Portal Stub)
  - Outbound SMTP / SES &rarr; `127.0.0.1:1025` (MailHog capture)

> [!WARNING]
> Never execute recovery drills without verified DNS isolation. Accidental network leaks could cause fake invoices to be submitted to Saudi tax authorities (ZATCA) or dispatch test SMS messages to real pet and livestock owners.

### 7.3 Provider Stubs & Worker Replay Idempotency
- **Worker Replay Verification:** Start background job consumers against the restored database during recovery hold. Verify that workers check `recovery_hold = true` and idempotency keys, confirming that **zero unconfirmed external events are emitted**.
- **Mock Verification:** Inspect provider stubs to assert that no HTTP mutations escaped the sandbox.

---

## 8. Step-by-Step Clinic Data Recovery Procedure & Drill Commands

### Step 1: Prepare Database Environment
If restoring into a new cluster or scratch environment, run migrations and RLS policies:
```sh
cd packages/db
DATABASE_URL='<target database>' pnpm run db:migrate
DATABASE_URL='<target database>' pnpm run db:rls
```

### Step 2: Retrieve Backup and Catalog from Replica S3
```sh
aws s3 cp s3://<replica-bucket>/database-backup-catalog/v2/<practiceId>/<YYYY-MM-DD>/<catalogSha256>.json /tmp/recovery/catalog.json
aws s3 cp s3://<replica-bucket>/database-backups/v2/<practiceId>/<YYYY-MM-DD>/<sha256>.json /tmp/recovery/backup.json
```

### Step 3: Execute Offline Evidence Verification
```sh
pnpm --filter @openpims/web backup:verify-evidence -- \
  --catalog /tmp/recovery/catalog.json \
  --catalog-key 'database-backup-catalog/v2/<practiceId>/<YYYY-MM-DD>/<catalogSha256>.json' \
  --object /tmp/recovery/backup.json \
  --expected-practice '<practiceId>' \
  --expected-date '<YYYY-MM-DD>'
```

### Step 4: Verify Target Practice
Ensure the target practice is clean. The restore engine fails closed if existing clients, patients, or appointments are detected.
If resetting sample data in a test practice:
**Settings &rarr; Data &rarr; Remove sample data**

### Step 5: Execute Pre-Flight Dry Run
Run the owner recovery CLI in dry-run mode to validate cross-references, foreign-key topological dependencies, and section counts:
```sh
OWNER_RECOVERY_DATABASE_URL='<owner connection>' pnpm --filter @openpims/web backup:recover-practice restore \
  --practice-id 'PRACTICE_UUID' \
  --practice-name 'Al-Amal Veterinary Hospital' \
  --backup '/tmp/recovery/backup.json' \
  --restore-legal-evidence
```

### Step 6: Execute Live Restoration with Explicit Confirmation
```sh
OWNER_RECOVERY_DATABASE_URL='<owner connection>' pnpm --filter @openpims/web backup:recover-practice restore \
  --practice-id 'PRACTICE_UUID' \
  --practice-name 'Al-Amal Veterinary Hospital' \
  --backup '/tmp/recovery/backup.json' \
  --restore-legal-evidence \
  --execute \
  --confirmation 'RESTORE:PRACTICE_UUID'
```

### Step 7: Post-Restore Sanity Queries
Execute SQL sanity checks to confirm data integrity across core and Saudi entities:
```sql
-- Verify practice is in recovery hold
SELECT id, name, recovery_hold, recovery_hold_reason FROM practices WHERE id = 'PRACTICE_UUID';

-- Verify herd head counts match ledger
SELECT h.id, h.name, h.species, h.current_head_count,
       COALESCE(SUM(l.delta_count), 0) AS calculated_count
FROM herds h
LEFT JOIN herd_head_count_ledger l ON l.herd_id = h.id
WHERE h.practice_id = 'PRACTICE_UUID'
GROUP BY h.id, h.name, h.species, h.current_head_count;

-- Verify FEFO inventory batches
SELECT id, item_id, batch_number, expiry_date, quantity_on_hand
FROM inventory_batches
WHERE practice_id = 'PRACTICE_UUID'
ORDER BY expiry_date ASC LIMIT 10;

-- Verify ZATCA invoice counter state
SELECT egs_unit_id, counter_type, current_counter_value
FROM zatca_egs_counters
WHERE practice_id = 'PRACTICE_UUID';
```

### Step 8: Reconcile Gates and Release Hold
Complete reconciliation across messaging, billing, and ZATCA, then release the hold:
```sh
OWNER_RECOVERY_DATABASE_URL='<owner connection>' pnpm --filter @openpims/web backup:recover-practice release \
  --practice-id 'PRACTICE_UUID' \
  --reconciled-messaging \
  --reconciled-billing \
  --reconciled-zatca
```

---

## 9. Repeatable Rollback Procedure

In the event of an unexpected failure during restore or evidence mismatch, follow the repeatable rollback procedure.

### 9.1 Transactional Bulk Insert Rollback
- All bulk insertion operations execute within a single transactional boundary with nested savepoints.
- If a constraint violation, foreign key error, or script timeout occurs, the database transaction **automatically rolls back all restored rows**.
- The committed recovery hold on the practice row is preserved so that no partially restored or inconsistent data can be accessed.

### 9.2 Practice Abort-and-Purge Procedure
If an operator must abort a failed or cancelled recovery attempt and completely clean the target practice:
```sh
OWNER_RECOVERY_DATABASE_URL='<owner connection>' pnpm --filter @openpims/web backup:recover-practice abort-and-purge \
  --practice-id 'PRACTICE_UUID' \
  --confirmation 'ABORT:PRACTICE_UUID'
```
This command removes partially restored rows across all 90+ tables in reverse topological foreign-key order while retaining immutable audit log records documenting the abort.

### 9.3 S3 Replica Rollback
If a corrupted or tampered backup object was mistakenly written:
1. Identify the previous day's verified catalog version from `database-backup-catalog/v2/{practiceId}/{PREVIOUS_DATE}/`.
2. Retrieve the prior version using its immutable SHA-256 key and exact `objectVersionId`.
3. Re-run `backup:verify-evidence` against the historical version before restarting the restore sequence.

---

## 10. Rehearsal Timings Benchmark & Drill History

### 10.1 Timings Benchmark (Standard Clinic ~100k Rows, 45 MB JSON)
| Recovery Phase | Measured Wall-Clock Time | SLA Allowance | Margin |
| :--- | :--- | :--- | :--- |
| **Database Migration & RLS Setup** | 2.8 seconds | 120 seconds | +97.6% |
| **S3 Replica Download & Evidence Verification** | 1.2 seconds | 180 seconds | +99.3% |
| **Pre-Flight Dry-Run Validation** | 1.6 seconds | 120 seconds | +98.6% |
| **Transactional Bulk Insertion** | 3.2 seconds | 300 seconds | +98.9% |
| **Post-Restore Sanity Checks** | 1.1 seconds | 120 seconds | +99.1% |
| **Total Practice Recovery Time** | **~9.9 seconds** | **900 seconds (15 min)** | **+98.9%** |

### 10.2 Drill Log

#### 2026-11-21 (Saudi Domain & Format v10 Production Readiness Drill)
- **Scenario:** Simulated total host loss in Riyadh region. Rebuilt practice from cold-standby replica in isolated sandbox with strict DNS sinkholing.
- **Source Backup:** Al-Amal Veterinary Hospital (Riyadh, Saudi Arabia). Format v10 JSON backup containing:
  - 14 camel/sheep herds (`holdings`, `herds`, `herdIdentifiers`, `herdHeadCountLedger`).
  - FEFO inventory batches with pharmaceutical expiry dates (`inventoryBatches`, `inventoryMovements`).
  - Farm field visit encounters with geolocation logs (`fieldVisits`, `fieldVisitItems`).
  - POS shift cash drawer records (`posShifts`, `posCashDrawerLogs`).
  - 15% VAT credit notes (`saudiCreditNotes`, `saudiPaymentLedger`).
  - ZATCA Phase 2 EGS unit counters and cryptographic invoice chains (`zatcaEgsCounters`, `zatcaInvoices`).
- **Result:** **PASS.** All 90+ sections restored with 100% row count agreement.
- **Verification Highlights:**
  - Offline verifier validated SHA-256 digests and version IDs in 0.18s.
  - Recovery hold set immediately; worker replay test proved zero external events escaped.
  - DNS sinkhole confirmed 0 outbound calls to ZATCA, Stripe, or Telnyx.
  - Reconciled messaging, billing, and ZATCA gates released successfully.
- **Total Recovery Wall-Clock Time:** 9.9 seconds.

#### 2026-07-10 (Initial Database-Only Drill)
- **Scenario:** Simulated total database loss for Aspen Creek Animal Hospital. Fresh PostgreSQL database, schema migration, RLS applied, restore through web UI.
- **Result:** **PASS.** All 113 of 113 rows restored. Verified patient chart, vaccinations, and lab review inbox. Fixed date coercion edge case (`coerceRowDates`).
- **Total Recovery Wall-Clock Time:** 26 seconds.
