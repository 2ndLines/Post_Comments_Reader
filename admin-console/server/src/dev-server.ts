import { serve } from "@hono/node-server";
import { createAdminApp } from "./app.ts";
import { RegionCodeSchema } from "./domain/contracts.ts";

const parsedRegion = RegionCodeSchema.safeParse(process.env.ADMIN_REGION ?? "CN-Region");
const serverRegion = parsedRegion.success ? parsedRegion.data : "CN-Region";

const parsedPort = Number.parseInt(process.env.ADMIN_PORT ?? process.env.PORT ?? "8791", 10);
const listenPort = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 8791;

const app = createAdminApp({
  config: {
    serverRegion,
  },
});

serve(
  {
    fetch: app.fetch,
    hostname: "127.0.0.1",
    port: listenPort,
  },
  (info) => {
    console.log(
      `[@pcr/admin-server] Isolated Regional Governance Gateway listening on http://127.0.0.1:${info.port} (region=${serverRegion})`,
    );
  },
);
