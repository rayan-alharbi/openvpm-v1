#!/usr/bin/env bash
# ==============================================================================
# OpenVPM v1 REST API — Curl Examples
# Saudi Veterinary Practice & Livestock Management Surface
#
# Market Context:
#   - Currency: SAR (Saudi Riyal)
#   - VAT: 15% Standard Rate (ZATCA e-Invoicing Phase 2 compliant)
#   - Timezone: Asia/Riyadh (UTC+03:00)
#   - Localization: UTF-8 Arabic text (مربي, قطيع, حيازة وزارة البيئة والمياه والزراعة)
# ==============================================================================

set -euo pipefail

# --- Configuration -----------------------------------------------------------
OPENVPM_BASE_URL="${OPENVPM_BASE_URL:-http://localhost:3000}"
OPENVPM_API_KEY="${OPENVPM_API_KEY:-ovpm_live_secret_key_9999999999999999}"
BRANCH_ID="${BRANCH_ID:-11111111-2222-3333-4444-555555555555}"

CORRELATION_ID="req-curl-$(date +%s)"
IDEMPOTENCY_KEY="idem-$(date +%s%N)"

echo "Using OpenVPM Base URL: ${OPENVPM_BASE_URL}"
echo "Using Correlation ID: ${CORRELATION_ID}"

# ==============================================================================
# 1. Authentication Check & Scoped Headers
# ==============================================================================

# Preferred: Bearer token header
echo -e "\n=== 1.1 List Clients with Bearer Token ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/clients?limit=5" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}" \
  -H "Accept: application/json"

# Alternative: X-API-Key header
echo -e "\n\n=== 1.2 List Clients with X-API-Key Header ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/clients?limit=5" \
  -H "X-API-Key: ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}" \
  -H "Accept: application/json"

# ==============================================================================
# 2. Breeders & Clients (المربين والعملاء)
# ==============================================================================

echo -e "\n\n=== 2.1 List Breeders / Clients with Pagination ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/clients?limit=10&offset=0" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

CLIENT_ID="a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d"

echo -e "\n\n=== 2.2 Get Specific Breeder by ID ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/clients/${CLIENT_ID}" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

# ==============================================================================
# 3. Agricultural Holdings (حيازات وزارة البيئة والمياه والزراعة - MEWA)
# ==============================================================================

echo -e "\n\n=== 3.1 List Holdings for Practice / Client ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/holdings?client_id=${CLIENT_ID}&limit=10" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

echo -e "\n\n=== 3.2 Create Agricultural Holding with MEWA Number & Coordinates ==="
curl -s -X POST "${OPENVPM_BASE_URL}/api/v1/holdings" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "Idempotency-Key: ${IDEMPOTENCY_KEY}-holding" \
  -H "X-Correlation-ID: ${CORRELATION_ID}" \
  -H "Content-Type: application/json" \
  -d '{
    "client_id": "'"${CLIENT_ID}"'",
    "name": "حيازة الخرج النموذجية للإبل",
    "holding_number": "MEWA-HOLD-104928",
    "region": "منطقة الرياض",
    "city": "الخرج",
    "address": "طريق حرض، المخطط الزراعي 44",
    "latitude": 24.1500,
    "longitude": 47.3167,
    "contact_name": "الشيخ فهد الدوسري",
    "contact_phone": "+966501234567",
    "is_primary": true,
    "notes": "حيازة زراعية مرخصة من وزارة البيئة والمياه والزراعة لتربية سلالات المجاهيم"
  }'

HOLDING_ID="b2c3d4e5-f6a1-4b2c-9d3e-4f5a6b7c8d9e"

# ==============================================================================
# 4. Herds & Count Movements (القطعان وسجل حركة الرؤوس)
# ==============================================================================

echo -e "\n\n=== 4.1 List Herds Filtered by Species & Holding ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/herds?holding_id=${HOLDING_ID}&species=camelid&status=active" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

echo -e "\n\n=== 4.2 Create Camelid / Livestock Herd ==="
curl -s -X POST "${OPENVPM_BASE_URL}/api/v1/herds" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "Idempotency-Key: ${IDEMPOTENCY_KEY}-herd" \
  -H "X-Correlation-ID: ${CORRELATION_ID}" \
  -H "Content-Type: application/json" \
  -d '{
    "client_id": "'"${CLIENT_ID}"'",
    "holding_id": "'"${HOLDING_ID}"'",
    "name": "قطيع إبل المجاهيم الأصيل",
    "species": "camelid",
    "purpose": "beauty",
    "age_group": "بالغ ومنتج",
    "initial_count": 85,
    "current_count": 85,
    "notes": "قطيع مخصص لمزاين الإبل ومهرجان الملك عبدالعزيز",
    "identifiers": [
      {
        "identifier_type": "mewa_ear_tag",
        "identifier_value": "SA-CAMEL-009281",
        "source": "mewa_official"
      }
    ]
  }'

