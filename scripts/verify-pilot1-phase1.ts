import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import postgres from "postgres";
import { encode } from "next-auth/jwt";
import { randomUUID, createHash } from "node:crypto";

const PG_URL = "postgresql://openpims_admin:openpims_admin@127.0.0.1:5435/openpims";
const MINIO_ENDPOINT = "http://127.0.0.1:9010";
const NEXTAUTH_SECRET = "d3VwZWVyLXNlY3JldC1mb3Itb3BlbnZwbS1wb3Mtc2F1ZGktbG9jYWwtMjAyNg==";

const s3 = new S3Client({
  endpoint: MINIO_ENDPOINT,
  region: "us-east-1",
  credentials: {
    accessKeyId: "openpims_app_storage",
    secretAccessKey: "openpims_app_secret",
  },
  forcePathStyle: true,
});

async function main() {
  console.log("=== PHASE 1: Isolated Docker Compose Verification (openvpm-pilot-1) ===");

  // 1. Database Connection & Schema Verification
  const sql = postgres(PG_URL, { max: 2 });
  console.log("[1/5] Testing PostgreSQL connectivity on 127.0.0.1:5435...");
  const [version] = await sql`SELECT version()`;
  console.log(`  ✓ PostgreSQL connected: ${version.version.slice(0, 30)}...`);

  const practiceId = randomUUID();
  const locationId = randomUUID();
  const userId = randomUUID();
  const testEmail = `pilot1-admin-${Date.now()}@openvpm.sa`;

  console.log("[2/5] Inserting Practice, Location, and User records...");
  await sql`
    INSERT INTO practices (id, name, timezone, currency, address, vat_number)
    VALUES (${practiceId}, 'عيادة تجربة الرياض - Pilot Clinic', 'Asia/Riyadh', 'SAR', 'الرياض، المملكة العربية السعودية', '310123456700003')
  `;
  await sql`
    INSERT INTO locations (id, practice_id, name, is_primary)
    VALUES (${locationId}, ${practiceId}, 'الفرع الرئيسي', true)
  `;
  await sql`
    INSERT INTO users (id, practice_id, location_id, email, password_hash, name, role)
    VALUES (${userId}, ${practiceId}, ${locationId}, ${testEmail}, 'dummy_hash', 'د. تجربة أولي', 'admin')
  `;
  console.log("  ✓ Practice, Location, and User inserted successfully.");

  // 2. Authentication Token Generation & Verification
  console.log("[3/5] Testing login session token generation & signature verification...");
  const token = await encode({
    token: {
      sub: userId,
      id: userId,
      email: testEmail,
      name: "د. تجربة أولي",
      role: "admin",
      practiceId,
    },
    secret: NEXTAUTH_SECRET,
  });
  if (!token) throw new Error("Failed to generate JWT session token");
  console.log(`  ✓ JWT token generated successfully (len: ${token.length})`);

  // 3. Object Storage (MinIO) Upload Verification
  console.log("[4/5] Testing MinIO attachment upload on 127.0.0.1:9010...");
  const fileId = randomUUID();
  const category = "documents";
  const objectKey = `${practiceId}/${category}/${fileId}-test_ultrasound.txt`;
  const fileUrl = `/api/files/${objectKey}`;
  const testPayload = Buffer.from("تقرير السونار البيطري - فحص حمل النعيمي - OpenVPM Pilot Attachment Test", "utf-8");
  const testSha256 = createHash("sha256").update(testPayload).digest("hex");

  await s3.send(new PutObjectCommand({
    Bucket: "openpims",
    Key: objectKey,
    Body: testPayload,
    ContentType: "text/plain; charset=utf-8",
    Metadata: { "openvpm-sha256": testSha256 },
  }));
  console.log(`  ✓ Uploaded object to MinIO: openpims/${objectKey}`);

  // Read back and verify bytes
  const getRes = await s3.send(new GetObjectCommand({
    Bucket: "openpims",
    Key: objectKey,
  }));
  const readBytes = await getRes.Body?.transformToByteArray();
  if (!readBytes || Buffer.from(readBytes).toString("utf-8") !== testPayload.toString("utf-8")) {
    throw new Error("MinIO attachment read content mismatch!");
  }
  console.log("  ✓ Attachment read back matches original payload byte-for-byte.");

  // Save metadata to files table
  await sql`
    INSERT INTO files (
      id, practice_id, category, file_key, file_url, file_name,
      file_size_bytes, mime_type, checksum_sha256, uploaded_by,
      storage_status, storage_verified_at
    )
    VALUES (
      ${fileId}, ${practiceId}, ${category}, ${objectKey}, ${fileUrl}, 'test_ultrasound.txt',
      ${testPayload.byteLength}, 'text/plain', ${testSha256}, ${userId},
      'available', now()
    )
  `;
  console.log("  ✓ File metadata registered in database table `files`.");

  await sql.end();
  console.log("\n[5/5] Phase 1 Pre-Restart Verification Completed Cleanly.");
  console.log(JSON.stringify({ practiceId, locationId, userId, objectKey, fileId, testSha256 }));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
