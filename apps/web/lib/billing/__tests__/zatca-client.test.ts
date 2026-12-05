import { describe, expect, it } from "vitest";
import {
  ZatcaAuthError,
  ZatcaClient,
  ZatcaDeadlineExceededError,
  ZatcaNetworkError,
  ZatcaProductionGuardError,
  ZatcaRejectionError,
  ZatcaServerError,
  ZatcaTimeoutError,
  assertWithinReportingDeadline,
  extractStatusMatrix,
  isTransientZatcaError,
  verifyReportingDeadline,
  ZATCA_SANDBOX_TEST_VAT,
  type ZatcaClearanceResponse,
  type ZatcaReportingResponse,
} from "../zatca-client";

describe("ZatcaClient - Saudi ZATCA Phase 2 Fatoora Client", () => {
  // ==========================================================================
  // 1. Local Mock Behavior (Clearance & Reporting)
  // ==========================================================================
  describe("Local Mock Engine", () => {
    it("should clear standard invoice successfully in local mode", async () => {
      const client = new ZatcaClient({
        environment: "local",
        csid: "mock-csid",
        secret: "mock-secret",
      });

      const response = await client.clearInvoice({
        invoiceHash: "valid-sha256-hash-sample",
        uuid: "c3d1b702-8c76-47b7-b088-72605eb8035f",
        invoiceBase64: Buffer.from("<Invoice>Standard B2B</Invoice>").toString("base64"),
      });

      expect(response.clearanceStatus).toBe("CLEARED");
      expect(response.clearedInvoice).toBeTruthy();
      expect(response.validationResults.errorMessages).toHaveLength(0);
      expect(response.validationResults.infoMessages.length).toBeGreaterThan(0);
      expect(response.validationResults.infoMessages[0]?.status).toBe("PASS");

      const matrix = extractStatusMatrix(response);
      expect(matrix.isSuccess).toBe(true);
      expect(matrix.hasErrors).toBe(false);
      expect(matrix.clearanceStatus).toBe("CLEARED");
    });

    it("should handle clearance with warnings in local mode", async () => {
      const client = new ZatcaClient({
        environment: "local",
        csid: "mock-csid",
        secret: "mock-secret",
      });

      const warnInvoice = Buffer.from("<Invoice>WARN: Item code advisory</Invoice>").toString("base64");
      const response = await client.clearInvoice({
        invoiceHash: "valid-hash",
        uuid: "c3d1b702-8c76-47b7-b088-72605eb8035f",
        invoiceBase64: warnInvoice,
      });

      expect(response.clearanceStatus).toBe("CLEARED");
      expect(response.validationResults.warningMessages.length).toBeGreaterThan(0);
      expect(response.validationResults.errorMessages).toHaveLength(0);

      const matrix = extractStatusMatrix(response);
      expect(matrix.isSuccess).toBe(true);
      expect(matrix.hasWarnings).toBe(true);
      expect(matrix.warnings[0]).toContain("BR-KSA-EN16931-01");
    });

    it("should return NOT_CLEARED on clearance failure / rejection in local mode", async () => {
      const client = new ZatcaClient({
        environment: "local",
        csid: "mock-csid",
        secret: "mock-secret",
      });

      const rejectInvoice = Buffer.from("<Invoice>REJECT: Invalid hash calculation</Invoice>").toString("base64");
      const response = await client.clearInvoice({
        invoiceHash: "fail-hash",
        uuid: "c3d1b702-8c76-47b7-b088-72605eb8035f",
        invoiceBase64: rejectInvoice,
      });

      expect(response.clearanceStatus).toBe("NOT_CLEARED");
      expect(response.validationResults.errorMessages.length).toBeGreaterThan(0);
      expect(response.validationResults.errorMessages[0]?.code).toBe("BR-KSA-04");

      const matrix = extractStatusMatrix(response);
      expect(matrix.isSuccess).toBe(false);
      expect(matrix.hasErrors).toBe(true);
      expect(matrix.errors[0]).toContain("[BR-KSA-04]");
    });

    it("should report simplified invoice successfully in local mode", async () => {
      const client = new ZatcaClient({
        environment: "local",
        csid: "mock-csid",
        secret: "mock-secret",
      });

      const response = await client.reportInvoice({
        invoiceHash: "valid-sha256-hash",
        uuid: "8a4b6c33-4f2e-4b2d-986b-9c7f66c0d6ee",
        invoiceBase64: Buffer.from("<Invoice>Simplified B2C</Invoice>").toString("base64"),
        issueDate: new Date().toISOString(),
      });

      expect(response.reportingStatus).toBe("REPORTED");
      expect(response.validationResults.errorMessages).toHaveLength(0);
      expect(response.validationResults.infoMessages.length).toBeGreaterThan(0);
      expect(response.deadlineCheck?.isExpired).toBe(false);

      const matrix = extractStatusMatrix(response);
      expect(matrix.isSuccess).toBe(true);
      expect(matrix.reportingStatus).toBe("REPORTED");
    });

    it("should return NOT_REPORTED on simplified invoice rejection in local mode", async () => {
      const client = new ZatcaClient({
        environment: "local",
        csid: "mock-csid",
        secret: "mock-secret",
      });

      const rejectInvoice = Buffer.from("<Invoice>REJECT: Invalid B2C format</Invoice>").toString("base64");
      const response = await client.reportInvoice({
        invoiceHash: "fail-hash",
        uuid: "8a4b6c33-4f2e-4b2d-986b-9c7f66c0d6ee",
        invoiceBase64: rejectInvoice,
      });

      expect(response.reportingStatus).toBe("NOT_REPORTED");
      expect(response.validationResults.errorMessages.length).toBeGreaterThan(0);
      expect(response.validationResults.errorMessages[0]?.code).toBe("BR-KSA-31");

      const matrix = extractStatusMatrix(response);
      expect(matrix.isSuccess).toBe(false);
      expect(matrix.hasErrors).toBe(true);
    });

    it("should support compliance onboarding flow in local mode", async () => {
      const client = new ZatcaClient({
        environment: "local",
      });

      // 1. Issue Compliance CSID
      const complianceCsid = await client.issueComplianceCsid("123456", "mock-csr-pem-content");
      expect(complianceCsid.dispositionFlag).toBe("ISSUED");
      expect(complianceCsid.binarySecurityToken).toBeTruthy();
      expect(complianceCsid.secret).toBeTruthy();

      // Configure client with compliance credentials
      client.setCredentials({
        csid: complianceCsid.binarySecurityToken,
        secret: complianceCsid.secret,
      });

      // 2. Verify Compliance Invoice
      const compInvoiceRes = await client.verifyComplianceInvoice({
        invoiceHash: "sample-hash",
        uuid: "8a4b6c33-4f2e-4b2d-986b-9c7f66c0d6ee",
        invoice: Buffer.from("<Invoice>Compliance Test</Invoice>").toString("base64"),
      });
      expect(compInvoiceRes.status).toBe("PASS");
      expect(compInvoiceRes.validationResults.errorMessages).toHaveLength(0);

      // 3. Issue Production CSID
      const prodCsid = await client.issueProductionCsid(complianceCsid.requestID);
      expect(prodCsid.dispositionFlag).toBe("ISSUED");
      expect(prodCsid.binarySecurityToken).toBeTruthy();
      expect(prodCsid.secret).toBeTruthy();

      // 4. Renew Production CSID
      client.setCredentials({
        csid: prodCsid.binarySecurityToken,
        secret: prodCsid.secret,
      });
      const renewedCsid = await client.renewProductionCsid("654321", "mock-renew-csr");
      expect(renewedCsid.dispositionFlag).toBe("ISSUED");
      expect(renewedCsid.binarySecurityToken).toBeTruthy();
    });

    it("should handle compliance onboarding failure modes on invalid OTP or request ID", async () => {
      const client = new ZatcaClient({ environment: "local" });

      // Bad OTP on compliance CSID
      await expect(
        client.issueComplianceCsid("000000", "some-csr")
      ).rejects.toThrow(ZatcaRejectionError);

      await expect(
        client.issueComplianceCsid("fail-otp", "some-csr")
      ).rejects.toThrow(ZatcaRejectionError);

      // Bad compliance request ID on production CSID
      client.setCredentials({ csid: "comp-csid", secret: "comp-secret" });
      await expect(
        client.issueProductionCsid("invalid")
      ).rejects.toThrow(ZatcaRejectionError);

      // Bad OTP on renewal
      await expect(
        client.renewProductionCsid("000000", "some-csr")
      ).rejects.toThrow(ZatcaRejectionError);

      // Compliance invoice check with failing sample
      const failComp = await client.verifyComplianceInvoice({
        invoiceHash: "invalid-hash",
        uuid: "uuid-1",
        invoice: "FAIL_COMPLIANCE",
      });
      expect(failComp.status).toBe("ERROR");
      expect(failComp.validationResults.errorMessages.length).toBeGreaterThan(0);
    });

    it("should allow custom mock response overrides", async () => {
      const customClearance: Partial<ZatcaClearanceResponse> = {
        clearanceStatus: "CLEARED",
        clearedInvoice: "CUSTOM_STAMPED_XML",
        validationResults: {
          infoMessages: [{ code: "CUSTOM", message: "Custom clearance injected", status: "PASS" }],
          warningMessages: [],
          errorMessages: [],
        },
      };

      const client = new ZatcaClient({
        environment: "local",
        csid: "mock-csid",
        secret: "mock-secret",
        mockConfig: {
          customClearanceResponse: customClearance,
        },
      });

      const response = await client.clearInvoice({
        invoiceHash: "any-hash",
        uuid: "any-uuid",
        invoiceBase64: "aW52b2ljZQ==",
      });

      expect(response.clearedInvoice).toBe("CUSTOM_STAMPED_XML");
      expect(response.validationResults.infoMessages[0]?.code).toBe("CUSTOM");
    });
  });

  // ==========================================================================
  // 2. Production Guard against Misuse
  // ==========================================================================
  describe("Production Guard", () => {
    // A realistic, high-entropy production X.509 base64 certificate (> 100 chars, no test words)
    const VALID_PROD_CSID = Buffer.from(
      "MIIE7DCCAtSgAwIBAgIUQWxpdmVQcm9kQ2VydGlmaWNhdGVTZXJpYWxObzAwMDAwMDAx" +
        "MA0GCSqGSIb3DQEBCwUAMDQxMjAwBgNVBAMTKUFMRVgtU0FVTkRFUlMtR1ctRkFUT09S" +
        "QS1QUk9EVUNUSU9OLUNBLTAxMB4XDTI2MTExOTAwMDAwMFoXDTI3MTExOTAwMDAwMFow" +
        "GjEYMBYGA1UEAxMPRUdTLVJJWUFESC0wMTAxMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A"
    ).toString("base64");

    const VALID_PROD_SECRET = "K7w8Q2mP9vL4xZ1nR3jT6uY0sB5eA8dC9fG1hJ=";
    const VALID_PROD_VAT = "310123456700003";

    it("should reject production client initialization if VAT number is missing", () => {
      expect(() => {
        new ZatcaClient({
          environment: "production",
          csid: VALID_PROD_CSID,
          secret: VALID_PROD_SECRET,
        });
      }).toThrow(ZatcaProductionGuardError);
    });

    it("should reject production initialization with known sandbox test VAT", () => {
      expect(() => {
        new ZatcaClient({
          environment: "production",
          vatNumber: ZATCA_SANDBOX_TEST_VAT,
          csid: VALID_PROD_CSID,
          secret: VALID_PROD_SECRET,
        });
      }).toThrowError(/known simulation\/sandbox test VAT/);
    });

    it("should reject production initialization with invalid or dummy VAT format", () => {
      const invalidVats = [
        "123456789012345", // Doesn't start/end with 3
        "300000000000003", // Known dummy repetitive VAT
        "311111111111113",
        "3001234", // Too short
        "3001234567890123456", // Too long
      ];

      for (const vat of invalidVats) {
        expect(() => {
          new ZatcaClient({
            environment: "production",
            vatNumber: vat,
            csid: VALID_PROD_CSID,
            secret: VALID_PROD_SECRET,
          });
        }).toThrow(ZatcaProductionGuardError);
      }
    });

    it("should reject production initialization with mock or test CSID certificate", () => {
      const mockCsids = [
        "mock-csid",
        "test-csid-certificate",
        "MOCK_PRODUCTION_CERTIFICATE_12345",
        "DUMMY_SANDBOX_CERTIFICATE_ABC",
        "ZATCA-Code-Signing-Test-CA",
        Buffer.from("ZATCA Simulation CA Root Cert").toString("base64"),
      ];

      for (const csid of mockCsids) {
        expect(() => {
          new ZatcaClient({
            environment: "production",
            vatNumber: VALID_PROD_VAT,
            csid,
            secret: VALID_PROD_SECRET,
          });
        }).toThrow(ZatcaProductionGuardError);
      }
    });

    it("should reject production initialization with mock, dummy, or weak secret", () => {
      const weakSecrets = [
        "mock-secret",
        "test-secret",
        "123456",
        "password",
        "changeme",
        "short",
      ];

      for (const secret of weakSecrets) {
        expect(() => {
          new ZatcaClient({
            environment: "production",
            vatNumber: VALID_PROD_VAT,
            csid: VALID_PROD_CSID,
            secret,
          });
        }).toThrow(ZatcaProductionGuardError);
      }
    });

    it("should block sandbox OTP '123456' in production issueComplianceCsid", async () => {
      const client = new ZatcaClient({
        environment: "production",
        vatNumber: VALID_PROD_VAT,
      });

      const validCsr = "-----BEGIN CERTIFICATE REQUEST-----\n" +
        "MIICijCCAXICAQAwRTELMAkGA1UEBhMCU0ExEDAOBgNVBAoTB0NMSU5JQzExDzANBgNV\n" +
        "BAsTBkJSTjAxMRUwEwYDVQQDEwxFR1MtMTAwMDI5ODIwWTATBgcqhkjOPQIBBggqhkjO\n" +
        "PQMBBwNCAAR...\n-----END CERTIFICATE REQUEST-----";

      await expect(
        client.issueComplianceCsid("123456", validCsr)
      ).rejects.toThrow(ZatcaProductionGuardError);

      await expect(
        client.issueComplianceCsid("000000", validCsr)
      ).rejects.toThrow(ZatcaProductionGuardError);
    });

    it("should block mock CSR in production onboarding", async () => {
      const client = new ZatcaClient({
        environment: "production",
        vatNumber: VALID_PROD_VAT,
      });

      await expect(
        client.issueComplianceCsid("948215", "mock-csr-string")
      ).rejects.toThrow(ZatcaProductionGuardError);
    });

    it("should block mock invoice XML in production clearance & reporting", async () => {
      const client = new ZatcaClient({
        environment: "production",
        vatNumber: VALID_PROD_VAT,
        csid: VALID_PROD_CSID,
        secret: VALID_PROD_SECRET,
      });

      await expect(
        client.clearInvoice({
          invoiceHash: "hash-1",
          uuid: "c3d1b702-8c76-47b7-b088-72605eb8035f",
          invoiceBase64: "mock-xml-data",
        })
      ).rejects.toThrow(ZatcaProductionGuardError);

      await expect(
        client.reportInvoice({
          invoiceHash: "hash-1",
          uuid: "c3d1b702-8c76-47b7-b088-72605eb8035f",
          invoiceBase64: "dummy-test-invoice",
        })
      ).rejects.toThrow(ZatcaProductionGuardError);
    });

    it("should allow client initialization with valid production credentials", () => {
      const client = new ZatcaClient({
        environment: "production",
        vatNumber: VALID_PROD_VAT,
        csid: VALID_PROD_CSID,
        secret: VALID_PROD_SECRET,
      });

      expect(client.environment).toBe("production");
      expect(client.baseUrl).toBe("https://gw-fatoora.zatca.gov.sa/e-invoicing/core");
    });
  });

  // ==========================================================================
  // 3. Resilience, Error Categorization & Retryability
  // ==========================================================================
  describe("Resilience & Error Categorization", () => {
    it("should categorize network failure as ZatcaNetworkError (transient)", async () => {
      const client = new ZatcaClient({
        environment: "local",
        mockConfig: { simulateNetworkError: true },
      });

      try {
        await client.clearInvoice({
          invoiceHash: "any",
          uuid: "any",
          invoiceBase64: "base64",
        });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(ZatcaNetworkError);
        expect((err as ZatcaNetworkError).isTransient).toBe(true);
        expect(isTransientZatcaError(err)).toBe(true);
      }
    });

    it("should categorize timeout as ZatcaTimeoutError (transient, 408)", async () => {
      const client = new ZatcaClient({
        environment: "local",
        mockConfig: { simulateTimeout: true },
      });

      try {
        await client.reportInvoice({
          invoiceHash: "any",
          uuid: "any",
          invoiceBase64: "base64",
        });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(ZatcaTimeoutError);
        const timeoutErr = err as ZatcaTimeoutError;
        expect(timeoutErr.isTransient).toBe(true);
        expect(timeoutErr.statusCode).toBe(408);
        expect(isTransientZatcaError(err)).toBe(true);
      }
    });

    it("should categorize 5xx server errors as ZatcaServerError (transient)", async () => {
      const statusCodes = [500, 502, 503, 504];

      for (const status of statusCodes) {
        const client = new ZatcaClient({
          environment: "local",
          mockConfig: { simulateServerError: status },
        });

        try {
          await client.clearInvoice({
            invoiceHash: "any",
            uuid: "any",
            invoiceBase64: "base64",
          });
          expect.unreachable("Should have thrown");
        } catch (err) {
          expect(err).toBeInstanceOf(ZatcaServerError);
          const serverErr = err as ZatcaServerError;
          expect(serverErr.isTransient).toBe(true);
          expect(serverErr.statusCode).toBe(status);
          expect(isTransientZatcaError(err)).toBe(true);
        }
      }
    });

    it("should categorize 401/403 auth errors as ZatcaAuthError (non-transient)", async () => {
      const client = new ZatcaClient({
        environment: "local",
        mockConfig: { simulateAuthError: true },
      });

      try {
        await client.clearInvoice({
          invoiceHash: "any",
          uuid: "any",
          invoiceBase64: "base64",
        });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(ZatcaAuthError);
        const authErr = err as ZatcaAuthError;
        expect(authErr.isTransient).toBe(false);
        expect(authErr.statusCode).toBe(401);
        expect(isTransientZatcaError(err)).toBe(false);
      }
    });

    it("should categorize 400 schema validation rejection as ZatcaRejectionError (non-transient)", async () => {
      const client = new ZatcaClient({
        environment: "local",
        mockConfig: { simulateRejection: true },
      });

      try {
        await client.clearInvoice({
          invoiceHash: "any",
          uuid: "any",
          invoiceBase64: "base64",
        });
        expect.unreachable("Should have thrown");
      } catch (err) {
        expect(err).toBeInstanceOf(ZatcaRejectionError);
        const rejErr = err as ZatcaRejectionError;
        expect(rejErr.isTransient).toBe(false);
        expect(rejErr.statusCode).toBe(400);
        expect(rejErr.validationResults.errorMessages.length).toBeGreaterThan(0);
        expect(isTransientZatcaError(err)).toBe(false);
      }
    });

    it("treats 429 rate limits and 409 conflicts as transient, 422 rejections as permanent", async () => {
      const respond = (status: number) =>
        new ZatcaClient({
          environment: "simulation",
          csid: "cert",
          secret: "sec",
          fetchFn: (async () =>
            new Response(JSON.stringify({ message: "busy" }), {
              status,
              headers: { "Content-Type": "application/json" },
            })) as unknown as typeof fetch,
        }).clearInvoice({ invoiceHash: "h", uuid: "u", invoiceBase64: "aW52b2ljZQ==" });

      for (const status of [429, 409]) {
        const err = await respond(status).catch((e) => e);
        expect(err.statusCode, String(status)).toBe(status);
        expect(isTransientZatcaError(err), String(status)).toBe(true);
      }
      const rejected = await respond(422).catch((e) => e);
      expect(rejected).toBeInstanceOf(ZatcaRejectionError);
      expect(isTransientZatcaError(rejected)).toBe(false);
    });

    it("should correctly handle real HTTP transport failure via injected fetchFn", async () => {
      // Mock fetch that returns HTTP 503 Service Unavailable
      const mockFetch503 = async () =>
        new Response(JSON.stringify({ error: "ZATCA Gateway Maintenance" }), {
          status: 503,
          statusText: "Service Unavailable",
          headers: { "Content-Type": "application/json" },
        });

      const client = new ZatcaClient({
        environment: "simulation",
        csid: "cert",
        secret: "sec",
        fetchFn: mockFetch503 as unknown as typeof fetch,
      });

      await expect(
        client.clearInvoice({
          invoiceHash: "h",
          uuid: "u",
          invoiceBase64: "aW52b2ljZQ==",
        })
      ).rejects.toThrow(ZatcaServerError);

      // Mock fetch that throws network connection error
      const mockFetchNetworkFail = async () => {
        throw new TypeError("fetch failed: connect ECONNREFUSED 10.0.0.1:443");
      };

      const networkClient = new ZatcaClient({
        environment: "simulation",
        csid: "cert",
        secret: "sec",
        fetchFn: mockFetchNetworkFail as unknown as typeof fetch,
      });

      await expect(
        networkClient.clearInvoice({
          invoiceHash: "h",
          uuid: "u",
          invoiceBase64: "aW52b2ljZQ==",
        })
      ).rejects.toThrow(ZatcaNetworkError);
    });

    it("should correctly parse HTTP 400 rejection from ZATCA gateway with validation results", async () => {
      const zatcaErrorPayload = {
        validationResults: {
          infoMessages: [],
          warningMessages: [],
          errorMessages: [
            {
              type: "ERROR",
              code: "BR-KSA-EN16931-08",
              category: "BUSINESS_RULES",
              message: "VAT category tax amount must equal sum of item taxes.",
              status: "ERROR",
            },
          ],
        },
        clearanceStatus: "NOT_CLEARED",
      };

      const mockFetch400 = async () =>
        new Response(JSON.stringify(zatcaErrorPayload), {
          status: 400,
          statusText: "Bad Request",
          headers: { "Content-Type": "application/json" },
        });

      const client = new ZatcaClient({
        environment: "simulation",
        csid: "cert",
        secret: "sec",
        fetchFn: mockFetch400 as unknown as typeof fetch,
      });

      try {
        await client.clearInvoice({
          invoiceHash: "h",
          uuid: "u",
          invoiceBase64: "aW52b2ljZQ==",
        });
        expect.unreachable("Should have thrown ZatcaRejectionError");
      } catch (err) {
        expect(err).toBeInstanceOf(ZatcaRejectionError);
        const rejErr = err as ZatcaRejectionError;
        expect(rejErr.statusCode).toBe(400);
        expect(rejErr.validationResults.errorMessages[0]?.code).toBe("BR-KSA-EN16931-08");
        expect(rejErr.clearanceStatus).toBe("NOT_CLEARED");

        const matrix = extractStatusMatrix(rejErr);
        expect(matrix.isSuccess).toBe(false);
        expect(matrix.hasErrors).toBe(true);
        expect(matrix.errors[0]).toContain("[BR-KSA-EN16931-08]");
      }
    });
  });

  // ==========================================================================
  // 4. Reporting 24-hour Deadline Enforcement Helper
  // ==========================================================================
  describe("Reporting 24-Hour Deadline Verification Helper", () => {
    it("should accurately verify invoices within the 24-hour deadline", () => {
      const now = new Date("2026-11-21T12:00:00Z");

      // 1 hour ago
      const issued1HourAgo = new Date("2026-11-21T11:00:00Z");
      const check1 = verifyReportingDeadline(issued1HourAgo, now);
      expect(check1.isExpired).toBe(false);
      expect(check1.elapsedHours).toBeCloseTo(1, 1);
      expect(check1.remainingHours).toBeCloseTo(23, 1);
      expect(() => assertWithinReportingDeadline(issued1HourAgo, now)).not.toThrow();

      // 23.5 hours ago (still compliant)
      const issued23HoursAgo = new Date("2026-11-20T12:30:00Z");
      const check2 = verifyReportingDeadline(issued23HoursAgo, now);
      expect(check2.isExpired).toBe(false);
      expect(check2.elapsedHours).toBeCloseTo(23.5, 1);
      expect(check2.remainingHours).toBeCloseTo(0.5, 1);
      expect(() => assertWithinReportingDeadline(issued23HoursAgo, now)).not.toThrow();
    });

    it("should detect expired invoices past 24 hours and throw ZatcaDeadlineExceededError", () => {
      const now = new Date("2026-11-21T12:00:00Z");

      // 24.5 hours ago (expired!)
      const issued24HoursAgo = new Date("2026-11-20T11:30:00Z");
      const check = verifyReportingDeadline(issued24HoursAgo, now);
      expect(check.isExpired).toBe(true);
      expect(check.elapsedHours).toBeCloseTo(24.5, 1);
      expect(check.remainingHours).toBe(0);

      expect(() => assertWithinReportingDeadline(issued24HoursAgo, now)).toThrow(
        ZatcaDeadlineExceededError
      );
    });

    it("should throw error if invalid date string is provided to verifyReportingDeadline", () => {
      expect(() => verifyReportingDeadline("invalid-date-string")).toThrowError(
        /Invalid issueDate/
      );
    });

    it("should enforce deadline in reportInvoice when enforceDeadline is true", async () => {
      const client = new ZatcaClient({
        environment: "local",
        csid: "csid",
        secret: "secret",
      });

      const expiredDate = new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString(); // 30 hours ago

      await expect(
        client.reportInvoice({
          invoiceHash: "hash",
          uuid: "uuid",
          invoiceBase64: "aW52b2ljZQ==",
          issueDate: expiredDate,
          enforceDeadline: true,
        })
      ).rejects.toThrow(ZatcaDeadlineExceededError);
    });

    it("should attach advisory deadline warning when overdue invoice is reported without enforceDeadline", async () => {
      const client = new ZatcaClient({
        environment: "local",
        csid: "csid",
        secret: "secret",
      });

      const expiredDate = new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString(); // 26 hours ago

      const response = await client.reportInvoice({
        invoiceHash: "hash",
        uuid: "uuid",
        invoiceBase64: "aW52b2ljZQ==",
        issueDate: expiredDate,
        enforceDeadline: false,
      });

      expect(response.reportingStatus).toBe("REPORTED");
      expect(response.deadlineCheck?.isExpired).toBe(true);
      expect(response.validationResults.warningMessages.some(w => w.code === "ZATCA_DEADLINE_EXCEEDED")).toBe(true);
    });
  });

  // ==========================================================================
  // 5. Status Matrix Extraction
  // ==========================================================================
  describe("Status Matrix Extraction", () => {
    it("should correctly parse clearance response with warnings", () => {
      const sampleResponse: ZatcaClearanceResponse = {
        clearanceStatus: "CLEARED",
        clearedInvoice: "SIGNED_XML",
        validationResults: {
          infoMessages: [{ code: "INF-01", message: "Schema passed", status: "PASS" }],
          warningMessages: [{ code: "WRN-02", message: "Postal code format warning", status: "WARN" }],
          errorMessages: [],
        },
      };

      const matrix = extractStatusMatrix(sampleResponse);
      expect(matrix.clearanceStatus).toBe("CLEARED");
      expect(matrix.isSuccess).toBe(true);
      expect(matrix.hasWarnings).toBe(true);
      expect(matrix.hasErrors).toBe(false);
      expect(matrix.warnings).toEqual(["[WRN-02] Postal code format warning"]);
      expect(matrix.info).toEqual(["[INF-01] Schema passed"]);
    });

    it("should correctly parse rejection with root level error array", () => {
      const rawPayload = {
        clearanceStatus: "NOT_CLEARED",
        errors: [
          { code: "XSD-99", message: "Invalid XML tag syntax" },
          "Unknown error occurred",
        ],
      };

      const matrix = extractStatusMatrix(rawPayload);
      expect(matrix.isSuccess).toBe(false);
      expect(matrix.hasErrors).toBe(true);
      expect(matrix.errors).toContain("[XSD-99] Invalid XML tag syntax");
      expect(matrix.errors).toContain("[ERR] Unknown error occurred");
    });
  });

  // ==========================================================================
  // 6. Request Headers & HTTP Specs
  // ==========================================================================
  describe("Request Headers & HTTP Specifications", () => {
    it("should include Accept-Version: V2, Clearance-Status: 1, and Basic Auth on clearance request", async () => {
      let capturedHeaders: Record<string, string> = {};
      let capturedBody: any = null;

      const mockFetch = async (_url: string, init?: RequestInit) => {
        capturedHeaders = init?.headers as Record<string, string>;
        capturedBody = JSON.parse(init?.body as string);
        return new Response(
          JSON.stringify({
            clearanceStatus: "CLEARED",
            clearedInvoice: "BASE64_XML",
            validationResults: { infoMessages: [], warningMessages: [], errorMessages: [] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      };

      const client = new ZatcaClient({
        environment: "simulation",
        csid: "prod-csid-123",
        secret: "prod-secret-456",
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      await client.clearInvoice({
        invoiceHash: "hash-99",
        uuid: "uuid-99",
        invoiceBase64: "xml-payload",
      });

      expect(capturedHeaders["Accept-Version"]).toBe("V2");
      expect(capturedHeaders["Accept-Language"]).toBe("en");
      expect(capturedHeaders["Clearance-Status"]).toBe("1");
      expect(capturedHeaders["Authorization"]).toBe(
        `Basic ${Buffer.from("prod-csid-123:prod-secret-456").toString("base64")}`
      );
      expect(capturedBody).toEqual({
        invoiceHash: "hash-99",
        uuid: "uuid-99",
        invoice: "xml-payload",
      });
    });

    it("should include Accept-Version: V2 and Basic Auth without Clearance-Status on reporting request", async () => {
      let capturedHeaders: Record<string, string> = {};
      let capturedBody: any = null;

      const mockFetch = async (_url: string, init?: RequestInit) => {
        capturedHeaders = init?.headers as Record<string, string>;
        capturedBody = JSON.parse(init?.body as string);
        return new Response(
          JSON.stringify({
            reportingStatus: "REPORTED",
            validationResults: { infoMessages: [], warningMessages: [], errorMessages: [] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      };

      const client = new ZatcaClient({
        environment: "simulation",
        csid: "prod-csid-789",
        secret: "prod-secret-abc",
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      await client.reportInvoice({
        invoiceHash: "hash-rep",
        uuid: "uuid-rep",
        invoice: "xml-rep-payload",
      });

      expect(capturedHeaders["Accept-Version"]).toBe("V2");
      expect(capturedHeaders["Accept-Language"]).toBe("en");
      expect(capturedHeaders["Clearance-Status"]).toBeUndefined();
      expect(capturedHeaders["Authorization"]).toBe(
        `Basic ${Buffer.from("prod-csid-789:prod-secret-abc").toString("base64")}`
      );
      expect(capturedBody).toEqual({
        invoiceHash: "hash-rep",
        uuid: "uuid-rep",
        invoice: "xml-rep-payload",
      });
    });

    it("should include OTP header on issueComplianceCsid and renewProductionCsid", async () => {
      const capturedOtpHeaders: string[] = [];

      const mockFetch = async (_url: string, init?: RequestInit) => {
        const headers = init?.headers as Record<string, string>;
        if (headers["OTP"]) {
          capturedOtpHeaders.push(headers["OTP"]);
        }
        return new Response(
          JSON.stringify({
            requestID: "12345",
            dispositionFlag: "ISSUED",
            binarySecurityToken: "cert",
            secret: "sec",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      };

      const client = new ZatcaClient({
        environment: "simulation",
        csid: "csid",
        secret: "secret",
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      await client.issueComplianceCsid("987654", "csr-data");
      await client.renewProductionCsid("123987", "csr-data");

      expect(capturedOtpHeaders).toEqual(["987654", "123987"]);
    });
  });
});
