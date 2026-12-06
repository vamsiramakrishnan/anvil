import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/fs.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
  target: "es2023",
});
