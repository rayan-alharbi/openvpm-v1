# Cloudflare Tunnel Deployment & Operations Guide

This guide details the architecture, setup, operations, token lifecycle, and disaster recovery procedures for deploying **OpenVPM** behind a **Cloudflare Tunnel (`cloudflared`)**.

---

## 1. Architecture & Security Model

Cloudflare Tunnel provides secure, remote Zero Trust ingress to OpenVPM without requiring open inbound ports, port forwarding, static public IPs, or public-facing firewall rules.

```mermaid
flowchart LR
    subgraph Internet["Public Internet / WAN"]
        User["Clinic User / Browser"]
        Edge["Cloudflare Edge\n(DDoS, WAF, Zero Trust / Access)"]
    end

    subgraph Host["Docker Host (On-Premises or Cloud Server)"]
        subgraph Isolated["Docker Internal Bridge Network"]
            CF["cloudflared\n(cloudflare/cloudflared:2025.2.0)\n[No Host Ports]"]
            Web["OpenVPM Web\n(apps/web:3000)"]
            DB[("PostgreSQL\n(postgres:16-alpine)")]
            Storage[("MinIO / Silo Object Storage")]
            Cron["Cron Runner"]
        end
        Loopback["Host Loopback Only\n127.0.0.1:3000\n(Local DR Access)"]
    end

    User -->|HTTPS| Edge
    CF -->|"Outbound Encrypted Tunnel (QUIC / TLS port 7844/443)"| Edge
    Edge -->|"Encrypted Tunnel Payload"| CF
    CF -->|"HTTP http://web:3000"| Web
    Web --> DB
    Web --> Storage
    Cron --> Web
    Loopback -.->|"Emergency Triage Only"| Web
```

### Core Security Guarantees
1. **Outbound-Only Connectivity**: `cloudflared` initiates outbound connections to Cloudflare's Edge (over UDP/TCP port 7844 or HTTPS port 443). Firewalls require zero inbound open ports.
2. **Pinned Image Tag**: The container image is strictly pinned to `cloudflare/cloudflared:2025.2.0` (never `latest`) to prevent unverified automatic updates or breaking upstream changes.
3. **Internal Container Routing**: `cloudflared` talks directly to `http://web:3000` over Docker's internal bridge network using Docker's internal DNS service name `web`.
4. **No Public Host Port Exposure**:
   - In default tunnel mode, the `web` container binds strictly to loopback: `127.0.0.1:${WEB_PORT:-3000}:3000`.
   - Wildcard (`0.0.0.0`) bindings are prohibited. Compose file merging cannot introduce a public listener.
   - For complete host port isolation (zero published host ports), `ports: !reset []` is supported.
5. **Reverse Proxy & Client IP Integrity**:
   - `OPENVPM_TRUSTED_PROXY_HOPS` is configured to `1` (via `docker-compose.tunnel.yml`).
   - Sign-in rate limits and audit logs securely parse real client IPs from Cloudflare headers (`CF-Connecting-IP` / `X-Forwarded-For`).

---

## 2. Tunnel Registration & Provisioning

Cloudflare Tunnels can be managed remotely via the **Cloudflare Zero Trust Dashboard** (recommended for production) or locally via configuration files.

### Method A: Cloudflare Zero Trust Dashboard (Recommended)

