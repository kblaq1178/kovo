import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Tests never reach the real internet: the IPv6 echo (api6.ipify.org by default) is off here.
    // Tests that need IPv6 addresses set them explicitly.
    env: { IP_ECHO_V6_URL: "" },
  },
});
