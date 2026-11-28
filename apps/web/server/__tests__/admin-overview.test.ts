import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const selectResults: unknown[][] = [];
  const select = vi.fn(() => {
    const result = selectResults.shift() ?? [];
    const builder = {
      from: vi.fn(() => builder),
      where: vi.fn(() => builder),
      orderBy: vi.fn(async () => result),
      groupBy: vi.fn(async () => result),
      limit: vi.fn(async () => result),
    };
    return builder;
  });
  const db = { select };

  return {
    db,
    selectResults,
    withTenant: vi.fn(
      async (
        database: unknown,
        _practiceId: string,
        fn: (tx: unknown) => Promise<unknown>
      ) => fn(database)
    ),
    withSystem: vi.fn(
      async (database: unknown, fn: (tx: unknown) => Promise<unknown>) =>
        fn(database)
    ),
  };
});

vi.mock("@openpims/db/client", () => ({
  db: mocks.db,
}));

vi.mock("@/lib/tenant-db", () => ({
  withTenant: mocks.withTenant,
  withSystem: mocks.withSystem,
}));

const { adminRouter } = await import("../routers/admin");

const PRACTICE_ID = "00000000-0000-0000-0000-0000000000aa";
const USER_ID = "00000000-0000-0000-0000-000000000001";

function caller() {
  return adminRouter.createCaller({
    db: mocks.db,
    session: {
      user: {
        id: USER_ID,
        email: "ops@example.com",
        emailVerifiedAt: new Date("2026-01-01T00:00:00.000Z"),
        name: "Ops",
        role: "admin",
        practiceId: PRACTICE_ID,
      },
    },
  } as never);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  mocks.selectResults.length = 0;
});

describe("admin overview", () => {
  it("refuses an allowlisted address whose mailbox was never verified", async () => {
    vi.stubEnv("PLATFORM_ADMIN_EMAILS", "ops@example.com");
    const unverified = adminRouter.createCaller({
      db: mocks.db,
      session: {
        user: {
          id: USER_ID,
          email: "ops@example.com",
          emailVerifiedAt: null,
          name: "Ops",
          role: "admin",
          practiceId: PRACTICE_ID,
        },
      },
    } as never);
    await expect(unverified.overview()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("counts only unexpired trial windows as active trials", async () => {
    vi.stubEnv("PLATFORM_ADMIN_EMAILS", "ops@example.com");
    mocks.selectResults.push(
      [
        {
          id: "00000000-0000-0000-0000-000000000011",
          name: "Active Trial",
          tier: "free",
          billingStatus: "trialing",
          trialEndsAt: new Date("2099-01-01T00:00:00.000Z"),
          timezone: "UTC",
          country: "US",
          createdAt: new Date("2026-08-01T00:00:00.000Z"),
          settings: {},
        },
        {
          id: "00000000-0000-0000-0000-000000000012",
          name: "Expired Trial",
          tier: "free",
          billingStatus: "trialing",
          trialEndsAt: new Date("2020-01-01T00:00:00.000Z"),
          timezone: "UTC",
          country: "US",
          createdAt: new Date("2026-07-01T00:00:00.000Z"),
          settings: {},
        },
        {
          id: "00000000-0000-0000-0000-000000000013",
          name: "Malformed Trial",
          tier: "free",
          billingStatus: "trialing",
          trialEndsAt: null,
          timezone: "UTC",
          country: "US",
          createdAt: new Date("2026-06-01T00:00:00.000Z"),
          settings: {},
        },
      ],
      [],
      [],
      [],
      [],
      []
    );

    const result = await caller().overview();

    expect(result.totals.activeTrials).toBe(1);
    expect(result.totals.practices).toBe(3);
  });

  it("returns practice timezones for cross-tenant date rendering", async () => {
    vi.stubEnv("PLATFORM_ADMIN_EMAILS", "ops@example.com");
    mocks.selectResults.push(
      [
        {
          id: PRACTICE_ID,
          name: "Westside Vet",
          tier: "cloud",
          billingStatus: "active",
          trialEndsAt: new Date("2026-07-01T02:00:00.000Z"),
          timezone: "America/Los_Angeles",
          country: "US",
          createdAt: new Date("2026-06-01T02:00:00.000Z"),
          settings: {
            analyticsExcluded: true,
            acquisition: { source: "homepage_hero", campaign: "summer_launch" },
            onboardingState: {
              onboardingIntent: "alongside",
              journeyStepId: "data",
              journeyDismissed: true,
              setupHelpRequestedAt: "2026-06-15T12:00:00.000Z",
            },
          },
        },
      ],
      [{ practiceId: PRACTICE_ID, c: 3 }],
      [{ practiceId: PRACTICE_ID, c: 25 }],
      [{ practiceId: PRACTICE_ID, c: 40 }],
      [{ practiceId: PRACTICE_ID, c: 2 }],
      [
        {
          practiceId: PRACTICE_ID,
          name: "Clinic Owner",
          email: "owner@westside.example",
          emailVerifiedAt: new Date("2026-06-01T03:00:00.000Z"),
          createdAt: new Date("2026-06-01T02:00:00.000Z"),
        },
      ]
    );

    const result = await caller().overview();

    expect(result.practices[0]).toMatchObject({
      id: PRACTICE_ID,
      timezone: "America/Los_Angeles",
      userCount: 3,
      locationCount: 2,
      clientCount: 25,
      patientCount: 40,
      adminName: "Clinic Owner",
      adminEmail: "owner@westside.example",
      adminEmailVerifiedAt: new Date("2026-06-01T03:00:00.000Z"),
      acquisitionSource: "homepage_hero · summer_launch",
      onboardingIntent: "Alongside current PIMS",
      analyticsExcluded: true,
      setupStage: "Paused at Data import",
      setupHelpRequestedAt: "2026-06-15T12:00:00.000Z",
    });
    expect(mocks.withSystem).toHaveBeenCalledWith(
      mocks.db,
      expect.any(Function)
    );
  });

  it("uses the first admin as the practice activation contact", async () => {
    vi.stubEnv("PLATFORM_ADMIN_EMAILS", "ops@example.com");
    mocks.selectResults.push(
      [
        {
          id: PRACTICE_ID,
          name: "Westside Vet",
          tier: "free",
          billingStatus: "trialing",
          trialEndsAt: null,
          timezone: "UTC",
          country: "US",
          createdAt: new Date("2026-06-01T02:00:00.000Z"),
          settings: {},
        },
      ],
      [{ practiceId: PRACTICE_ID, c: 2 }],
      [],
      [],
      [],
      [
        {
          practiceId: PRACTICE_ID,
          name: "First Admin",
          email: "first@example.com",
          emailVerifiedAt: null,
          createdAt: new Date("2026-06-01T02:00:00.000Z"),
        },
        {
          practiceId: PRACTICE_ID,
          name: "Second Admin",
          email: "second@example.com",
          emailVerifiedAt: new Date("2026-06-02T02:00:00.000Z"),
          createdAt: new Date("2026-06-02T02:00:00.000Z"),
        },
      ]
    );

    const result = await caller().overview();

    expect(result.practices[0]).toMatchObject({
      adminName: "First Admin",
      adminEmail: "first@example.com",
      adminEmailVerifiedAt: null,
    });
  });
});
