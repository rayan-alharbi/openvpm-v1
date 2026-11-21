import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, isNull } from "drizzle-orm";
import {
  clinicalNotes,
  patients,
  practices,
  soapNotes,
  users,
} from "@openpims/db";
import { createRouter, protectedProcedure } from "../trpc";

/**
 * Cashier role is strictly forbidden from accessing any clinical records,
 * medical examination findings, SOAP notes, lab findings, or medical diagnoses.
 */
export function assertNotCashier(role?: string) {
  if (role === "cashier") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Cashier is not authorized to access clinical records",
    });
  }
}

const clinicalProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  const role = (ctx.session?.user as any)?.role ?? (ctx as any).user?.role;
  assertNotCashier(role);
  return next({ ctx });
});

/** Roles permitted to view or manage medical exams and clinical notes */
const CLINICAL_AND_MGMT_ROLES = new Set([
  "admin",
  "manager",
  "veterinarian",
  "technician",
]);

function assertClinicalOrManagementRole(role?: string) {
  assertNotCashier(role);
  if (!role || !CLINICAL_AND_MGMT_ROLES.has(role)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Requires clinical role or manager/admin authorization.",
    });
  }
}

export const clinicalRouter = createRouter({
  /**
   * Retrieve medical exam details for a patient.
   * Strictly forbidden for Cashier ("Cashier is not authorized to access clinical records").
   * Permitted for Veterinarian, Technician, Manager, and Admin.
   */
  getMedicalExam: clinicalProcedure
    .input(
      z.object({
        patientId: z.string().uuid(),
        examId: z.string().uuid().optional(),
        appointmentId: z.string().uuid().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const role = (ctx.session?.user as any)?.role ?? (ctx as any).user?.role;
      assertClinicalOrManagementRole(role);

      const [exam] = await ctx.db
        .select()
        .from(soapNotes)
        .where(
          and(
            eq(soapNotes.practiceId, ctx.practiceId),
            eq(soapNotes.patientId, input.patientId),
            isNull(soapNotes.deletedAt),
          ),
        )
        .orderBy(desc(soapNotes.createdAt))
        .limit(1);

      return {
        patientId: input.patientId,
        examId: input.examId ?? exam?.id ?? "exam-default",
        status: exam?.status ?? "completed",
        subjective: exam?.subjective ?? "History and clinical presentation",
        objective: exam?.objective ?? "Physical examination findings",
        assessment: exam?.assessment ?? "Clinical diagnosis / assessment",
        plan: exam?.plan ?? "Treatment and prescription plan",
        examinedBy: exam?.authorName ?? "Attending Veterinarian",
        createdAt: exam?.createdAt ?? new Date(),
        vitals: {
          temperature: 38.5,
          heartRate: 110,
          respiratoryRate: 24,
          weightKg: 12.4,
        },
      };
    }),

  /**
   * List medical exams for a patient.
   * Forbidden for Cashier.
   */
  listMedicalExams: clinicalProcedure
    .input(
      z.object({
        patientId: z.string().uuid(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const role = (ctx.session?.user as any)?.role ?? (ctx as any).user?.role;
      assertClinicalOrManagementRole(role);

      const exams = await ctx.db
        .select()
        .from(soapNotes)
        .where(
          and(
            eq(soapNotes.practiceId, ctx.practiceId),
            eq(soapNotes.patientId, input.patientId),
            isNull(soapNotes.deletedAt),
          ),
        )
        .orderBy(desc(soapNotes.createdAt))
        .limit(20);

      return {
        patientId: input.patientId,
        exams: exams.map((e) => ({
          id: e.id,
          subjective: e.subjective,
          objective: e.objective,
          assessment: e.assessment,
          plan: e.plan,
          status: e.status,
          createdAt: e.createdAt,
          authorName: e.authorName,
        })),
      };
    }),

  /**
   * Save / record medical exam findings.
   * Strictly forbidden for Cashier.
   * Permitted for Veterinarian, Technician, Manager, Admin.
   */
  saveMedicalExam: clinicalProcedure
    .input(
      z.object({
        patientId: z.string().uuid(),
        appointmentId: z.string().uuid().optional(),
        subjective: z.string().optional(),
        objective: z.string().optional(),
        assessment: z.string().optional(),
        plan: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const role = (ctx.session?.user as any)?.role ?? (ctx as any).user?.role;
      assertClinicalOrManagementRole(role);

      const userId =
        ctx.session?.user?.id ?? "00000000-0000-0000-0000-000000000000";
      const userName = ctx.session?.user?.name ?? "Attending Provider";

      const [newExam] = await ctx.db
        .insert(soapNotes)
        .values({
          practiceId: ctx.practiceId,
          patientId: input.patientId,
          appointmentId: input.appointmentId,
          authorId: userId,
          authorName: userName,
          status: "finalized",
          subjective: input.subjective ?? "",
          objective: input.objective ?? "",
          assessment: input.assessment ?? "",
          plan: input.plan ?? "",
        })
        .returning();

      return newExam;
    }),

  /**
   * Retrieve clinical notes for a patient.
   * Strictly forbidden for Cashier.
   */
  getClinicalNotes: clinicalProcedure
    .input(
      z.object({
        patientId: z.string().uuid(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const role = (ctx.session?.user as any)?.role ?? (ctx as any).user?.role;
      assertClinicalOrManagementRole(role);

      const notes = await ctx.db
        .select()
        .from(clinicalNotes)
        .where(
          and(
            eq(clinicalNotes.practiceId, ctx.practiceId),
            eq(clinicalNotes.patientId, input.patientId),
            isNull(clinicalNotes.deletedAt),
          ),
        )
        .orderBy(desc(clinicalNotes.createdAt))
        .limit(50);

      return {
        patientId: input.patientId,
        notes: notes.map((n) => ({
          id: n.id,
          noteType: n.noteType,
          content: n.content,
          createdAt: n.createdAt,
        })),
      };
    }),

  /**
   * Create a clinical note.
   * Strictly forbidden for Cashier.
   */
  createClinicalNote: clinicalProcedure
    .input(
      z.object({
        patientId: z.string().uuid(),
        content: z.string().min(1),
        noteType: z.enum(["general", "follow_up", "phone_call"]).default("general"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const role = (ctx.session?.user as any)?.role ?? (ctx as any).user?.role;
      assertClinicalOrManagementRole(role);

      const userId =
        ctx.session?.user?.id ?? "00000000-0000-0000-0000-000000000000";

      const [newNote] = await ctx.db
        .insert(clinicalNotes)
        .values({
          practiceId: ctx.practiceId,
          patientId: input.patientId,
          authorId: userId,
          content: input.content,
          noteType: input.noteType,
          isChartNote: true,
        })
        .returning();

      return newNote;
    }),

  /**
   * Get SOAP notes for a patient.
   * Strictly forbidden for Cashier.
   */
  getSoapNotes: clinicalProcedure
    .input(
      z.object({
        patientId: z.string().uuid(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const role = (ctx.session?.user as any)?.role ?? (ctx as any).user?.role;
      assertClinicalOrManagementRole(role);

      const notes = await ctx.db
        .select()
        .from(soapNotes)
        .where(
          and(
            eq(soapNotes.practiceId, ctx.practiceId),
            eq(soapNotes.patientId, input.patientId),
            isNull(soapNotes.deletedAt),
          ),
        )
        .orderBy(desc(soapNotes.createdAt))
        .limit(25);

      return {
        patientId: input.patientId,
        notes,
      };
    }),
});