1. **Access the Dashboard**:
   - Navigate to [Cloudflare Zero Trust](https://one.dash.cloudflare.com/).
   - Go to **Networks** &rarr; **Tunnels**.
   - Click **Add a tunnel**.

2. **Select Connector**:
   - Choose **Cloudflare (cloudflared)** connector.
   - Click **Next**.

3. **Name the Tunnel**:
   - Enter a descriptive identifier (e.g., `openvpm-prod-clinic-01`).
   - Click **Save tunnel**.

4. **Copy Tunnel Token**:
   - Under "Choose your environment", select **Docker**.
   - The dashboard displays a command with `--token <TOKEN>`.
   - Copy the base64 token string (starts with `ey...`). This is your `CLOUDFLARE_TUNNEL_TOKEN`.

5. **Configure Public Hostname**:
   - In the **Public Hostname** tab, click **Add a public hostname**.
   - **Subdomain / Domain**: Enter your public domain (e.g., `clinic.example.com` or `pims.myhealth.sa`).
   - **Service**:
     - **Type**: `HTTP`
     - **URL**: `web:3000`
   - **Additional application settings**:
     - *No TLS Verify*: `Off` (plain HTTP over Docker bridge network).
     - *HTTP Host Header*: Leave blank (or set to your public domain if custom host matching is required).
     - *Connect Timeout*: `30s`.
   - Click **Save hostname**.

---

### Method B: CLI-Managed Tunnel (Alternative)

If using the `cloudflared` CLI locally:
```bash
# Authenticate cloudflared with your Cloudflare account:
cloudflared tunnel login

# Create a named tunnel:
cloudflared tunnel create openvpm-prod

# Associate DNS record with your tunnel:
cloudflared tunnel route dns openvpm-prod clinic.example.com

# Retrieve the tunnel token:
cloudflared tunnel token openvpm-prod
```

---

## 3. Docker Compose Deployment

OpenVPM provides two deployment workflows for Cloudflare Tunnel:

### Option 1: Built-in Profile (`--profile tunnel`)

The base `docker/docker-compose.yml` includes `cloudflared` under the `tunnel` profile.

1. Configure `.env.local` (or environment):
   ```bash
   CLOUDFLARE_TUNNEL_TOKEN="ey..."
   OPENVPM_TRUSTED_PROXY_HOPS="1"
   ```

2. Start the stack with the profile:
   ```bash
   docker compose --profile tunnel up -d
   ```

### Option 2: Companion Overlay File (`docker-compose.tunnel.yml`)

The companion overlay file `docker/docker-compose.tunnel.yml` activates `cloudflared` and sets production proxy defaults automatically.

1. Set your tunnel token in `.env.local` or a secret file:
   ```bash
   CLOUDFLARE_TUNNEL_TOKEN="ey..."
   ```

2. Start using the overlay:
   ```bash
   docker compose -f docker/docker-compose.yml -f docker/docker-compose.tunnel.yml up -d
   ```

3. Verify running containers:
   ```bash
   docker compose -f docker/docker-compose.yml -f docker/docker-compose.tunnel.yml ps
   ```
   Both `web` and `cloudflared` will be running.

---

## 4. Secure Credential Ingestion

Never commit tunnel credentials to version control. OpenVPM supports multiple secure ingestion methods:

### Method 1: Environment Variable (.env.local)
Store the token in `c:\Users\SER5\Documents\github\openvpm-v1\.env.local` (excluded from git):
```ini
CLOUDFLARE_TUNNEL_TOKEN=eyJhIjoiM2...
```

### Method 2: Dedicated Secret File (Least-Privilege)
Store credentials in a restricted file on the host (e.g. `/etc/openvpm/tunnel.env` or `.secrets/tunnel.env`):
```ini
CLOUDFLARE_TUNNEL_TOKEN=eyJhIjoiM2...
```
Set file permissions so only the deployment user has read access:
```bash
chmod 600 /etc/openvpm/tunnel.env
```
Reference the file in `.env.local` or environment:
```ini
CLOUDFLARE_TUNNEL_TOKEN_FILE=/etc/openvpm/tunnel.env
```

---

## 5. Token Rotation Procedures

Rotate tunnel tokens periodically (e.g., every 90 days), after administrative staff offboarding, or whenever token compromise is suspected.

### Zero-Downtime Rotation Steps

1. **Generate New Connector Token in Cloudflare**:
   - Go to **Zero Trust Dashboard** &rarr; **Networks** &rarr; **Tunnels**.
   - Select your active tunnel and navigate to **Connectors**.
   - Generate a secondary connector token or create a successor tunnel.

2. **Stage the New Token**:
   - Update `CLOUDFLARE_TUNNEL_TOKEN` in `.env.local` or `/etc/openvpm/tunnel.env`.

3. **Recreate the Tunnel Container**:
   - Run:
     ```bash
     docker compose --profile tunnel up -d --force-recreate cloudflared
     ```
     *Or with the companion file:*
     ```bash
     docker compose -f docker/docker-compose.yml -f docker/docker-compose.tunnel.yml up -d --force-recreate cloudflared
     ```

4. **Verify Tunnel Health**:
   - Check container logs:
     ```bash
     docker compose logs -f cloudflared
     ```
   - Look for: `Registered tunnel connection connIndex=0 ... connection=true`.
   - Verify web access from an external browser or mobile device.

5. **Retire Old Token / Connector**:
   - Once traffic flows through the new connector, delete the old connector token in the Cloudflare dashboard.

---

## 6. Immediate Revocation & Emergency Killswitch

If a host is compromised, or an unauthorized party gains access to the token:

### Step 1: Revoke at Cloudflare Edge (Instant)
1. In Cloudflare Zero Trust Dashboard &rarr; **Networks** &rarr; **Tunnels**.
2. Select the compromised tunnel and click **Revoke** or **Delete**.
3. **Effect**: Cloudflare Edge instantly terminates all QUIC/TLS sessions. External requests are halted immediately at Cloudflare's edge (returning HTTP 1033 / Cloudflare Error). Zero ingress traffic reaches your origin server.

### Step 2: Stop Local Container
1. On the Docker host:
   ```bash
   docker compose stop cloudflared
   ```
2. Remove any cached tokens or secrets from the host filesystem.

---

## 7. Disaster Recovery & Local Loopback Fallback

When Cloudflare, WAN connectivity, or the tunnel connector experiences an outage, clinic staff must maintain access to OpenVPM.

### Loopback Fallback Architecture

The web application container binds strictly to local host loopback:
```yaml
ports:
  - "127.0.0.1:${WEB_PORT:-3000}:3000"
```
Because this port is bound to `127.0.0.1`, it is completely shielded from the public internet and local LAN, but remains directly accessible to administrators on the physical host machine.

### Recovery Scenarios & Procedures

#### Scenario 1: Cloudflare Outage or Internet Down (Local LAN/Host Triage)
- **Local Access from Host**:
  Open a browser on the Docker host machine and navigate to:
  ```
  http://127.0.0.1:3000
  ```
  or
  ```
  http://localhost:3000
  ```

- **Remote Admin Triage via SSH Port Forwarding**:
  From an administrator workstation with SSH access to the host:
  ```bash
  ssh -L 3000:127.0.0.1:3000 admin@<host-ip>
  ```
  Then browse to `http://localhost:3000` on your workstation. Traffic travels securely through the SSH tunnel.

#### Scenario 2: Emergency Local LAN Fallback (Extended ISP/Cloudflare Outage)
If clinic operations must continue on LAN workstations during an extended WAN failure:
1. Spin up a local reverse proxy (Caddy or Nginx) on the host listening on the LAN IP with local TLS (mkcert or internal CA).
2. Point the local reverse proxy upstream to `http://127.0.0.1:3000`.
3. Update local DNS (or `/etc/hosts` / Pi-hole) so `clinic.local` points to the host's LAN IP.
4. Set `OPENVPM_TRUSTED_PROXY_HOPS=1` in `.env.local` to match the local proxy hop.

#### Scenario 3: Tunnel Process Crashes
1. Check cloudflared status and logs:
   ```bash
   docker compose logs --tail 100 cloudflared
   ```
2. Restart cloudflared:
   ```bash
   docker compose restart cloudflared
   ```
3. Test origin web container health:
   ```bash
   curl -I http://127.0.0.1:3000/api/health
   ```

---

## 8. Verification & Security Auditing

### Audit Open Ports on the Host
Verify that no services are listening on `0.0.0.0`:

**Linux**:
```bash
ss -tulpn | grep 3000
# Output MUST show 127.0.0.1:3000, NEVER 0.0.0.0:3000
```

**Windows PowerShell**:
```powershell
Get-NetTCPConnection -LocalPort 3000 | Select-Object LocalAddress, LocalPort, State
# LocalAddress MUST be 127.0.0.1
```

**Docker Compose Port Verification**:
```bash
docker compose port web 3000
# Expected output: 127.0.0.1:3000
```

### Run Automated Compose Validation
Run the built-in validation script to verify compose configurations across all profiles and overlays:

```bash
pnpm verify:docker:tunnel
```

This automated test suite verifies:
1. Pinned image `cloudflare/cloudflared:2025.2.0` (never `latest`).
2. Absence of `0.0.0.0` wildcard bindings in all profiles and merged overlays.
3. Strict loopback binding (`127.0.0.1`) for web application ingress.
4. Internal Docker network resolution for `http://web:3000`.
5. Secure credential ingestion via `CLOUDFLARE_TUNNEL_TOKEN`.
6. Zero published host ports for `cloudflared`.
