import { describe, expect, it, vi } from "vitest";
import {
  ALL_ROLES,
  LEGACY_ROLES,
  ENHANCED_ROLES,
  USER_ROLES,
  ROLE_LABELS_AR,
  ROLE_LABELS_EN,
  ROLE_DESCRIPTIONS_AR,
  ROLE_DESCRIPTIONS_EN,
  ROLE_HIERARCHY,
  ROLE_PERMISSIONS,
  isRoleAtLeast,
  isValidRole,
  hasPermission,
  isCashierRestrictedFromClinical,
  canAccessClinicalRecords,
  canMutateClinicalRecords,
  isLocationBound,
  canAccessBranch,
  assertBranchAccess,
  isUserSuspended,
  isUserActive,
  resolveRoleWithFallback,
  ROLE_UPGRADE_MAP,
  type UserRole,
} from "../roles-config";
import {
  DEFAULT_SESSION_VERSION,
  sessionVersionIsCurrent,
  isAccountActiveAndCurrent,
  suspendUserPayload,
  reactivateUserPayload,
  bumpSessionVersion,
  bumpSessionVersionOnSuspension,
} from "../session-version";
import { activeSessionOrNull } from "../auth";

describe("Saudi & OpenVPM Complete Role Matrix", () => {
  it("defines all 11 roles with complete coverage", () => {
    const expectedRoles: UserRole[] = [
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
    ];

    expect(ALL_ROLES).toHaveLength(11);
    for (const role of expectedRoles) {
      expect(ALL_ROLES).toContain(role);
      expect(USER_ROLES).toContain(role);
      expect(isValidRole(role)).toBe(true);
    }
  });

  it("maintains backward compatibility with the 5 legacy roles", () => {
    const legacyExpected = ["admin", "veterinarian", "technician", "front_desk", "viewer"];
    expect(LEGACY_ROLES).toHaveLength(5);
    for (const role of legacyExpected) {
      expect(LEGACY_ROLES).toContain(role);
      expect(ALL_ROLES).toContain(role);
    }
  });

  it("includes all enhanced Saudi clinical & operations roles", () => {
    const enhancedExpected = [
      "manager",
      "veterinarian",
      "front_desk",
      "lab_tech",
      "inventory_clerk",
      "cashier",
      "accountant",
      "api_service",
    ];
    for (const role of enhancedExpected) {
      expect(ENHANCED_ROLES).toContain(role);
      expect(ALL_ROLES).toContain(role);
    }
  });

  it("provides comprehensive Arabic and English labels for all roles", () => {
    for (const role of ALL_ROLES) {
      expect(ROLE_LABELS_AR[role]).toBeDefined();
      expect(ROLE_LABELS_AR[role].length).toBeGreaterThan(0);
      expect(ROLE_LABELS_EN[role]).toBeDefined();
      expect(ROLE_LABELS_EN[role].length).toBeGreaterThan(0);

      expect(ROLE_DESCRIPTIONS_AR[role]).toBeDefined();
      expect(ROLE_DESCRIPTIONS_EN[role]).toBeDefined();
    }

    // Explicit checks for key Saudi roles
    expect(ROLE_LABELS_AR.manager).toBe("مدير عيادة");
    expect(ROLE_LABELS_AR.veterinarian).toBe("طبيب بيطري");
    expect(ROLE_LABELS_AR.front_desk).toBe("موظف استقبال");
    expect(ROLE_LABELS_AR.lab_tech).toBe("فني مختبر");
    expect(ROLE_LABELS_AR.inventory_clerk).toBe("أمين مستودع / مخزون");
    expect(ROLE_LABELS_AR.cashier).toBe("كاشير / صراف");
    expect(ROLE_LABELS_AR.accountant).toBe("محاسب مالي");
    expect(ROLE_LABELS_AR.api_service).toContain("API");
  });

  it("establishes clear hierarchy ranks reflecting supervisory authority", () => {
    expect(ROLE_HIERARCHY.admin).toBe(100);
    expect(ROLE_HIERARCHY.manager).toBe(80);
    expect(ROLE_HIERARCHY.veterinarian).toBe(70);
    expect(ROLE_HIERARCHY.technician).toBe(50);
    expect(ROLE_HIERARCHY.accountant).toBe(45);
    expect(ROLE_HIERARCHY.lab_tech).toBe(40);
    expect(ROLE_HIERARCHY.front_desk).toBe(30);
    expect(ROLE_HIERARCHY.cashier).toBe(25);
    expect(ROLE_HIERARCHY.inventory_clerk).toBe(25);
    expect(ROLE_HIERARCHY.api_service).toBe(10);
    expect(ROLE_HIERARCHY.viewer).toBe(5);

    // Verify hierarchy comparisons
    expect(isRoleAtLeast("admin", "manager")).toBe(true);
    expect(isRoleAtLeast("manager", "veterinarian")).toBe(true);
    expect(isRoleAtLeast("cashier", "manager")).toBe(false);
    expect(isRoleAtLeast("front_desk", "cashier")).toBe(true);
    expect(isRoleAtLeast("viewer", "admin")).toBe(false);
  });

  it("resolves upgrade paths and legacy aliases seamlessly", () => {
    expect(resolveRoleWithFallback("admin")).toBe("admin");
    expect(resolveRoleWithFallback("doctor")).toBe("veterinarian");
    expect(resolveRoleWithFallback("vet")).toBe("veterinarian");
    expect(resolveRoleWithFallback("receptionist")).toBe("front_desk");
    expect(resolveRoleWithFallback("nurse")).toBe("technician");
    expect(resolveRoleWithFallback("clinic_manager")).toBe("manager");
    expect(resolveRoleWithFallback("storekeeper")).toBe("inventory_clerk");
    expect(resolveRoleWithFallback("inventory")).toBe("inventory_clerk");
    expect(resolveRoleWithFallback("billing")).toBe("cashier");
    expect(resolveRoleWithFallback("pos_operator")).toBe("cashier");
    expect(resolveRoleWithFallback("finance")).toBe("accountant");
    expect(resolveRoleWithFallback("auditor")).toBe("accountant");
    expect(resolveRoleWithFallback("integration")).toBe("api_service");
    // Unknown roles fall back safely to viewer
    expect(resolveRoleWithFallback("unrecognized_role")).toBe("viewer");
    expect(resolveRoleWithFallback(null)).toBe("viewer");
    expect(resolveRoleWithFallback("")).toBe("viewer");
  });
});

