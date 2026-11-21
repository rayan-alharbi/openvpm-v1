/**
 * Saudi & OpenVPM Complete Role Matrix, Segregation of Duties & Permission Configuration
 *
 * Provides backward-compatible role definitions, hierarchy ranks, Arabic/English localized labels,
 * fine-grained permission resolution, cashier segregation-of-duties enforcement,
 * multi-location branch scoping, and account suspension validation.
 */

/** Legacy OpenVPM 5-role taxonomy for strict backward compatibility. */
export const LEGACY_ROLES = [
  "admin",
  "veterinarian",
  "technician",
  "front_desk",
  "viewer",
] as const;

/** Enhanced roles introduced for Saudi practice compliance & organizational scaling. */
export const ENHANCED_ROLES = [
  "manager",
  "veterinarian",
  "front_desk",
  "lab_tech",
  "inventory_clerk",
  "cashier",
  "accountant",
  "api_service",
] as const;

/** Complete set of supported system roles. */
export const ALL_ROLES = [
  "admin",
  "manager",
  "veterinarian",
  "technician",
  "front_desk",
  "lab_tech",
  "inventory_clerk",
  "cashier",
  "accountant",
  "api_service",
  "viewer",
] as const;

export type UserRole = (typeof ALL_ROLES)[number];
export type LegacyRole = (typeof LEGACY_ROLES)[number];
export type EnhancedRole = (typeof ENHANCED_ROLES)[number];

export const USER_ROLES: readonly UserRole[] = ALL_ROLES;

/**
 * Checks whether a given string is a valid UserRole.
 */
export function isValidRole(role?: string | null): role is UserRole {
  return typeof role === "string" && (ALL_ROLES as readonly string[]).includes(role);
}

/** Arabic localized role labels. */
export const ROLE_LABELS_AR: Record<UserRole, string> = {
  admin: "مدير النظام / المالك",
  manager: "مدير عيادة",
  veterinarian: "طبيب بيطري",
  technician: "فني بيطري",
  lab_tech: "فني مختبر",
  front_desk: "موظف استقبال",
  cashier: "كاشير / صراف",
  inventory_clerk: "أمين مستودع / مخزون",
  accountant: "محاسب مالي",
  api_service: "خدمة ربط برمجي (API)",
  viewer: "مراقب / عرض فقط",
};

/** English localized role labels. */
export const ROLE_LABELS_EN: Record<UserRole, string> = {
  admin: "Administrator / Owner",
  manager: "Clinic Manager",
  veterinarian: "Veterinarian",
  technician: "Veterinary Technician",
  lab_tech: "Laboratory Technician",
  front_desk: "Front Desk / Receptionist",
  cashier: "Cashier",
  inventory_clerk: "Inventory Clerk",
  accountant: "Accountant",
  api_service: "API Service",
  viewer: "Viewer (Read-Only)",
};

/** Arabic role descriptions. */
export const ROLE_DESCRIPTIONS_AR: Record<UserRole, string> = {
  admin: "كامل الصلاحيات الإدارية والمالية والسريرية وإعدادات النظام على مستوى كافة الفروع.",
  manager: "إدارة العمليات اليومية وجداول الموظفين والمخزون واعتماد الخصومات والمرتجعات والوصول لكافة الفروع.",
  veterinarian: "صلاحيات سريرية كاملة: الكشف، توثيق الملاحظات الطبية، التشخيص، وصف الأدوية، والعمليات الجراحية.",
  technician: "مساعدة طبية سريرية: تسجيل العلامات الحيوية، إعطاء العلاجات واللقاحات، وسحب العينات.",
  lab_tech: "إدارة الفحوصات المخبرية، استلام العينات، إدخال النتائج التشخيصية، وإعداد تقارير المختبر.",
  front_desk: "استقبال العملاء والمرضى، حجز المواعيد، تسجيل البيانات الأساسية، وتنظيم قائمة الانتظار.",
  cashier: "عمليات نقاط البيع (POS)، استلام المدفوعات وإصدار الفواتير. ممنوع تماماً من الاطلاع على السجلات السريرية.",
  inventory_clerk: "استلام المخزون، تتبع تواريخ الصلاحية والتشغيلات (FEFO)، الجرد، وتسجيل حركات المستودع.",
  accountant: "التدقيق المالي، تقارير هيئة الزكاة والضريبة والجمارك (ZATCA)، تدقيق المرتجعات، وإدارة الذمم.",
  api_service: "حساب آلي مخصص للربط البرمجي مع الأنظمة الخارجية والأجهزة المخبرية وقنوات المزامنة.",
  viewer: "صلاحية استعراض وقراءة فقط لكافة بيانات العيادة دون أي إمكانية للتعديل أو الإنشاء.",
};

