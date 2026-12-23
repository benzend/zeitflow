import {
  signInternalRequest,
  verifyInternalRequest,
} from "@/lib/internal-hmac";

describe("internal HMAC", () => {
  const secret = "test-secret";
  const body = '{"executionId":1}';
  const now = 1_700_000_000;

  it("accepts a signature inside the replay window", () => {
    const timestamp = String(now);
    const signature = signInternalRequest(secret, timestamp, body);
    expect(
      verifyInternalRequest({
        secret,
        timestampHeader: timestamp,
        signatureHeader: signature,
        body,
        nowSeconds: now,
      }),
    ).toEqual({ ok: true });
  });

  it("rejects a stale timestamp", () => {
    const timestamp = String(now - 120);
    const signature = signInternalRequest(secret, timestamp, body);
    const result = verifyInternalRequest({
      secret,
      timestampHeader: timestamp,
      signatureHeader: signature,
      body,
      nowSeconds: now,
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a bad signature", () => {
    const result = verifyInternalRequest({
      secret,
      timestampHeader: String(now),
      signatureHeader: "00".repeat(32),
      body,
      nowSeconds: now,
    });
    expect(result.ok).toBe(false);
  });
});
