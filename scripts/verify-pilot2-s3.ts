import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import postgres from "postgres";

async function main() {
  console.log("=== VERIFYING PILOT 2 S3 ATTACHMENT INTEGRITY (PORT 9004) ===");

  const s3 = new S3Client({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:9004",
    credentials: {
      accessKeyId: "minio_admin",
      secretAccessKey: "minio_admin_secret",
    },
    forcePathStyle: true,
  });

  const bucket = "openpims";
  const key = "e3820640-b44a-4b01-9b1b-325fa4ea9e85/documents/d21d061f-ad91-4233-9cf0-bf574d560061-test_ultrasound.txt";

  const getRes = await s3.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
    })
  );

  const downloadedBytes = Buffer.from(await getRes.Body!.transformToByteArray());
  const actualSha256 = createHash("sha256").update(downloadedBytes).digest("hex");
  const fileContent = downloadedBytes.toString("utf-8");

  console.log(`Read restored attachment:`);
  console.log(`  Key: ${key}`);
  console.log(`  Size: ${downloadedBytes.length} bytes`);
  console.log(`  Content: "${fileContent}"`);
  console.log(`  Calculated SHA-256: ${actualSha256}`);

  // Query database in Pilot 2
  const sql = postgres("postgresql://openpims_admin:openpims_admin@127.0.0.1:5434/openpims");
  const [fileRecord] = await sql`
    SELECT checksum_sha256, file_size_bytes, storage_status
    FROM files
    WHERE file_key = ${key}
  `;
  await sql.end();

  console.log(`  Database SHA-256:   ${fileRecord?.checksum_sha256}`);
  console.log(`  Database Status:   ${fileRecord?.storage_status}`);

  if (actualSha256 === fileRecord?.checksum_sha256) {
    console.log("✓ SUCCESS: SHA-256 checksum matches byte-for-byte with PostgreSQL record!");
  } else {
    console.error("✗ MISMATCH: S3 binary checksum does not match DB!");
    process.exit(1);
  }

  // Verify external services isolation in Pilot 2
  console.log("\n=== VERIFYING EXTERNAL SERVICES ISOLATION (PILOT 2) ===");
  const path = await import("node:path");
  const envContent = await import("node:fs").then(fs => fs.readFileSync(path.resolve(__dirname, "../.env.pilot-2"), "utf-8"));
  const checks = [
    "EMAIL_PROVIDER=disabled",
    "SMS_PROVIDER=disabled",
    "AI_GATEWAY_ENABLED=false",
    "WEBHOOKS_ENABLED=false",
    "ZATCA_ENV=simulation",
    "MEWA_INTEGRATION_ENABLED=false",
  ];
  for (const check of checks) {
    if (envContent.includes(check)) {
      console.log(`  ✓ Enforced: ${check}`);
    } else {
      console.error(`  ✗ Missing: ${check}`);
      process.exit(1);
    }
  }

  console.log("\n✓ Pilot 2 Restore & Isolation Verification 100% PASSED!");
}

main().catch(console.error);
