import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/fs.ts"],
  format: ["esm"],
  dts: process.env.ANVIL_BUILD_DTS === "1",
  clean: true,
  sourcemap: true,
  target: "es2023",
});
