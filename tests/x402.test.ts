import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { AlphaSeller, ALPHA_PATH, ALPHA_DESCRIPTION, ALPHA_REASON } from "../src/lib/kovo/seller";
import { validateChallenge } from "../src/lib/kovo/paid-data";
import {
  AUTHORIZATION_FIELDS,
  decodeHeaderJson,
  encodeHeaderJson,
  signPayment,
  type PaymentChallenge,
} from "../src/lib/kovo/x402";

const payer = privateKeyToAccount(`0x${"42".repeat(32)}`);
const other = privateKeyToAccount(`0x${"43".repeat(32)}`);

async function challengeFrom(seller: AlphaSeller): Promise<PaymentChallenge> {
  const r = await seller.handle({ method: "GET", path: ALPHA_PATH, headers: {}, remoteAddress: "198.51.100.4" });
  expect(r.status).toBe(402);
  expect(r.headers["x-payment-required"]).toBe(r.headers["payment-required"]);
  return decodeHeaderJson<PaymentChallenge>(r.headers["x-payment-required"]!);
}

function pay(seller: AlphaSeller, auth: Record<string, unknown>) {
  return seller.handle({ method: "GET", path: ALPHA_PATH, headers: { "x-payment": encodeHeaderJson(auth) }, remoteAddress: "198.51.100.4" });
}

async function signed(c: PaymentChallenge, account = payer, claimed = account.address) {
  return { scheme: "eip712", payer: claimed, signature: await signPayment(account, c), nonce: c.nonce, expiry: c.expiry, mac: c.mac };
}

describe("x402/B402 seller", () => {
  it("issues an HTTP 402 challenge with every required term", async () => {
    const c = await challengeFrom(new AlphaSeller({ macKey: "k" }));
    expect(c).toMatchObject({ scheme: "eip712", chainId: 56, resource: ALPHA_PATH, description: ALPHA_DESCRIPTION, reason: ALPHA_REASON });
    expect(c.token).toBe("0x55d398326f99059fF775485246999027B3197955");
    for (const k of ["recipient", "amount", "nonce", "expiry", "mac"] as const) expect(c[k]).toBeTruthy();
  });

  it("accepts a valid signature and returns a verified signed-authorization receipt", async () => {
    const seller = new AlphaSeller({ macKey: "k" });
    const c = await challengeFrom(seller);
    const r = await pay(seller, await signed(c));
    expect(r.status).toBe(200);
    const body = JSON.parse(r.body);
    expect(body.receipt).toMatchObject({ settlement: "signed-authorization", verified: true, payer: payer.address, note: "Payments are signed but not settled." });
    expect(body.signal.pair).toBe("CAKE/WBNB");
  });

  it("accepts a challenge reconstructed from policy + MAC (stateless instance with the same key)", async () => {
    const c = await challengeFrom(new AlphaSeller({ macKey: "shared" }));
    const r = await pay(new AlphaSeller({ macKey: "shared" }), await signed(c));
    expect(r.status).toBe(200);
  });

  it("rejects a wrong signer", async () => {
    const seller = new AlphaSeller({ macKey: "k" });
    const c = await challengeFrom(seller);
    const r = await pay(seller, await signed(c, other, payer.address));
    expect(r.status).toBe(402);
    expect(JSON.parse(r.body).error).toBe("wrong-signer");
  });

  it("rejects an expired challenge", async () => {
    let now = Date.now();
    const seller = new AlphaSeller({ macKey: "k", ttlSeconds: 60, now: () => now });
    const c = await challengeFrom(seller);
    const auth = await signed(c);
    now += 61_000;
    expect(JSON.parse((await pay(seller, auth)).body).error).toBe("expired");
  });

  it("rejects tampered terms (expiry or MAC changed)", async () => {
    const seller = new AlphaSeller({ macKey: "k" });
    const c = await challengeFrom(seller);
    const auth = await signed(c);
    expect(JSON.parse((await pay(seller, { ...auth, expiry: auth.expiry + 3600 })).body).error).toBe("tampered-terms");
    expect(JSON.parse((await pay(seller, { ...auth, mac: `0x${"00".repeat(32)}` })).body).error).toBe("tampered-terms");
  });

  it("rejects a challenge it did not issue", async () => {
    const c = await challengeFrom(new AlphaSeller({ macKey: "other-key" }));
    const r = await pay(new AlphaSeller({ macKey: "k" }), await signed(c));
    expect(JSON.parse(r.body).error).toBe("unknown-challenge");
  });

  it("rejects a reused nonce", async () => {
    const seller = new AlphaSeller({ macKey: "k" });
    const c = await challengeFrom(seller);
    const auth = await signed(c);
    expect((await pay(seller, auth)).status).toBe(200);
    expect(JSON.parse((await pay(seller, auth)).body).error).toBe("nonce-reused");
  });

  it("records the caller IP, ignoring forwarding headers that only loopback hops added", async () => {
    const seller = new AlphaSeller({ macKey: "k", trustProxy: true });
    await seller.handle({ method: "GET", path: ALPHA_PATH, headers: { "x-forwarded-for": "127.0.0.1" }, remoteAddress: "::ffff:203.0.113.5" });
    expect(seller.observations.at(-1)).toMatchObject({ callerIp: "203.0.113.5", identifyingHeaders: {} });
    await seller.handle({ method: "GET", path: ALPHA_PATH, headers: { "x-forwarded-for": "198.51.100.9, 127.0.0.1" }, remoteAddress: "127.0.0.1" });
    expect(seller.observations.at(-1)?.callerIp).toBe("198.51.100.9");
  });
});