/** English role descriptions. */
export const ROLE_DESCRIPTIONS_EN: Record<UserRole, string> = {
  admin: "Full administrative, financial, clinical, and configuration authority across all locations.",
  manager: "Operational oversight, shifts, inventory, discount/refund approvals, and cross-branch visibility.",
  veterinarian: "Full clinical authority: physical exams, SOAP notes, diagnoses, prescriptions, and surgeries.",
  technician: "Clinical assistance: vital signs, treatment administration, vaccinations, and sample collection.",
  lab_tech: "Lab test execution, specimen handling, diagnostic result entry, and laboratory reports.",
  front_desk: "Client check-in, appointments booking, client registration, and waitlist management.",
  cashier: "POS checkout, payment collection, and shift reconciliation. Strictly restricted from medical records.",
  inventory_clerk: "Stock receipt, batch/lot tracking, expiry management (FEFO), stock counts, and adjustments.",
  accountant: "Financial auditing, ZATCA tax invoice reconciliation, refund audit inspection, and receivables.",
  api_service: "Machine-to-machine integration for external systems, lab devices, and automated syncing.",
  viewer: "Practice-wide read-only access. Strictly blocked from mutating or creating records.",
};

/**
 * Numeric hierarchy ranks (higher = more supervisory/governance authority).
 */
export const ROLE_HIERARCHY: Record<UserRole, number> = {
  admin: 100,
  manager: 80,
  veterinarian: 70,
  technician: 50,
  accountant: 45,
  lab_tech: 40,
  front_desk: 30,
  cashier: 25,
  inventory_clerk: 25,
  api_service: 10,
  viewer: 5,
};

/**
 * Checks whether userRole is at or above the minimum required hierarchy rank.
 */
export function isRoleAtLeast(userRole: UserRole, minRole: UserRole): boolean {
  return (ROLE_HIERARCHY[userRole] ?? 0) >= (ROLE_HIERARCHY[minRole] ?? 0);
}

/**
 * Fine-grained system permissions.
 */
export type Permission =
  // Clinical
  | "clinical.records.read"
  | "clinical.records.write"
  | "clinical.soap.sign"
  | "clinical.prescriptions.create"
  | "clinical.prescriptions.dispense"
  // Lab
  | "lab.orders.create"
  | "lab.orders.read"
  | "lab.results.enter"
  // Appointments & Schedule
  | "appointments.read"
  | "appointments.book"
  | "appointments.manage"
  // POS & Payments
  | "pos.shifts.open"
  | "pos.shifts.close"
  | "pos.checkout"
  | "pos.discounts.standard"
  | "pos.discounts.override"
  | "pos.refunds.request"
  | "pos.refunds.approve"
  // Inventory
  | "inventory.read"
  | "inventory.adjust"
  | "inventory.receive"
  | "inventory.transfer"
  // Finance & ZATCA
  | "billing.invoices.read"
  | "billing.invoices.create"
  | "billing.zatca.submit"
  | "reports.financial.read"
  | "reports.financial.export"
  | "reports.refund_audit.read"
  // Multi-location & Staff
  | "branches.cross_access"
  | "staff.read"
  | "staff.manage"
  | "staff.suspend"
  // Settings & System
  | "settings.read"
  | "settings.update"
  | "audit.logs.read"
  | "audit.logs.export";

/**
 * Role permissions lookup table.
 */
