# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary users:** Veterinary clinicians, practice managers, front-desk / pharmacy cashiers, lab technicians, and field-visit veterinarians operating small-animal clinics, livestock/herd practices, and mixed veterinary facilities in Saudi Arabia and the GCC.
- **Secondary users:** Pet owners and livestock breeders interacting with client-facing public booking, document signing, treatment-plan approval, and client portal flows.

## Product Purpose

OpenVPM (`apps/web`) provides a unified, self-hostable veterinary practice information management system (PIMS) that keeps clinical care, livestock/herd field medicine, pharmacy/POS checkout, laboratory diagnostics, inventory/controlled-substance custody, and compliant billing connected in one bilingual workspace. Success means staff across front desk, clinic rooms, pharmacy, lab, and farm visits can run daily operations reliably in Arabic or English without fragmented spreadsheets or vendor lock-in.

## Positioning

An open-source (AGPLv3), self-hostable veterinary PIMS built for Saudi and GCC clinical and agricultural practice workflows—combining small-animal clinic operations with MEWA herd/farm tracking, offline-capable field visits, bilingual Arabic/English parity, and ZATCA Phase 2 / POS compliance in one codebase.

## Operating Context

- **In-clinic operations:** High-frequency desk and tablet workflows including appointment scheduling, practice whiteboard, patient intake, SOAP encounters, lab orders/results, pharmacy POS checkout with shift management, and inventory transfers/cycle counts.
- **Field & farm operations:** On-site livestock/herd visits (`farms`, `field-visits`) including offline field capture (`/offline/field.html`) with later synchronization when connectivity returns.
- **Client & compliance touchpoints:** Client portal (`/portal/[token]`), public booking (`/book/[slug]`), e-signatures (`/sign`), photo capture (`/capture`), treatment plan review (`/treatment-plan`), and `/api/v1` REST + webhook integrations.

## Capabilities and Constraints

- **Full bilingual parity (Arabic RTL & English LTR):** Every operational screen, table, form, status, and currency/date display must work cleanly in both Arabic (`ar`, `dir="rtl"`) and English (`en`, `dir="ltr"`), with locale-aware formatting (`SAR` currency, numbers, dates).
- **Regulatory & financial integrity:**
  - Saudi ZATCA Phase 2 e-invoicing compliance, VAT calculation, and POS register/Mada payment/shift reconciliation (`pos.ts`, `billing`).
  - Role-based access control (`admin`, `veterinarian`, `technician`, `front_desk`, `viewer`, and POS supervisor PIN verification) enforced server-side.
  - Controlled substance logging with lot/batch linkage, witness tracking, and immutable clinical/financial audit trails.
  - Farm/herd tracking aligned with MEWA/breeder/holding structures (`farms`, `herds`).
- **Offline field support:** Field-visit workflows must remain resilient in low-connectivity environments and sync safely to Postgres without duplicating or corrupting server records.
- **Theme support:** The codebase currently sets `forcedTheme="light"` in `apps/web/lib/providers.tsx`; future work is expected to support both light and dark modes cleanly without breaking contrast or readability.
- **Deployment & infrastructure:** Runs on Next.js with PostgreSQL (171-table schema with RLS) and optional S3-compatible object storage (e.g., MinIO); self-hostable without external SaaS lock-in.

## Brand Commitments

- **Product identity:** Retain the **OpenVPM** name, veterinary paw mark (`apps/web/public/favicon.svg`, `apps/web/public/logo.svg`, `apps/web/public/email-mark.png`), and open-source clinical stewardship identity.
- **Voice:** Clear, trustworthy, practical clinical and operational language in both Arabic and English—never marketing fluff or simultaneous untranslated slash-mixed labels.

## Evidence on Hand

- Seeded Saudi practice demo data and verification scripts in `scripts/` (clinics, patients, breeders/herds, inventory batches, POS catalog, users).
- Product documentation and pilot readiness boundaries in `README.md`, `docs/clinic-pilot-readiness.md`, and `apps/docs/`.
- Automated Vitest suites (`apps/web`) and Playwright verification flows (`e2e/`, `scripts/audit-all-routes.mjs`).
- *Not on hand (do not fabricate):* Live production customer testimonials, verified third-party clinical benchmarks, or external clinic case studies.

## Product Principles

1. **Bilingual parity by construction:** Arabic (RTL) and English (LTR) are equal first-class experiences, never an afterthought or mixed-language patch.
2. **Real operational truth over mock convenience:** Clinical, inventory, lab, farm, and POS views must reflect real database state, explicit loading/error states, and accurate calculations.
3. **Compliance is built into the workflow:** ZATCA billing, role permissions, supervisor PIN checks, and controlled-substance custody are structural invariants, not optional toggles.
4. **Offline-resilient field medicine:** Farm and field veterinarians should never lose visit records due to weak rural connectivity.
5. **Single-shift learnability:** Front-desk, pharmacy, and clinical interfaces prioritize clarity, speed, and low cognitive friction over ornament.

## Accessibility & Inclusion

- Full RTL (`dir="rtl"`) and LTR (`dir="ltr"`) layout mirroring, keyboard navigation (`Ctrl+K` command search, accessible focus states, dialogs/drawers), and clear high-contrast readability across light and future dark themes.
- Responsive usability across clinic desktops (`1440px+`) and tablets/mobile viewports (`390px+`) for in-room and field-side work.
