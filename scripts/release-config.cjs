const fs = require("node:fs");
const path = "src-tauri/tauri.conf.json";
const config = JSON.parse(fs.readFileSync(path, "utf8"));
const required = ["UPDATER_PUBLIC_KEY", "TAURI_SIGNING_PRIVATE_KEY"];
if (process.platform === "darwin") {
  required.push("APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD", "APPLE_ID", "APPLE_PASSWORD", "APPLE_TEAM_ID");
}
const missing = required.filter((name) => !process.env[name]?.trim());
if (missing.length) throw new Error("Falta configurar en GitHub: " + missing.join(", "));
const packageVersion = require("../package.json").version;
if (packageVersion !== config.version) throw new Error("Sincroniza la versión de package.json y tauri.conf.json.");
config.bundle.createUpdaterArtifacts = true;
config.plugins = {
  ...config.plugins,
  updater: {
    pubkey: process.env.UPDATER_PUBLIC_KEY.trim(),
    endpoints: ["https://github.com/VIVERO-comp/inventario/releases/latest/download/latest.json"],
    windows: { installMode: "passive" },
  },
};
fs.writeFileSync(path, JSON.stringify(config, null, 2) + "\n");
