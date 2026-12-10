import { defineConfig } from "vitest/config";

export default defineConfig({
  // Bind the test server to loopback: some containers have no `localhost`
  // entry in /etc/hosts and Vite would fail to start.
  server: { host: "127.0.0.1" },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
