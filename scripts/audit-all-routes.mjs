async function audit() {
  console.log("=== OpenVPM Comprehensive Route Auditor ===");

  // 1. Get CSRF & login
  let csrfRes = await fetch("http://localhost:3000/api/auth/csrf");
  while (!csrfRes.ok) {
    await new Promise((r) => setTimeout(r, 1000));
    csrfRes = await fetch("http://localhost:3000/api/auth/csrf");
  }
  const csrfData = await csrfRes.json();
  const cookies = csrfRes.headers.get("set-cookie") || "";
  const csrfCookie = cookies.split(";")[0];

  const form = new URLSearchParams();
  form.append("csrfToken", csrfData.csrfToken);
  form.append("email", "admin@openvpm.sa");
  form.append("password", "password123");
  form.append("json", "true");

  const loginRes = await fetch("http://localhost:3000/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Cookie": csrfCookie,
    },
    body: form.toString(),
  });

  const sessionCookies = loginRes.headers.get("set-cookie") || "";
  // Extract next-auth.session-token
  const match = sessionCookies.match(/next-auth\.session-token=([^;]+)/);
  if (!match) {
    console.error("Failed to get session token!");
    return;
  }
  const sessionCookieHeader = `next-auth.session-token=${match[1]}`;
  console.log("Logged in successfully as admin@openvpm.sa. Testing routes...\n");

  const routes = [
    "/",
    "/pos",
    "/schedule",
    "/patients",
    "/clients",
    "/farms",
    "/field-visits",
    "/records",
    "/lab-results",
    "/lab-orders",
    "/lab-reports",
    "/billing",
    "/inventory",
    "/inbox",
    "/recalls",
    "/care-reminders",
    "/migration-archive",
    "/whiteboard",
    "/agent",
    "/controlled-substances",
    "/reports",
    "/settings",
    "/catalog"
  ];

  const results = [];

  for (const route of routes) {
    const url = `http://localhost:3000${route}`;
    try {
      const res = await fetch(url, {
        headers: {
          "Cookie": sessionCookieHeader,
          "Accept": "text/html,application/xhtml+xml",
        },
        redirect: "manual",
      });

      const status = res.status;
      const location = res.headers.get("location");
      let body = "";
      if (status !== 301 && status !== 302 && status !== 307 && status !== 308) {
        body = await res.text();
      }

      const hasServerError = body.includes("Internal Server Error") || body.includes("Application error") || body.includes("Unhandled Runtime Error") || status >= 500;
      const isNotFound = status === 404;

      results.push({
        route,
        status,
        location: location || "",
        ok: (status >= 200 && status < 400) && !hasServerError,
        hasServerError,
        isNotFound,
        bodySnippet: body.slice(0, 150).replace(/\s+/g, ' ')
      });
      console.log(`Route [${route}]: Status ${status} ${location ? '-> ' + location : ''} ${hasServerError ? '💥 SERVER ERROR' : isNotFound ? '❌ NOT FOUND' : '✅ OK'}`);
    } catch (e) {
      console.log(`Route [${route}]: 💥 Network/Fetch Error: ${e.message}`);
      results.push({
        route,
        status: 0,
        ok: false,
        error: e.message
      });
    }
  }

  console.log("\n=== Summary of Failed / Problematic Routes ===");
  const failed = results.filter(r => !r.ok);
  for (const f of failed) {
    console.log(`- ${f.route}: Status ${f.status} (Redirect: ${f.location || 'none'}, Error: ${f.hasServerError ? 'Server Error' : f.isNotFound ? '404' : f.error})`);
  }
}

audit().catch(console.error);
