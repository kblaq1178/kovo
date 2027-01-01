import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Tests never reach the real internet: the IPv6 echo (api6.ipify.org by default) is off here.
    // Tests that need IPv6 addresses set them explicitly.
    // On-chain x402 settlement is off by default in tests: the mock chain has no contract at the real
    // address. Tests that exercise it deploy one on the mock chain and name it.
    env: { IP_ECHO_V6_URL: "", KOVO_X402_SETTLEMENT_ADDRESS: "none" },
  },
});
