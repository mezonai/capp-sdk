#!/usr/bin/env node
import { createStudioServer } from "./studio-server.js";

function parseArgs(): { port: number; host: string; publicUrl?: string; dataDir?: string } {
  let port = Number(process.env.PORT ?? 4330);
  let host = process.env.HOST ?? "127.0.0.1";
  let publicUrl = process.env.PUBLIC_URL;
  let dataDir = process.env.STUDIO_DATA_DIR;

  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--port" && argv[i + 1]) port = Number(argv[++i]);
    else if (a === "--host" && argv[i + 1]) host = argv[++i]!;
    else if (a === "--public-url" && argv[i + 1]) publicUrl = argv[++i];
    else if (a === "--data-dir" && argv[i + 1]) dataDir = argv[++i];
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) port = 4330;
  return { port, host, publicUrl, dataDir };
}

async function main(): Promise<void> {
  const args = parseArgs();
  const studio = createStudioServer({
    port: args.port,
    host: args.host,
    publicUrl: args.publicUrl,
    dataDir: args.dataDir,
  });
  const localUrl = await studio.listen(args.port, args.host);

  console.log("");
  console.log("  Mezon Capp Studio — Signed .mza Builder & Mobile QR Generator");
  console.log(`  Local URL:   ${localUrl}/`);
  console.log(`  Health:      ${localUrl}/health`);
  for (const lan of studio.lanUrls) {
    console.log(`  LAN (Phone): ${lan}/`);
  }
  if (args.publicUrl) {
    console.log(`  Public URL:  ${args.publicUrl}/`);
  }
  console.log("");

  const shutdown = async () => {
    await studio.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