HERD_ID="c3d4e5f6-a1b2-4c3d-ae4f-5a6b7c8d9e0f"

echo -e "\n\n=== 4.3 Query Date-Bounded Herd Count Movement History ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/herds/${HERD_ID}/history?from=2026-01-01&to=2026-03-31&movement_type=birth" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

# ==============================================================================
# 5. Field Visits & Clinical Appointments (الزيارات الميدانية والمواعيد)
# ==============================================================================

echo -e "\n\n=== 5.1 List Scheduled Field Visits ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/field-visits?limit=10&status=scheduled" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

echo -e "\n\n=== 5.2 Book Field Visit with Idempotency Key ==="
curl -s -X POST "${OPENVPM_BASE_URL}/api/v1/field-visits" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "Idempotency-Key: ${IDEMPOTENCY_KEY}-fieldvisit" \
  -H "X-Correlation-ID: ${CORRELATION_ID}" \
  -H "Content-Type: application/json" \
  -d '{
    "holding_id": "'"${HOLDING_ID}"'",
    "client_id": "'"${CLIENT_ID}"'",
    "scheduled_date": "2026-03-05",
    "stage_status": "scheduled",
    "clinical_status": "pending",
    "billing_status": "unbilled",
    "purpose": "فحص دوري وقائي وتطعيم ضد التسمم المعوي لقطيع المجاهيم في حيازة الخرج",
    "notes": "التنسيق المسبق مع مسؤول الحيازة سعد الدوسري"
  }'

# ==============================================================================
# 6. Services & Catalog (كتالوج الخدمات والأدوية مع ضريبة 15%)
# ==============================================================================

echo -e "\n\n=== 6.1 List Active Catalog Items with Tax Calculation ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/catalog?status=active&limit=10" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

echo -e "\n\n=== 6.2 Create Veterinary Service Item (SAR & 15% VAT) ==="
curl -s -X POST "${OPENVPM_BASE_URL}/api/v1/catalog" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "Idempotency-Key: ${IDEMPOTENCY_KEY}-catalog" \
  -H "X-Correlation-ID: ${CORRELATION_ID}" \
  -H "Content-Type: application/json" \
  -d '{
    "item_type": "service",
    "name": "Field Livestock Preventive Examination",
    "name_ar": "فحص وقائي ميداني لقطيع الإبل والماشية",
    "sku": "SRV-FIELD-CAMEL-01",
    "category": "خدمات بيطرية ميدانية",
    "sale_price": 350.00,
    "cost_price": 100.00,
    "taxable": true,
    "tax_category": "standard_15",
    "is_tax_inclusive": false,
    "billing_type": "herd",
    "min_fee": 150.00,
    "transport_fee": 100.00,
    "status": "active"
  }'

# ==============================================================================
# 7. Inventory Availability & Batches (المخزون الميداني وتتبع الدفعات)
# ==============================================================================

echo -e "\n\n=== 7.1 Check Branch Inventory Availability ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/inventory/availability?branch_id=${BRANCH_ID}&limit=10" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

echo -e "\n\n=== 7.2 List Expiring Soon Batches (FEFO Alert Filter) ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/inventory/batches?alertFilter=expiring_soon&limit=10" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

PRODUCT_ID="22222222-3333-4444-5555-666666666666"

echo -e "\n\n=== 7.3 Receive Medication Batch with Expiration Date ==="
curl -s -X POST "${OPENVPM_BASE_URL}/api/v1/inventory/batches" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "Idempotency-Key: ${IDEMPOTENCY_KEY}-batch" \
  -H "X-Correlation-ID: ${CORRELATION_ID}" \
  -H "Content-Type: application/json" \
  -d '{
    "productId": "'"${PRODUCT_ID}"'",
    "batchNumber": "B-OXY-2026-03",
    "expirationDate": "2027-08-31",
    "costPrice": 45.00,
    "quantity": 100,
    "locationId": "'"${BRANCH_ID}"'",
    "unitOfMeasure": "vial",
    "notes": "دفعة لقاحات ومضادات مخزنة بدرجة حرارة 4-8 مئوية"
  }'

