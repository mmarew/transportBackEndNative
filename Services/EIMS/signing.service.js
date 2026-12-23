"use strict";

const fs = require("fs");
const crypto = require("crypto");
const AppError = require("../../Utils/AppError");
const logger = require("../../Utils/logger");
const config = require("../../Config/eims.config");

let cached = null;

const readPem = (filePath, label) => {
  if (!filePath) {
    throw new AppError(
      `${label} path is not configured (set env path)`,
      500,
    );
  }
  if (!fs.existsSync(filePath)) {
    throw new AppError(`${label} file not found at configured path`, 500);
  }
  return fs.readFileSync(filePath, "utf8");
};

const normalizeCertBase64 = (pem) => {
  // MoR samples include certificate PEM content/base64. Keep it simple and robust:
  // send Base64 of the PEM content without wrapping newlines issues.
  return Buffer.from(String(pem), "utf8").toString("base64");
};

const sortKeys = (value) => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.keys(value)
      .sort()
      .reduce((acc, key) => {
        acc[key] = sortKeys(value[key]);
        return acc;
      }, {});
  }
  return value;
};

// Canonical JSON: stable key order, no extra whitespace.
const canonicalize = (value) => JSON.stringify(sortKeys(value));

const loadMaterials = () => {
  if (cached) return cached;
  const certPem = readPem(config.certPath, "EIMS certificate");
  const keyPem = readPem(config.privateKeyPath, "EIMS private key");
  const privateKey = crypto.createPrivateKey({
    key: keyPem,
    passphrase: config.privateKeyPassphrase,
  });
  const publicKey = crypto.createPublicKey(certPem);
  cached = {
    certPem,
    certBase64: normalizeCertBase64(certPem),
    privateKey,
    publicKey,
  };
  return cached;
};

const getCertificateStatus = () => {
  const certExists = !!(config.certPath && fs.existsSync(config.certPath));
  const keyExists = !!(
    config.privateKeyPath && fs.existsSync(config.privateKeyPath)
  );
  return {
    configured: certExists && keyExists,
    certExists,
    keyExists,
    certPathConfigured: !!config.certPath,
    keyPathConfigured: !!config.privateKeyPath,
  };
};

const signRequestPayload = (requestPayload) => {
  const materials = loadMaterials();
  const canonical = canonicalize(requestPayload);
  // certificate_guideline.pdf: SHA512withRSA
  const signer = crypto.createSign("RSA-SHA512");
  signer.update(canonical, "utf8");
  signer.end();
  const signature = signer.sign(materials.privateKey).toString("base64");

  return {
    request: requestPayload,
    signature,
    certificate: materials.certBase64,
    canonical,
  };
};

const verifyMoRSignedObject = (signedObject) => {
  // Best-effort helper; MoR response signing details are not fully specified.
  try {
    if (!signedObject || typeof signedObject !== "object") return { verified: false };
    const { request, signature, certificate } = signedObject;
    if (!request || !signature || !certificate) return { verified: false };
    const certPem = Buffer.from(String(certificate), "base64").toString("utf8");
    const verifier = crypto.createVerify("RSA-SHA512");
    verifier.update(canonicalize(request), "utf8");
    verifier.end();
    const ok = verifier.verify(certPem, String(signature), "base64");
    return { verified: ok };
  } catch (error) {
    logger.warn("EIMS response signature verification failed", { error: error.message });
    return { verified: false, error: error.message };
  }
};

const redactForLog = (value) => {
  if (Array.isArray(value)) return value.map(redactForLog);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const key = k.toLowerCase();
      if (
        ["signature", "certificate", "privatekey", "password", "clientsecret", "apikey", "authorization"].includes(
          key.replace(/[^a-z]/g, ""),
        ) || key.includes("secret") || key.includes("token") || key.includes("password")
      ) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactForLog(v);
      }
    }
    return out;
  }
  if (typeof value === "string" && value.length > 1200) {
    return `${value.slice(0, 1200)}...[truncated]`;
  }
  return value;
};

module.exports = {
  canonicalize,
  signRequestPayload,
  getCertificateStatus,
  verifyMoRSignedObject,
  redactForLog,
};
