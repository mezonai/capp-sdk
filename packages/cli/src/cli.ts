#!/usr/bin/env node
import path from "node:path";
import { buildProject } from "./commands/build.js";
import { startDevServer } from "./commands/dev.js";
import { runDoctor } from "./commands/doctor.js";
import { initProject } from "./commands/init.js";
import { keygenCommand, signCommand } from "./commands/sign.js";

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const [, , cmd, ...args] = process.argv;
  const cwd = process.cwd();

  switch (cmd) {
    case "init": {
      const target = path.resolve(cwd, args[0] ?? ".");
      const appId = getArg(args, "--id") ?? "ai.mezon.sample-app";
      initProject(target, appId);
      console.log(`Initialized capp in ${target}`);
      break;
    }
    case "build": {
      const dir = path.resolve(cwd, args[0] && !args[0].startsWith("-") ? args[0] : ".");
      const out = getArg(args, "--out");
      const res = await buildProject(dir, out);
      console.log(`Built ${res.mzaPath} (${res.mzaBytes.byteLength} bytes)`);
      break;
    }
    case "keygen": {
      const out = getArg(args, "--out");
      const kp = keygenCommand(out);
      console.log(JSON.stringify(kp, null, 2));
      break;
    }
    case "sign": {
      const inputPath = path.resolve(cwd, args[0] ?? "");
      const outPath = getArg(args, "--out");
      const devKeyPath = getArg(args, "--dev-key");
      const registryKeyPath = getArg(args, "--registry-key");
      const finalPath = signCommand({ inputPath, outPath, devKeyPath, registryKeyPath });
      console.log(`Signed ${finalPath}`);
      break;
    }
    case "doctor": {
      const dir = path.resolve(cwd, args[0] ?? ".");
      const report = runDoctor(dir);
      for (const f of report.findings) {
        console.log(`[${f.severity.toUpperCase()}] ${f.code}${f.file ? ` (${f.file})` : ""}: ${f.message}`);
      }
      if (!report.ok) process.exit(1);
      console.log("Doctor passed with 0 errors.");
      break;
    }
    case "dev": {
      const dir = path.resolve(cwd, args[0] && !args[0].startsWith("-") ? args[0] : ".");
      const port = Number(getArg(args, "--port") ?? "4310");
      const handle = await startDevServer(dir, port, port + 1);
      console.log(`Host simulator: ${handle.hostUrl}`);
      console.log(`Bundle URL: ${handle.hostUrl}/app.mza`);
      console.log(`Cross-origin sandbox iframe: ${handle.sandboxUrl}`);
      break;
    }
    default:
      console.error("Usage: mezon-sdk <init|build|keygen|sign|doctor|dev> [args]");
      process.exit(cmd ? 1 : 0);
  }
}

const isMain = process.argv[1]?.endsWith("cli.js") || process.argv[1]?.endsWith("mezon-sdk");
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
