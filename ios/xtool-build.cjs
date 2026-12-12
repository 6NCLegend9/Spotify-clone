// Windows build for xtool 2. The Apple asset catalog stays intact for Xcode.
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const sharp = require("sharp");

const distribution = process.env.HEYKASA_WSL_DISTRO || "HeyKasa-iOS";
const build = path.join(__dirname, "build");
const objectID = (text) => createHash("sha256").update(text).digest("hex").slice(0, 24).toUpperCase();

async function prepare(stage) {
  for (const name of ["HeyKasa", "HeyKasa.xcodeproj"]) {
    fs.cpSync(path.join(__dirname, name), path.join(stage, name), {
      recursive: true,
      filter: (file) => !["Assets.xcassets", "xcuserdata", "DerivedData"].includes(path.basename(file)),
    });
  }
  const resources = path.join(stage, "HeyKasa", "Resources");
  const catalog = path.join(__dirname, "HeyKasa", "Resources", "Assets.xcassets");
  const images = [];
  for (const folder of fs.readdirSync(catalog).filter((name) => name.endsWith(".imageset"))) {
    const dir = path.join(catalog, folder);
    const set = JSON.parse(fs.readFileSync(path.join(dir, "Contents.json"), "utf8"));
    for (const image of set.images.filter((item) => item.filename)) {
      const suffix = image.scale === "1x" ? "" : "@" + image.scale;
      const name = path.basename(folder, ".imageset") + suffix + ".png";
      fs.copyFileSync(path.join(dir, image.filename), path.join(resources, name));
      images.push(name);
    }
  }
  for (const scale of [2, 3]) {
    const name = "AppIcon60x60@" + scale + "x.png";
    await sharp(path.join(catalog, "AppIcon.appiconset", "AppIcon.png"))
      .resize(60 * scale, 60 * scale).removeAlpha().png().toFile(path.join(resources, name));
    images.push(name);
  }

  // Replace the two catalog objects and their group/build phase references in the copy.
  const project = path.join(stage, "HeyKasa.xcodeproj", "project.pbxproj");
  const text = fs.readFileSync(project, "utf8");
  const fileID = text.match(/([A-F0-9]{24}) \/\* Assets\.xcassets \*\/ = /)?.[1];
  const buildID = text.match(/([A-F0-9]{24}) \/\* Assets\.xcassets in Resources \*\/ = /)?.[1];
  if (!fileID || !buildID) throw Error("Could not find the asset catalog in the project");
  const updated = text.split(/\r?\n/).flatMap((line) => {
    if (line.includes("ASSETCATALOG_COMPILER_")) return [];
    if (!line.includes("Assets.xcassets")) return [line];
    return images.map((name) => line
      .replaceAll(fileID, objectID("file/" + name))
      .replaceAll(buildID, objectID("build/" + name))
      .replaceAll("Assets.xcassets", name).replace("folder.assetcatalog", "image.png"));
  }).join("\n");
  if (updated.includes(fileID) || updated.includes(buildID)) throw Error("Incomplete asset conversion");
  fs.writeFileSync(project, updated);
  const plist = path.join(stage, "HeyKasa", "Info.plist");
  let mediaOrigin = "";
  if (process.env.HEYKASA_MEDIA_ORIGIN) {
    const u = new URL(process.env.HEYKASA_MEDIA_ORIGIN);
    if (u.protocol !== "https:" || !/^[a-z0-9.-]+\.ts\.net$/.test(u.hostname) ||
        u.port !== "9443" || u.username || u.password || u.pathname !== "/" || u.search || u.hash) {
      throw Error("Expected a private Tailscale HTTPS origin on port 9443");
    }
    mediaOrigin = u.origin;
  }
  const info = fs.readFileSync(plist, "utf8")
    .replace("$(HEYKASA_MEDIA_ORIGIN)", mediaOrigin)
    .replace(/\s*<key>UIColorName<\/key>\s*<string>LaunchNavy<\/string>/, "")
    .replace("<key>UILaunchScreen</key>", [
      "<key>CFBundleIcons</key><dict><key>CFBundlePrimaryIcon</key><dict>",
      "<key>CFBundleIconFiles</key><array><string>AppIcon60x60</string></array>",
      "</dict></dict><key>UILaunchScreen</key>",
    ].join("\n"));
  fs.writeFileSync(plist, info);
  fs.writeFileSync(path.join(stage, "xtool.yml"), "version: 1\nproject: HeyKasa.xcodeproj\nscheme: HeyKasa\nskipLSP: true\n");
}

async function main() {
  fs.mkdirSync(build, { recursive: true });
  const stage = fs.mkdtempSync(path.join(build, "xtool-"));
  await prepare(stage);
  // Build on the Linux filesystem so compiler caches and symlinks work normally.
  const commands = [
    "set -euo pipefail",
    "stage=$PWD",
    'work=$(mktemp -d "$HOME/HeyKasa-build.XXXXXXXX")',
    'cp -r HeyKasa HeyKasa.xcodeproj xtool.yml "$work/"',
    'cd "$work"',
    "find HeyKasa HeyKasa.xcodeproj -type f -exec chmod 0644 {} +",
    "xtool dev build --configuration release --scheme HeyKasa --ipa",
    "unzip -tq xtool/HeyKasa.ipa",
    "if unzip -Z1 xtool/HeyKasa.ipa | grep -E '/(Sound[012][.]m4a|Cover[012](@[23]x)?[.]png)$'; then echo 'Unexpected sample assets'; exit 1; fi",
    'if test -s HeyKasa/Resources/Catalog/Catalog.sqlite; then unzip -p xtool/HeyKasa.ipa Payload/HeyKasa.app/Catalog/Catalog.sqlite | cmp - HeyKasa/Resources/Catalog/Catalog.sqlite; fi',
    'cp xtool/HeyKasa.ipa "$stage/HeyKasa-unsigned.ipa"',
    'echo "Linux build at $work"',
  ].join("\n");
  execFileSync("wsl.exe", ["-d", distribution, "--cd", stage, "--exec", "bash", "-lc", commands],
    { stdio: "inherit", windowsHide: true });
  const target = path.join(build, "HeyKasa-unsigned.ipa");
  fs.copyFileSync(path.join(stage, "HeyKasa-unsigned.ipa"), target);
  console.log("Unsigned IPA for local signing at " + target);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
