import { appRouter } from "../apps/web/server/routers/_app";
import { db } from "@openpims/db/client";

async function main() {
  const ctx = {
    session: {
      user: {
        id: "usr-vet-saudi-1",
        name: "د. طارق المنصور",
        email: "tariq.almansour@openvpm.sa",
        role: "admin",
        practiceId: "00000000-0000-0000-0000-000000000001",
      },
      expires: new Date(Date.now() + 86400000).toISOString(),
    },
    practiceId: "00000000-0000-0000-0000-000000000001",
    user: {
      id: "usr-vet-saudi-1",
      name: "د. طارق المنصور",
      email: "tariq.almansour@openvpm.sa",
      role: "admin",
      practiceId: "00000000-0000-0000-0000-000000000001",
    },
    db,
  };

  const caller = appRouter.createCaller(ctx as any);

  const regStatus = await caller.pos.getRegisterStatus();
  console.log("getRegisterStatus result:", JSON.stringify(regStatus, null, 2));

  const curShift = await caller.pos.getCurrentShift({
    registerId: "a971434d-b80a-42f5-aee3-e4fe4cba74e9",
  });
  console.log("getCurrentShift result:", JSON.stringify(curShift, null, 2));

  process.exit(0);
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
