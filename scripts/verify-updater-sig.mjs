import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * 解析 Base64 编码的 Tauri/Minisign 公钥
 */
export function decodeMinisignPubkey(pubkeyB64) {
  const raw = Buffer.from(pubkeyB64, "base64").toString("utf8").trim();
  const lines = raw.split(/\r?\n/);
  if (lines.length < 2) {
    throw new Error("Invalid updater pubkey format");
  }
  const bytes = Buffer.from(lines[1].trim(), "base64");
  if (bytes.length !== 42) {
    throw new Error(`Invalid updater pubkey payload length: ${bytes.length}`);
  }
  return {
    alg: bytes.subarray(0, 2).toString("ascii"),
    keyId: bytes.subarray(2, 10),
    edPubBytes: bytes.subarray(10, 42),
  };
}

/**
 * 解析 Base64 编码的 Tauri/Minisign 签名文件
 */
export function decodeMinisignSignature(sigB64) {
  const raw = Buffer.from(sigB64, "base64").toString("utf8").trim();
  const lines = raw.split(/\r?\n/);
  if (lines.length < 2) {
    throw new Error("Invalid .exe.sig format");
  }
  const bytes = Buffer.from(lines[1].trim(), "base64");
  if (bytes.length !== 74) {
    throw new Error(`Invalid updater signature payload length: ${bytes.length}`);
  }
  return {
    alg: bytes.subarray(0, 2).toString("ascii"),
    keyId: bytes.subarray(2, 10),
    edSigBytes: bytes.subarray(10, 74),
  };
}

/**
 * 使用 Tauri 配置公钥验证产物签名（支持 Blake2b-512 预哈希 ED 与纯 Ed25519 Ed）
 */
export function verifyMinisignSignature(pubkeyB64, sigB64, data) {
  const pub = decodeMinisignPubkey(pubkeyB64);
  const sig = decodeMinisignSignature(sigB64);

  if (!pub.keyId.equals(sig.keyId)) {
    throw new Error(
      `Updater key ID mismatch: pubkey=${pub.keyId.toString("hex")}, sig=${sig.keyId.toString("hex")}`
    );
  }

  const keyObj = crypto.createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, pub.edPubBytes]),
    format: "der",
    type: "spki",
  });

  const payload = sig.alg === "ED" ? crypto.createHash("blake2b512").update(data).digest() : data;
  const ok = crypto.verify(null, payload, keyObj, sig.edSigBytes);
  if (!ok) {
    throw new Error("Updater signature self-check FAILED against tauri.conf.json pubkey!");
  }

  return {
    ok: true,
    alg: sig.alg,
    keyIdHex: pub.keyId.toString("hex"),
  };
}

/**
 * 将 Git 提交标题清洗为用户可读的更新日志（过滤内部 chore/ci/test 提交并剥离前缀），并附带可追溯构建信息
 */
export function formatReleaseNotes(gitLogOutput, version, meta) {
  const userFacing = (gitLogOutput || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*-\s*/, "").trim())
    .filter((line) => line.length > 0)
    .filter((line) => !/^(chore|ci|test|build|style|refactor)(\([^)]*\))?:/i.test(line))
    .map((line) => line.replace(/^(feat|fix|perf|docs)(\([^)]*\))?:\s*/i, "").trim())
    .filter((line, idx, arr) => line.length > 0 && arr.indexOf(line) === idx)
    .slice(0, 6);

  const header =
    userFacing.length === 0
      ? `条码工坊 v${version} 包含体验优化与稳定性提升，建议升级。`
      : `条码工坊 v${version} 更新内容：\n${userFacing.map((item) => `- ${item}`).join("\n")}`;

  const traceParts = [];
  if (meta?.commit) traceParts.push(`构建提交：${meta.commit}`);
  if (meta?.pubkeyId) traceParts.push(`验签公钥：${meta.pubkeyId}`);
  if (traceParts.length === 0) return header;

  return `${header}\n\n${traceParts.join(" · ")}`;
}

export function runCli() {
  const nsisDir = "src-tauri/target/release/bundle/nsis";
  const files = fs.readdirSync(nsisDir);
  const sigFile = files.find((f) => f.endsWith(".exe.sig"));
  if (!sigFile) throw new Error("Missing .exe.sig updater artifact");
  const exeFile = sigFile.slice(0, -4);
  if (/[^\x20-\x7E]/.test(exeFile)) {
    throw new Error(`Updater setup filename must be ASCII-only, got: ${exeFile}`);
  }
  const exePath = path.join(nsisDir, exeFile);
  const sigB64 = fs.readFileSync(path.join(nsisDir, sigFile), "utf8").trim();

  const tauriConf = JSON.parse(fs.readFileSync("src-tauri/tauri.conf.json", "utf8"));
  const pubkeyB64 = tauriConf.plugins?.updater?.pubkey;
  if (!pubkeyB64) throw new Error("Missing plugins.updater.pubkey in tauri.conf.json");

  const exeData = fs.readFileSync(exePath);
  const verified = verifyMinisignSignature(pubkeyB64, sigB64, exeData);
  const displayKeyId = Buffer.from(verified.keyIdHex, "hex").reverse().toString("hex").toUpperCase();
  console.log(`Updater signature verified successfully (alg=${verified.alg}, keyId=${displayKeyId}).`);

  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  const tag = process.env.RELEASE_TAG;
  const repo = process.env.GITHUB_REPOSITORY;

  let gitLog = "";
  let commitShort = (process.env.GITHUB_SHA || "").slice(0, 7);
  try {
    gitLog = execSync("git log -n 12 --pretty=format:\"%s\"", { encoding: "utf8" }).trim();
    if (!commitShort) {
      commitShort = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
    }
  } catch {
    gitLog = "";
  }

  const manifest = {
    version: pkg.version,
    notes: formatReleaseNotes(gitLog, pkg.version, {
      commit: commitShort,
      pubkeyId: displayKeyId,
    }),
    pub_date: new Date().toISOString(),
    platforms: {
      "windows-x86_64": {
        signature: sigB64,
        url: `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(exeFile)}`,
      },
    },
  };

  fs.writeFileSync(path.join(nsisDir, "latest.json"), JSON.stringify(manifest, null, 2));
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(currentFile)) {
  runCli();
}
