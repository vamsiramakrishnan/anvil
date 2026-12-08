import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", legacy: "src/legacy/index.ts" },
  format: ["esm"],
  dts: process.env.ANVIL_BUILD_DTS === "1",
  clean: true,
  sourcemap: true,
  target: "es2023",
});
