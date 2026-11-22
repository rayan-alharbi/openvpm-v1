import { describe, it, expect } from "vitest";
import {
  canImportLabAttachment,
  assertCanImportLabAttachment,
  canApproveLabAttachment,
  assertCanApproveLabAttachment,
  validateFileForLabAttachment,
  LabAttachmentSecurityError,
  type FileRecord,
} from "../attachment-security";

describe("attachment-security: Role Separation & Access Control", () => {
  it("allows technicians, front desk, vets, and admins to import/attach lab files", () => {
    expect(canImportLabAttachment("technician")).toBe(true);
    expect(canImportLabAttachment("front_desk")).toBe(true);
    expect(canImportLabAttachment("receptionist")).toBe(true);
    expect(canImportLabAttachment("lab_tech")).toBe(true);
    expect(canImportLabAttachment("veterinarian")).toBe(true);
    expect(canImportLabAttachment("admin")).toBe(true);

    expect(() => assertCanImportLabAttachment("technician")).not.toThrow();
    expect(() => assertCanImportLabAttachment("lab_tech")).not.toThrow();
  });

  it("denies viewers and unauthorized roles from importing lab files", () => {
    expect(canImportLabAttachment("viewer")).toBe(false);
    expect(canImportLabAttachment("guest")).toBe(false);

    expect(() => assertCanImportLabAttachment("viewer")).toThrowError(
      LabAttachmentSecurityError
    );
  });

  it("allows ONLY veterinarians and admins (or isVeterinarian=true) to approve attachments", () => {
    expect(canApproveLabAttachment({ role: "admin" })).toBe(true);
    expect(canApproveLabAttachment({ role: "veterinarian" })).toBe(true);
    expect(
      canApproveLabAttachment({ role: "front_desk", isVeterinarian: true })
    ).toBe(true);

    expect(() =>
      assertCanApproveLabAttachment({ role: "veterinarian" })
    ).not.toThrow();
  });

  it("strictly denies technicians, front desk staff, and viewers from approving attachments", () => {
    expect(canApproveLabAttachment({ role: "technician" })).toBe(false);
    expect(canApproveLabAttachment({ role: "front_desk" })).toBe(false);
    expect(canApproveLabAttachment({ role: "viewer" })).toBe(false);

    expect(() =>
      assertCanApproveLabAttachment({ role: "technician" })
    ).toThrowError(LabAttachmentSecurityError);

    try {
      assertCanApproveLabAttachment({ role: "technician" });
    } catch (err: any) {
      expect(err.code).toBe("FORBIDDEN");
      expect(err.message).toContain("requires role 'veterinarian' or 'admin'");
    }
  });
});

describe("attachment-security: Scoped File Validation", () => {
  const validFile: FileRecord = {
    id: "file-001",
    practiceId: "practice-riyadh-1",
    uploadedBy: "user-tech-1",
    fileName: "cbc_analysis_results.pdf",
    fileKey: "practices/practice-riyadh-1/lab-results/cbc_analysis_results.pdf",
    fileUrl: "https://storage.example.com/cbc.pdf",
    mimeType: "application/pdf",
    fileSizeBytes: 204800,
    storageStatus: "available",
    category: "lab-results",
    title: "CBC Full Blood Panel",
    deletedAt: null,
  };

  it("passes validation for valid PDF lab report within practice", () => {
    expect(() =>
      validateFileForLabAttachment(validFile, "practice-riyadh-1")
    ).not.toThrow();
  });

  it("rejects cross-tenant files (different practiceId)", () => {
    expect(() =>
      validateFileForLabAttachment(validFile, "practice-jeddah-2")
    ).toThrowError(LabAttachmentSecurityError);

    try {
      validateFileForLabAttachment(validFile, "practice-jeddah-2");
    } catch (err: any) {
      expect(err.code).toBe("FORBIDDEN");
      expect(err.message).toContain("Cross-tenant access prohibited");
    }
  });

  it("rejects files not categorized as lab-results", () => {
    const consentFile: FileRecord = {
      ...validFile,
      category: "consent-forms",
    };

    expect(() =>
      validateFileForLabAttachment(consentFile, "practice-riyadh-1")
    ).toThrowError(LabAttachmentSecurityError);

    try {
      validateFileForLabAttachment(consentFile, "practice-riyadh-1");
    } catch (err: any) {
      expect(err.code).toBe("BAD_REQUEST");
      expect(err.message).toContain("Invalid file category");
    }
  });

  it("rejects files whose storage status is not available", () => {
    const pendingFile: FileRecord = {
      ...validFile,
      storageStatus: "pending_upload",
    };

    expect(() =>
      validateFileForLabAttachment(pendingFile, "practice-riyadh-1")
    ).toThrowError(LabAttachmentSecurityError);

    try {
      validateFileForLabAttachment(pendingFile, "practice-riyadh-1");
    } catch (err: any) {
      expect(err.code).toBe("PRECONDITION_FAILED");
      expect(err.message).toContain("File storage status is 'pending_upload'");
    }
  });

  it("rejects non-PDF mime types (images, executables, word docs)", () => {
    const imageFile: FileRecord = {
      ...validFile,
      mimeType: "image/jpeg",
      fileName: "sample_photo.jpg",
    };

    expect(() =>
      validateFileForLabAttachment(imageFile, "practice-riyadh-1")
    ).toThrowError(LabAttachmentSecurityError);

    try {
      validateFileForLabAttachment(imageFile, "practice-riyadh-1");
    } catch (err: any) {
      expect(err.code).toBe("BAD_REQUEST");
      expect(err.message).toContain("Only PDF attachments (application/pdf) are permitted");
    }
  });

  it("rejects files without .pdf extension", () => {
    const invalidExtFile: FileRecord = {
      ...validFile,
      fileName: "results.bin",
    };

    expect(() =>
      validateFileForLabAttachment(invalidExtFile, "practice-riyadh-1")
    ).toThrowError(LabAttachmentSecurityError);
  });

  it("rejects deleted files", () => {
    const deletedFile: FileRecord = {
      ...validFile,
      deletedAt: new Date(),
    };

    expect(() =>
      validateFileForLabAttachment(deletedFile, "practice-riyadh-1")
    ).toThrowError(LabAttachmentSecurityError);

    try {
      validateFileForLabAttachment(deletedFile, "practice-riyadh-1");
    } catch (err: any) {
      expect(err.code).toBe("NOT_FOUND");
      expect(err.message).toContain("File has been deleted");
    }
  });
});
