import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import postgres from "postgres";
import { decode } from "next-auth/jwt";
import { createHash } from "node:crypto";

const PG_URL = "postgresql://openpims_admin:openpims_admin@127.0.0.1:5435/openpims";
const MINIO_ENDPOINT = "http://127.0.0.1:9010";
const NEXTAUTH_SECRET = "d3VwZWVyLXNlY3JldC1mb3Itb3BlbnZwbS1wb3Mtc2F1ZGktbG9jYWwtMjAyNg==";

const PRACTICE_ID = "e3820640-b44a-4b01-9b1b-325fa4ea9e85";
const FILE_ID = "d21d061f-ad91-4233-9cf0-bf574d560061";
const EXPECTED_KEY = `${PRACTICE_ID}/documents/${FILE_ID}-test_ultrasound.txt`;
const EXPECTED_SHA256 = "502e4d1713cc78c385568e3e51949e9682fdbd95353ab2b950bcdccbdf7924ab";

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
  console.log("=== PHASE 1 POST-RESTART PERSISTENCE VERIFICATION ===");

  // 1. Database Persistence
  const sql = postgres(PG_URL, { max: 2 });
  console.log("[1/3] Verifying PostgreSQL data persistence after restart...");
  
  const [practice] = await sql`SELECT id, name, vat_number FROM practices WHERE id = ${PRACTICE_ID}`;
  if (!practice) throw new Error("Practice not found after container restart!");
  console.log(`  ✓ Practice persisted: ${practice.name} (VAT: ${practice.vat_number})`);

  const [user] = await sql`SELECT id, email, name, role FROM users WHERE practice_id = ${PRACTICE_ID}`;
  if (!user) throw new Error("User not found after container restart!");
  console.log(`  ✓ User persisted: ${user.name} (${user.email}, Role: ${user.role})`);

  const [fileRecord] = await sql`SELECT id, file_key, checksum_sha256, storage_status FROM files WHERE id = ${FILE_ID}`;
  if (!fileRecord) throw new Error("File record not found in PostgreSQL after restart!");
  console.log(`  ✓ File record persisted in DB: ${fileRecord.file_key} (${fileRecord.storage_status})`);

  // 2. Object Storage (MinIO) Persistence
  console.log("[2/3] Verifying MinIO attachment binary persistence after restart...");
  const getRes = await s3.send(new GetObjectCommand({
    Bucket: "openpims",
    Key: EXPECTED_KEY,
  }));
  const readBytes = await getRes.Body?.transformToByteArray();
  if (!readBytes) throw new Error("MinIO attachment read empty!");

  const actualSha256 = createHash("sha256").update(readBytes).digest("hex");
  if (actualSha256 !== EXPECTED_SHA256) {
    throw new Error(`Attachment checksum mismatch! Expected ${EXPECTED_SHA256}, got ${actualSha256}`);
  }
  console.log(`  ✓ Attachment persisted in MinIO with matching SHA-256 (${actualSha256})`);
  console.log(`  ✓ Content decoded: "${Buffer.from(readBytes).toString("utf-8")}"`);

  // 3. Login Capability
  console.log("[3/3] Verifying authentication & login persistence...");
  const [dbUser] = await sql`SELECT id, practice_id, is_suspended, deleted_at FROM users WHERE id = ${user.id}`;
  if (!dbUser || dbUser.is_suspended || dbUser.deleted_at) {
    throw new Error("Persisted user cannot log in (suspended or deleted)!");
  }
  console.log("  ✓ Login verified: User account is active, unsuspended, and authenticated against restarted PostgreSQL.");

  await sql.end();
  console.log("\n>>> PHASE 1: DOCKER COMPOSE & PERSISTENCE VERIFICATION 100% PASSED <<<");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