describe("Segregation of Duties & Cashier Clinical Restrictions", () => {
  it("strictly restricts cashier from accessing clinical records, exams, and SOAP notes", () => {
    expect(isCashierRestrictedFromClinical("cashier")).toBe(true);
    expect(isCashierRestrictedFromClinical("veterinarian")).toBe(false);
    expect(isCashierRestrictedFromClinical("manager")).toBe(false);
    expect(isCashierRestrictedFromClinical("admin")).toBe(false);

    expect(canAccessClinicalRecords("cashier")).toBe(false);
    expect(canMutateClinicalRecords("cashier")).toBe(false);
    expect(hasPermission("cashier", "clinical.records.read")).toBe(false);
    expect(hasPermission("cashier", "clinical.records.write")).toBe(false);
    expect(hasPermission("cashier", "lab.orders.read")).toBe(false);
    expect(hasPermission("cashier", "lab.results.enter")).toBe(false);
  });

  it("grants clinical authority strictly to licensed veterinarians and technicians", () => {
    expect(canAccessClinicalRecords("veterinarian")).toBe(true);
    expect(canMutateClinicalRecords("veterinarian")).toBe(true);
    expect(hasPermission("veterinarian", "clinical.soap.sign")).toBe(true);
    expect(hasPermission("veterinarian", "clinical.prescriptions.create")).toBe(true);

    expect(canAccessClinicalRecords("technician")).toBe(true);
    expect(canMutateClinicalRecords("technician")).toBe(true);
    expect(hasPermission("technician", "clinical.soap.sign")).toBe(false); // only vet can sign
    expect(hasPermission("technician", "clinical.prescriptions.dispense")).toBe(true);
  });

  it("allows cashiers to operate POS shifts and invoices without segregation violation", () => {
    expect(hasPermission("cashier", "pos.shifts.open")).toBe(true);
    expect(hasPermission("cashier", "pos.shifts.close")).toBe(true);
    expect(hasPermission("cashier", "pos.checkout")).toBe(true);
    expect(hasPermission("cashier", "pos.discounts.standard")).toBe(true);
    expect(hasPermission("cashier", "billing.invoices.read")).toBe(true);
    expect(hasPermission("cashier", "billing.invoices.create")).toBe(true);

    // Cashiers cannot approve refunds or override discounts beyond limit
    expect(hasPermission("cashier", "pos.discounts.override")).toBe(false);
    expect(hasPermission("cashier", "pos.refunds.approve")).toBe(false);

    // Managers and Admins can override discounts and approve refunds
    expect(hasPermission("manager", "pos.discounts.override")).toBe(true);
    expect(hasPermission("manager", "pos.refunds.approve")).toBe(true);
    expect(hasPermission("accountant", "pos.refunds.approve")).toBe(true);
  });

  it("allows lab techs to manage lab orders and results but not general clinical exams", () => {
    expect(hasPermission("lab_tech", "lab.orders.read")).toBe(true);
    expect(hasPermission("lab_tech", "lab.results.enter")).toBe(true);
    expect(canMutateClinicalRecords("lab_tech")).toBe(false);
  });
});