export const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  admin: new Set<Permission>([
    "clinical.records.read",
    "clinical.records.write",
    "clinical.soap.sign",
    "clinical.prescriptions.create",
    "clinical.prescriptions.dispense",
    "lab.orders.create",
    "lab.orders.read",
    "lab.results.enter",
    "appointments.read",
    "appointments.book",
    "appointments.manage",
    "pos.shifts.open",
    "pos.shifts.close",
    "pos.checkout",
    "pos.discounts.standard",
    "pos.discounts.override",
    "pos.refunds.request",
    "pos.refunds.approve",
    "inventory.read",
    "inventory.adjust",
    "inventory.receive",
    "inventory.transfer",
    "billing.invoices.read",
    "billing.invoices.create",
    "billing.zatca.submit",
    "reports.financial.read",
    "reports.financial.export",
    "reports.refund_audit.read",
    "branches.cross_access",
    "staff.read",
    "staff.manage",
    "staff.suspend",
    "settings.read",
    "settings.update",
    "audit.logs.read",
    "audit.logs.export",
  ]),

  manager: new Set<Permission>([
    "clinical.records.read",
    "lab.orders.read",
    "appointments.read",
    "appointments.book",
    "appointments.manage",
    "pos.shifts.open",
    "pos.shifts.close",
    "pos.checkout",
    "pos.discounts.standard",
    "pos.discounts.override",
    "pos.refunds.request",
    "pos.refunds.approve",
    "inventory.read",
    "inventory.adjust",
    "inventory.receive",
    "inventory.transfer",
    "billing.invoices.read",
    "billing.invoices.create",
    "billing.zatca.submit",
    "reports.financial.read",
    "reports.financial.export",
    "reports.refund_audit.read",
    "branches.cross_access",
    "staff.read",
    "staff.manage",
    "settings.read",
    "audit.logs.read",
  ]),

  veterinarian: new Set<Permission>([
    "clinical.records.read",
    "clinical.records.write",
    "clinical.soap.sign",
    "clinical.prescriptions.create",
    "clinical.prescriptions.dispense",
    "lab.orders.create",
    "lab.orders.read",
    "lab.results.enter",
    "appointments.read",
    "appointments.book",
    "inventory.read",
    "billing.invoices.read",
  ]),

  technician: new Set<Permission>([
    "clinical.records.read",
    "clinical.records.write",
    "clinical.prescriptions.dispense",
    "lab.orders.read",
    "lab.results.enter",
    "appointments.read",
    "appointments.book",
    "inventory.read",
    "billing.invoices.read",
  ]),

  lab_tech: new Set<Permission>([
    "lab.orders.create",
    "lab.orders.read",
    "lab.results.enter",
    "inventory.read",
  ]),

  front_desk: new Set<Permission>([
    "appointments.read",
    "appointments.book",
    "appointments.manage",
    "pos.checkout",
    "pos.discounts.standard",
    "billing.invoices.read",
    "billing.invoices.create",
    "inventory.read",
  ]),

  cashier: new Set<Permission>([
    "pos.shifts.open",
    "pos.shifts.close",
    "pos.checkout",
    "pos.discounts.standard",
    "pos.refunds.request",
    "billing.invoices.read",
    "billing.invoices.create",
  ]),

  inventory_clerk: new Set<Permission>([
    "inventory.read",
    "inventory.adjust",
    "inventory.receive",
    "inventory.transfer",
    "billing.invoices.read",
  ]),

  accountant: new Set<Permission>([
    "billing.invoices.read",
    "billing.invoices.create",
    "billing.zatca.submit",
    "pos.refunds.approve",
    "reports.financial.read",
    "reports.financial.export",
    "reports.refund_audit.read",
    "audit.logs.read",
  ]),

  api_service: new Set<Permission>([
    "appointments.read",
    "inventory.read",
    "billing.invoices.read",
    "billing.invoices.create",
  ]),

  viewer: new Set<Permission>([
    "clinical.records.read",
    "lab.orders.read",
    "appointments.read",
    "inventory.read",
    "billing.invoices.read",
    "settings.read",
  ]),
};

