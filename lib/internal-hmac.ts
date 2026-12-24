import { createHmac, timingSafeEqual } from "crypto";

export const INTERNAL_TIMESTAMP_HEADER = "x-zf-timestamp";
export const INTERNAL_SIGNATURE_HEADER = "x-zf-signature";
export const INTERNAL_SKEW_SECONDS = 60;

export function signInternalRequest(
  secret: string,
  timestamp: string,
  body: string | Buffer,
): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(body)
    .digest("hex");
}

export function verifyInternalRequest(options: {
  secret: string | undefined;
  timestampHeader: string | string[] | undefined;
  signatureHeader: string | string[] | undefined;
  body: string | Buffer;
  nowSeconds?: number;
  skewSeconds?: number;
}): { ok: true } | { ok: false; error: string } {
  const secret = options.secret;
  if (!secret) {
    return { ok: false, error: "Internal secret is not configured" };
  }

  const timestamp = headerValue(options.timestampHeader);
  const signature = headerValue(options.signatureHeader);
  if (!timestamp || !signature) {
    return { ok: false, error: "Missing signature" };
  }

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) {
    return { ok: false, error: "Invalid timestamp" };
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const skew = options.skewSeconds ?? INTERNAL_SKEW_SECONDS;
  if (Math.abs(now - ts) > skew) {
    return { ok: false, error: "Timestamp outside replay window" };
  }

  const expected = signInternalRequest(secret, timestamp, options.body);
  const expectedBuf = Buffer.from(expected, "hex");
  const actualBuf = Buffer.from(signature, "hex");
  if (
    expectedBuf.length === 0 ||
    expectedBuf.length !== actualBuf.length ||
    !timingSafeEqual(expectedBuf, actualBuf)
  ) {
    return { ok: false, error: "Invalid signature" };
  }

  return { ok: true };
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}