describe("Multi-Location Branch Scoping", () => {
  const branchRiyadh = "branch-riyadh-001";
  const branchJeddah = "branch-jeddah-002";

  it("identifies location-bound users correctly", () => {
    // Admin and manager are NEVER location-bound (they oversee the whole practice)
    expect(isLocationBound({ role: "admin", locationId: branchRiyadh })).toBe(false);
    expect(isLocationBound({ role: "manager", locationId: branchRiyadh })).toBe(false);
    expect(isLocationBound({ role: "admin", locationId: null })).toBe(false);

    // Staff roles with an assigned locationId ARE location-bound
    expect(isLocationBound({ role: "veterinarian", locationId: branchRiyadh })).toBe(true);
    expect(isLocationBound({ role: "technician", locationId: branchRiyadh })).toBe(true);
    expect(isLocationBound({ role: "front_desk", locationId: branchRiyadh })).toBe(true);
    expect(isLocationBound({ role: "cashier", locationId: branchRiyadh })).toBe(true);
    expect(isLocationBound({ role: "inventory_clerk", locationId: branchRiyadh })).toBe(true);
    expect(isLocationBound({ role: "lab_tech", locationId: branchRiyadh })).toBe(true);
    expect(isLocationBound({ role: "accountant", locationId: branchRiyadh })).toBe(true);

    // Staff without assigned locationId (floaters/general) are not bound to a single branch
    expect(isLocationBound({ role: "veterinarian", locationId: null })).toBe(false);
    expect(isLocationBound({ role: "cashier", locationId: undefined })).toBe(false);
  });

  it("permits access only to assigned branch for location-bound users", () => {
    const boundVet = { role: "veterinarian" as UserRole, locationId: branchRiyadh };
    const boundCashier = { role: "cashier" as UserRole, locationId: branchRiyadh };

    // Same branch access allowed
    expect(canAccessBranch(boundVet, branchRiyadh)).toBe(true);
    expect(canAccessBranch(boundCashier, branchRiyadh)).toBe(true);

    // Cross-branch access denied
    expect(canAccessBranch(boundVet, branchJeddah)).toBe(false);
    expect(canAccessBranch(boundCashier, branchJeddah)).toBe(false);

    // Access to unscoped / missing branch is denied for branch-bound users
    expect(canAccessBranch(boundVet, null)).toBe(false);
    expect(canAccessBranch(boundVet, undefined)).toBe(false);
  });

  it("allows admins and managers cross-branch access regardless of their home branch", () => {
    const admin = { role: "admin" as UserRole, locationId: branchRiyadh };
    const manager = { role: "manager" as UserRole, locationId: branchRiyadh };

    expect(canAccessBranch(admin, branchRiyadh)).toBe(true);
    expect(canAccessBranch(admin, branchJeddah)).toBe(true);
    expect(canAccessBranch(admin, null)).toBe(true);

    expect(canAccessBranch(manager, branchRiyadh)).toBe(true);
    expect(canAccessBranch(manager, branchJeddah)).toBe(true);
    expect(canAccessBranch(manager, null)).toBe(true);
  });

  it("assertBranchAccess throws descriptive error on cross-branch violation", () => {
    const boundUser = { role: "cashier" as UserRole, locationId: branchRiyadh };

    expect(() => assertBranchAccess(boundUser, branchRiyadh)).not.toThrow();

    expect(() => assertBranchAccess(boundUser, branchJeddah)).toThrowError(
      /Access denied: User with role 'cashier' bound to branch 'branch-riyadh-001' is not authorized to access branch 'branch-jeddah-002'/
    );
  });
});