# ==============================================================================
# 8. Billing, Invoices & POS Thermal Receipts (الفواتير والإيصالات الحرارية)
# ==============================================================================

echo -e "\n\n=== 8.1 Create Simplified Tax Invoice (ZATCA Compliant) ==="
curl -s -X POST "${OPENVPM_BASE_URL}/api/v1/billing/invoices" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "Idempotency-Key: ${IDEMPOTENCY_KEY}-invoice" \
  -H "X-Correlation-ID: ${CORRELATION_ID}" \
  -H "Content-Type: application/json" \
  -d '{
    "clientId": "'"${CLIENT_ID}"'",
    "invoiceType": "simplified_tax_invoice",
    "paymentMethod": "mada",
    "notes": "فاتورة زيارة بيطرية وصرف علاج لحيازة الخرج",
    "lines": [
      {
        "description": "فحص وقائي وتطعيم ميداني لقطيع الإبل",
        "quantity": 1,
        "unitPrice": 350.00,
        "taxCategory": "standard_15"
      },
      {
        "description": "أوكسي تتراسيكلين 20% طويل المفعول 100 مل",
        "quantity": 2,
        "unitPrice": 75.00,
        "taxCategory": "standard_15"
      }
    ]
  }'

INVOICE_ID="44444444-5555-6666-7777-888888888888"

echo -e "\n\n=== 8.2 Retrieve 80mm POS Thermal Receipt Payload (JSON) ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/billing/invoices/${INVOICE_ID}/receipt?format=json" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

echo -e "\n\n=== 8.3 Preview Standalone 80mm Thermal Receipt (HTML) ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/billing/invoices/${INVOICE_ID}/receipt?format=html" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

# ==============================================================================
# 9. Authorized Reports (التقارير المالية والتشغيلية في توقيت الرياض)
# ==============================================================================

echo -e "\n\n=== 9.1 Financial Summary Report for Saudi Practice ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/reports?type=financial&from=2026-03-01&to=2026-03-31" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

echo -e "\n\n=== 9.2 Branch Inventory Valuation Report ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/reports?type=inventory&branch_id=${BRANCH_ID}" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

echo -e "\n\n=== 9.3 Field Visits Aggregate Report ==="
curl -s -X GET "${OPENVPM_BASE_URL}/api/v1/reports?type=field_visits&from=2026-03-01&to=2026-03-31" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

# ==============================================================================
# 10. Error Handling & Negative Contract Verification
# ==============================================================================

echo -e "\n\n=== 10.1 400 Bad Request — Corrupted / Invalid Pagination Cursor ==="
curl -s -w "\nHTTP Status: %{http_code}\n" \
  -X GET "${OPENVPM_BASE_URL}/api/v1/clients?cursor=CORRUPT_BASE64_NOT_JSON!@#$" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

echo -e "\n=== 10.2 401 Unauthorized — Revoked or Invalid API Key ==="
curl -s -w "\nHTTP Status: %{http_code}\n" \
  -X GET "${OPENVPM_BASE_URL}/api/v1/clients" \
  -H "Authorization: Bearer ovpm_revoked_or_invalid_key" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

echo -e "\n=== 10.3 403 Forbidden — Narrow-Scoped Key Missing Required Scope ==="
# A key with only 'clients:read' attempting to access billing
curl -s -w "\nHTTP Status: %{http_code}\n" \
  -X GET "${OPENVPM_BASE_URL}/api/v1/billing/invoices" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "X-Correlation-ID: ${CORRELATION_ID}"

echo -e "\n=== 10.4 409 Conflict — Duplicate In-Flight Mutation with Same Idempotency Key ==="
curl -s -w "\nHTTP Status: %{http_code}\n" \
  -X POST "${OPENVPM_BASE_URL}/api/v1/holdings" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  -H "Idempotency-Key: duplicate-inflight-key" \
  -H "X-Correlation-ID: ${CORRELATION_ID}" \
  -H "Content-Type: application/json" \
  -d '{"client_id": "'"${CLIENT_ID}"'", "name": "حيازة مكررة"}'

echo -e "\n=== 10.5 429 Rate Limit Response Headers Inspection ==="
curl -s -I -X GET "${OPENVPM_BASE_URL}/api/v1/clients" \
  -H "Authorization: Bearer ${OPENVPM_API_KEY}" \
  | grep -i -E "x-ratelimit|retry-after|x-correlation-id" || true

echo -e "\nDone curl examples execution."
