import fs from "node:fs";
import path from "node:path";
import {
  generateEd25519KeyPair,
  signMza,
  type Ed25519KeyPairHex,
} from "@mezon/capp-bundle";

export function keygenCommand(outPath?: string): Ed25519KeyPairHex {
  const kp = generateEd25519KeyPair();
  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(kp, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    fs.chmodSync(outPath, 0o600);
  }
  return kp;
}

export interface SignCommandOptions {
  inputPath: string;
  outPath?: string;
  devKeyPath?: string;
  registryKeyPath?: string;
}

export function signCommand(opts: SignCommandOptions): string {
  const raw = new Uint8Array(fs.readFileSync(opts.inputPath));
  let devKp: Ed25519KeyPairHex | undefined;
  let regKp: Ed25519KeyPairHex | undefined;

  if (opts.devKeyPath) {
    devKp = JSON.parse(fs.readFileSync(opts.devKeyPath, "utf8")) as Ed25519KeyPairHex;
  }
  if (opts.registryKeyPath) {
    regKp = JSON.parse(fs.readFileSync(opts.registryKeyPath, "utf8")) as Ed25519KeyPairHex;
  }

  const signed = signMza(raw, {
    developerPrivateKeyHex: devKp?.privateKeyHex,
    developerPublicKeyHex: devKp?.publicKeyHex,
    registryPrivateKeyHex: regKp?.privateKeyHex,
    registryPublicKeyHex: regKp?.publicKeyHex,
  });

  const outPath = opts.outPath ?? opts.inputPath;
  fs.writeFileSync(outPath, signed);
  return outPath;
}