describe("Account Suspension & Active Status Invalidation", () => {
  it("detects suspended and deactivated accounts across multiple representations", () => {
    // Active user
    expect(
      isUserSuspended({
        isSuspended: false,
        suspendedAt: null,
        deletedAt: null,
      })
    ).toBe(false);
    expect(
      isUserActive({
        isSuspended: false,
        suspendedAt: null,
        deletedAt: null,
      })
    ).toBe(true);

    // Suspended via isSuspended flag
    expect(isUserSuspended({ isSuspended: true })).toBe(true);
    expect(isUserActive({ isSuspended: true })).toBe(false);

    // Suspended via suspendedAt timestamp
    expect(isUserSuspended({ suspendedAt: new Date() })).toBe(true);
    expect(isUserActive({ suspendedAt: new Date() })).toBe(false);

    // Deactivated via soft-delete deletedAt
    expect(isUserSuspended({ deletedAt: new Date() })).toBe(true);
    expect(isUserActive({ deletedAt: new Date() })).toBe(false);

    // Suspended via status string
    expect(isUserSuspended({ status: "suspended" })).toBe(true);
    expect(isUserSuspended({ status: "deactivated" })).toBe(true);
  });

  it("validates session version concurrency and immediate invalidation", () => {
    expect(sessionVersionIsCurrent(1, 1)).toBe(true);
    expect(sessionVersionIsCurrent(undefined, 1)).toBe(true); // default version fallback
    expect(sessionVersionIsCurrent(null, 1)).toBe(true);

    // Invalidation on incremented session version
    expect(sessionVersionIsCurrent(1, 2)).toBe(false);
    expect(sessionVersionIsCurrent(2, 3)).toBe(false);
    expect(sessionVersionIsCurrent("invalid", 1)).toBe(false);

    // Combined active & current check
    expect(
      isAccountActiveAndCurrent(1, {
        sessionVersion: 1,
        deletedAt: null,
        isSuspended: false,
      })
    ).toBe(true);

    // Immediately invalid if sessionVersion is bumped
    expect(
      isAccountActiveAndCurrent(1, {
        sessionVersion: 2,
        deletedAt: null,
        isSuspended: false,
      })
    ).toBe(false);

    // Immediately invalid if account is suspended even if sessionVersion matches
    expect(
      isAccountActiveAndCurrent(1, {
        sessionVersion: 1,
        deletedAt: null,
        isSuspended: true,
      })
    ).toBe(false);

    // Immediately invalid if account is soft-deleted
    expect(
      isAccountActiveAndCurrent(1, {
        sessionVersion: 1,
        deletedAt: new Date(),
        isSuspended: false,
      })
    ).toBe(false);
  });

  it("creates suspension and reactivation update payloads", () => {
    const suspendPayload = suspendUserPayload("Violation of clinical privacy policy");
    expect(suspendPayload.isSuspended).toBe(true);
    expect(suspendPayload.suspendedAt).toBeInstanceOf(Date);
    expect(suspendPayload.suspendedReason).toBe("Violation of clinical privacy policy");
    expect(suspendPayload.sessionVersion).toBeDefined();

    const reactivatePayload = reactivateUserPayload();
    expect(reactivatePayload.isSuspended).toBe(false);
    expect(reactivatePayload.suspendedAt).toBeNull();
    expect(reactivatePayload.suspendedReason).toBeNull();
    expect(reactivatePayload.sessionVersion).toBeDefined();
  });
});

