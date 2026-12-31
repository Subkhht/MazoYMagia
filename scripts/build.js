const fs = require("node:fs/promises");
const path = require("node:path");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..");
const output = path.join(root, "dist");

async function build() {
  await fs.mkdir(output, { recursive: true });
  await Promise.all([
    fs.copyFile(path.join(root, "public", "index.html"), path.join(output, "index.html")),
    fs.copyFile(path.join(root, "public", "style.css"), path.join(output, "style.css")),
    fs.copyFile(path.join(root, "public", "favicon.svg"), path.join(output, "favicon.svg")),
    fs.cp(path.join(root, "public", "Sprites"), path.join(output, "Sprites"), { recursive: true }),
    fs.writeFile(
      path.join(output, "config.js"),
      `window.MAZO_CONFIG = Object.freeze(${JSON.stringify({
        supabaseUrl: process.env.SUPABASE_URL || "",
        publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY || "",
      })});`
    ),
    fs.writeFile(path.join(output, ".nojekyll"), ""),
  ]);
  await esbuild.build({
    entryPoints: [path.join(root, "public", "app.js")],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["es2022"],
    outfile: path.join(output, "app.js"),
  });
}

build().catch((error) => {
  console.error("No se pudo compilar la aplicación:", error);
  process.exitCode = 1;
});