/**
 * Checks whether a given role has a specific permission.
 */
export function hasPermission(role: UserRole, permission: Permission): boolean {
  const permissions = ROLE_PERMISSIONS[role];
  return permissions ? permissions.has(permission) : false;
}

/**
 * Segregation of Duties: Checks if a role is strictly forbidden from accessing
 * clinical examinations, patient medical history, SOAP notes, or lab results.
 * Under Saudi clinical privacy and segregation rules, cashiers must never
 * have access to patient medical charts.
 */
export function isCashierRestrictedFromClinical(role: UserRole): boolean {
  return role === "cashier";
}

/**
 * Checks whether a role can view clinical records.
 */
export function canAccessClinicalRecords(role: UserRole): boolean {
  if (isCashierRestrictedFromClinical(role)) {
    return false;
  }
  return hasPermission(role, "clinical.records.read");
}

/**
 * Checks whether a role can modify/author clinical records.
 */
export function canMutateClinicalRecords(role: UserRole): boolean {
  if (isCashierRestrictedFromClinical(role)) {
    return false;
  }
  return hasPermission(role, "clinical.records.write");
}

/**
 * Multi-Location Branch Scoping:
 * A user is location-bound if they have a non-null locationId assigned AND
 * their role is not admin or manager (admins and managers hold practice-wide cross-branch authority).
 */
export function isLocationBound(user: {
  role: UserRole;
  locationId?: string | null;
}): boolean {
  if (!user.locationId) return false;
  if (user.role === "admin" || user.role === "manager") return false;
  return true;
}

/**
 * Validates whether a user can access a target branch location.
 * - Non-location-bound users (admin, manager, or unassigned) can access any location.
 * - Location-bound users are restricted strictly to their assigned locationId.
 * - Cross-branch requests (targetLocationId undefined or differing) are rejected for location-bound users.
 */
export function canAccessBranch(
  user: { role: UserRole; locationId?: string | null },
  targetLocationId?: string | null,
): boolean {
  if (!isLocationBound(user)) {
    return true;
  }
  if (!targetLocationId) {
    return false;
  }
  return user.locationId === targetLocationId;
}

/**
 * Asserts branch access, throwing an error if the location-bound user attempts cross-branch access.
 */
export function assertBranchAccess(
  user: { role: UserRole; locationId?: string | null },
  targetLocationId?: string | null,
): void {
  if (!canAccessBranch(user, targetLocationId)) {
    throw new Error(
      `Access denied: User with role '${user.role}' bound to branch '${user.locationId}' is not authorized to access branch '${targetLocationId ?? "unscoped"}'`
    );
  }
}

/**
 * Account Suspension & Deactivation Validation:
 * A user account is considered suspended or deactivated if:
 * 1. deletedAt is set (soft-deleted / deactivated)
 * 2. isSuspended is explicitly true
 * 3. suspendedAt timestamp is set
 * 4. status is 'suspended' or 'deactivated'
 */
export function isUserSuspended(user: {
  isSuspended?: boolean | null;
  suspendedAt?: Date | string | null;
  deletedAt?: Date | string | null;
  status?: string | null;
}): boolean {
  if (user.deletedAt !== null && user.deletedAt !== undefined) return true;
  if (user.isSuspended === true) return true;
  if (user.suspendedAt !== null && user.suspendedAt !== undefined) return true;
  if (user.status === "suspended" || user.status === "deactivated") return true;
  return false;
}

/**
 * Returns true if the user account is active (not suspended and not soft-deleted).
 */
export function isUserActive(user: {
  isSuspended?: boolean | null;
  suspendedAt?: Date | string | null;
  deletedAt?: Date | string | null;
  status?: string | null;
}): boolean {
  return !isUserSuspended(user);
}