describe("forwarding headers: trusted only when configured", () => {
  it("by default, the caller IP is the connection's peer and X-Forwarded-For counts as a caller header", async () => {
    const seller = new AlphaSeller({ macKey: "k" });
    const r = await seller.handle({ method: "GET", path: ALPHA_PATH, headers: { "x-forwarded-for": "198.51.100.73" }, remoteAddress: "::ffff:127.0.0.1" });
    expect(JSON.parse(r.body).forwardedHeaders).toBe("not-trusted");
    expect(seller.observations.at(-1)).toMatchObject({ callerIp: "127.0.0.1", forwardedHeaders: "not-trusted", identifyingHeaders: { "x-forwarded-for": "198.51.100.73" } });
  });

  it("configured behind a tunnel or host: the caller IP comes from X-Forwarded-For, which is not a caller header", async () => {
    const seller = new AlphaSeller({ macKey: "k", trustProxy: true });
    const r = await seller.handle({ method: "GET", path: ALPHA_PATH, headers: { "x-forwarded-for": "198.51.100.73, 127.0.0.1" }, remoteAddress: "127.0.0.1" });
    expect(JSON.parse(r.body).forwardedHeaders).toBe("trusted");
    expect(seller.observations.at(-1)).toMatchObject({ callerIp: "198.51.100.73", forwardedHeaders: "trusted", identifyingHeaders: {} });
  });

  it("loopback-only forwarding headers never count, either way", async () => {
    const seller = new AlphaSeller({ macKey: "k" });
    await seller.handle({ method: "GET", path: ALPHA_PATH, headers: { "x-forwarded-for": "127.0.0.1" }, remoteAddress: "127.0.0.1" });
    expect(seller.observations.at(-1)?.identifyingHeaders).toEqual({});
  });
});

describe("agent-side checks before signing", () => {
  it("refuses unexpected terms", () => {
    const base = { scheme: "eip712", chainId: 56, token: "0x55d398326f99059fF775485246999027B3197955", recipient: payer.address, amount: "100", expiry: Math.floor(Date.now() / 1000) + 60, resource: "/api/v1/alpha" } as unknown as PaymentChallenge;
    const url = "https://seller.example/api/v1/alpha";
    expect(validateChallenge(base, url, 1000n, Date.now())).toBeNull();
    expect(validateChallenge({ ...base, amount: "5000" }, url, 1000n, Date.now())).toMatch(/exceeds/);
    expect(validateChallenge({ ...base, chainId: 1 }, url, 1000n, Date.now())).toMatch(/chainId/);
    expect(validateChallenge({ ...base, resource: "/other" }, url, 1000n, Date.now())).toMatch(/different resource/);
    expect(validateChallenge({ ...base, expiry: 1 }, url, 1000n, Date.now())).toMatch(/expired/);
  });

  it("the Kovo authorization has exactly six fields", () => {
    expect([...AUTHORIZATION_FIELDS]).toEqual(["scheme", "payer", "signature", "nonce", "expiry", "mac"]);
  });
});
