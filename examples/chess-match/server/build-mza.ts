import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openMza, type Ed25519KeyPairHex } from "@mezon/capp-bundle";
import { buildProject, keygenCommand, runDoctor, signCommand } from "@mezon/capp-cli";

const here = path.dirname(fileURLToPath(import.meta.url));
const exampleDir = path.resolve(here, "../..");

async function main(): Promise<void> {
  const preDoctor = runDoctor(exampleDir);
  if (!preDoctor.ok) {
    console.error("Doctor check failed before build:");
    for (const f of preDoctor.findings) {
      console.error(`  [${f.severity}] ${f.code}: ${f.message}${f.file ? ` (${f.file})` : ""}`);
    }
    process.exit(1);
  }

  const distDir = path.join(exampleDir, "dist");
  fs.mkdirSync(distDir, { recursive: true });

  const built = await buildProject(exampleDir);
  const unsignedPath = built.mzaPath;
  const signedPath = path.join(distDir, `${built.manifest.id}.signed.mza`);
  const devKeyPath = path.join(distDir, "dev.key.json");

  let devKp: Ed25519KeyPairHex;
  if (fs.existsSync(devKeyPath)) {
    devKp = JSON.parse(fs.readFileSync(devKeyPath, "utf8")) as Ed25519KeyPairHex;
  } else {
    devKp = keygenCommand(devKeyPath);
  }

  signCommand({
    inputPath: unsignedPath,
    outPath: signedPath,
    devKeyPath,
  });

  const signedBytes = new Uint8Array(fs.readFileSync(signedPath));
  const verified = openMza(signedBytes, {
    trustedDeveloperKeys: new Map([[devKp.keyIdHex, devKp.publicKeyHex]]),
    requireDeveloperSig: true,
    requireRegistrySig: false,
  });

  const postDoctor = runDoctor(exampleDir);
  if (!postDoctor.ok) {
    console.error("Doctor check failed after build:");
    for (const f of postDoctor.findings) {
      console.error(`  [${f.severity}] ${f.code}: ${f.message}${f.file ? ` (${f.file})` : ""}`);
    }
    process.exit(1);
  }

  const unsignedSha = crypto.createHash("sha256").update(built.mzaBytes).digest("hex");
  const signedSha = crypto.createHash("sha256").update(signedBytes).digest("hex");

  console.log(
    JSON.stringify(
      {
        ok: true,
        id: verified.manifest.id,
        version: verified.manifest.version,
        doctorFindings: postDoctor.findings.length,
        unsignedMza: unsignedPath,
        unsignedBytes: built.mzaBytes.byteLength,
        unsignedSha256: unsignedSha,
        signedMza: signedPath,
        signedBytes: signedBytes.byteLength,
        signedSha256: signedSha,
        devKeyPath,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