/** Backward compatibility mapping and role aliases for upgrades. */
export const ROLE_UPGRADE_MAP: Record<string, UserRole> = {
  // Legacy exact mappings
  admin: "admin",
  veterinarian: "veterinarian",
  technician: "technician",
  front_desk: "front_desk",
  viewer: "viewer",
  // Common legacy synonyms & aliases
  doctor: "veterinarian",
  vet: "veterinarian",
  receptionist: "front_desk",
  nurse: "technician",
  clinic_manager: "manager",
  inventory: "inventory_clerk",
  storekeeper: "inventory_clerk",
  pos_operator: "cashier",
  billing: "cashier",
  finance: "accountant",
  auditor: "accountant",
  integration: "api_service",
  bot: "api_service",
};

/**
 * Safely resolves a role from a string candidate with fallback to 'viewer'
 * for unknown or unverified roles, ensuring full backward compatibility.
 */
export function resolveRoleWithFallback(roleCandidate?: string | null): UserRole {
  if (!roleCandidate) return "viewer";
  const normalized = roleCandidate.trim().toLowerCase();
  if (isValidRole(normalized)) {
    return normalized;
  }
  return ROLE_UPGRADE_MAP[normalized] ?? "viewer";
}

/**
 * Comprehensive upgrade guide and role matrix documentation.
 */
export const ROLE_UPGRADE_DOCUMENTATION = `
# Saudi & OpenVPM Role Matrix & Upgrade Guide
(دليل ترقية مصفوفة الأدوار والصلاحيات للعيادات البيطرية في المملكة العربية السعودية)

## 1. Overview
The Saudi & OpenVPM role matrix transitions OpenVPM from a 5-role clinical PIMS to a fully compliant,
segregated-duties veterinary hospital management system aligned with Saudi regulations (SDAIA PDPL,
ZATCA e-invoicing Phase 2, and the Veterinary Practice Law).

## 2. Role Taxonomy & Arabic Equivalents
- **admin** (مدير النظام / المالك): Full administrative and clinical authority across all practice locations.
- **manager** (مدير عيادة): Operational clinic manager. Oversees shifts, approves discounts/refunds exceeding standard thresholds, multi-location visibility.
- **veterinarian** (طبيب بيطري): Licensed veterinary practitioner. Exclusive authority to sign SOAP charts, diagnose, prescribe, and perform surgeries.
- **technician** (فني بيطري): Veterinary nurse/technician. Records vitals, assists in procedures, dispenses authorized medications.
- **lab_tech** (فني مختبر): Lab specialist. Fulfills lab test orders, enters specimen findings, generates diagnostic reports.
- **front_desk** (موظف استقبال): Patient intake, scheduling, appointment management, client registration.
- **cashier** (كاشير / صراف): POS checkout and shift reconciliation. STRICTLY PROHIBITED from accessing clinical/medical records or lab findings.
- **inventory_clerk** (أمين مستودع / مخزون): Stock receipts, batch/expiry (FEFO) auditing, inventory adjustments.
- **accountant** (محاسب مالي): Financial reconciliation, ZATCA e-invoicing Phase 2 reports, refund audit trail inspection.
- **api_service** (خدمة ربط برمجي): Machine-to-machine integrations.
- **viewer** (مراقب / عرض فقط): Practice-wide read-only access. Mutation blocked.

## 3. Backward Compatibility & Upgrade Paths
- All 5 legacy roles ('admin', 'veterinarian', 'technician', 'front_desk', 'viewer') remain first-class and functional without database migrations breaking existing sessions.
- Clinics adopting specialized front-of-house roles can migrate:
  * Front desk staff handling only checkout -> 'cashier'
  * Stockkeepers -> 'inventory_clerk'
  * Head of clinic -> 'manager'
  * Lab specialists -> 'lab_tech'
  * Financial officers -> 'accountant'

## 4. Multi-Location Branch Scoping
- 'admin' and 'manager' roles have clinic-wide visibility across all branches.
- Location-bound staff (veterinarians, technicians, cashiers, front desk, etc. assigned a specific locationId) cannot access or perform operations at non-assigned branches.

## 5. Active Session Invalidation
- Immediate revocation when an account is suspended or soft-deleted (deletedAt).
- Immediate invalidation of all existing JWT sessions when sessionVersion is incremented.
`;