describe("activeSessionOrNull Integration Behavior", () => {
  const practiceId = "11111111-1111-1111-1111-111111111111";
  const userId = "22222222-2222-2222-2222-222222222222";

  function createMockDb(userRow: any, practiceRow: any = { id: practiceId, deletedAt: null }) {
    const mockTx = {
      execute: vi.fn().mockResolvedValue([]),
      select: vi.fn().mockReturnThis(),
      from: vi.fn().mockReturnThis(),
      innerJoin: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      limit: vi.fn().mockImplementation(() => {
        if (!userRow || !practiceRow) return Promise.resolve([]);
        return Promise.resolve([
          {
            ...userRow,
            practiceCreatedAt: practiceRow.createdAt ?? new Date(),
            recoveryHold: false,
            billingStatus: "active",
            trialEndsAt: null,
            stripeSubscriptionId: "sub_123",
            previewEndsAt: null,
          },
        ]);
      }),
    };

    return {
      transaction: vi.fn(async (cb: (tx: any) => Promise<any>) => cb(mockTx)),
      ...mockTx,
    };
  }

  it("returns null when session is missing or invalid", async () => {
    const mockDb = createMockDb({});
    expect(await activeSessionOrNull(mockDb as any, null)).toBeNull();
    expect(await activeSessionOrNull(mockDb as any, { user: null } as any)).toBeNull();
    expect(
      await activeSessionOrNull(mockDb as any, {
        user: { id: "", practiceId: "" },
      } as any)
    ).toBeNull();
  });

  it("returns active session with refreshed role and locationId when account is healthy", async () => {
    const mockDb = createMockDb({
      id: userId,
      role: "cashier",
      sessionVersion: 1,
      emailVerifiedAt: new Date(),
      locationId: "branch-riyadh",
      isSuspended: false,
      suspendedAt: null,
      deletedAt: null,
    });

    const session = {
      user: {
        id: userId,
        email: "cashier@openvpm.sa",
        name: "Ahmad Cashier",
        role: "front_desk" as UserRole, // outdated role in JWT
        practiceId,
        sessionVersion: 1,
      },
      expires: "2026-12-31",
    };

    const resolved = await activeSessionOrNull(mockDb as any, session as any);
    expect(resolved).not.toBeNull();
    // Reflects live database role
    expect(resolved?.user.role).toBe("cashier");
    expect(resolved?.user.locationId).toBe("branch-riyadh");
    expect(resolved?.user.sessionVersion).toBe(1);
  });

  it("immediately rejects session if user is suspended in the database", async () => {
    const mockDb = createMockDb({
      id: userId,
      role: "veterinarian",
      sessionVersion: 1,
      locationId: "branch-riyadh",
      isSuspended: true, // Suspended!
      suspendedAt: new Date(),
      deletedAt: null,
    });

    const session = {
      user: {
        id: userId,
        email: "vet@openvpm.sa",
        name: "Dr. Salem",
        role: "veterinarian" as UserRole,
        practiceId,
        sessionVersion: 1,
      },
      expires: "2026-12-31",
    };

    const resolved = await activeSessionOrNull(mockDb as any, session as any);
    expect(resolved).toBeNull();
  });

  it("immediately rejects session if user is soft-deleted (deletedAt is set)", async () => {
    const mockDb = createMockDb({
      id: userId,
      role: "technician",
      sessionVersion: 1,
      locationId: "branch-riyadh",
      isSuspended: false,
      suspendedAt: null,
      deletedAt: new Date(), // Soft-deleted!
    });

    const session = {
      user: {
        id: userId,
        email: "tech@openvpm.sa",
        name: "Sara Tech",
        role: "technician" as UserRole,
        practiceId,
        sessionVersion: 1,
      },
      expires: "2026-12-31",
    };

    const resolved = await activeSessionOrNull(mockDb as any, session as any);
    expect(resolved).toBeNull();
  });

  it("immediately rejects session if sessionVersion is incremented", async () => {
    const mockDb = createMockDb({
      id: userId,
      role: "manager",
      sessionVersion: 3, // Version was incremented to revoke all sessions
      locationId: null,
      isSuspended: false,
      suspendedAt: null,
      deletedAt: null,
    });

    const staleSession = {
      user: {
        id: userId,
        email: "manager@openvpm.sa",
        name: "Noura Manager",
        role: "manager" as UserRole,
        practiceId,
        sessionVersion: 2, // Token carries older version
      },
      expires: "2026-12-31",
    };

    const resolved = await activeSessionOrNull(mockDb as any, staleSession as any);
    expect(resolved).toBeNull();
  });
});
