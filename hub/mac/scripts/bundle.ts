// Builds the Mac app (MA03): one bundle for Apple silicon and Intel Macs, signed ad hoc, at hub/mac/dist/imprnt Hub.app.
//   bun hub/mac/scripts/bundle.ts
import { chmodSync, cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { linesSwift, LINES_FILE } from "./lines.ts";
import hubPackage from "../../package.json";

const MAC = join(import.meta.dir, "..");
const APP = join(MAC, "dist", "imprnt Hub.app");
const NAME = "imprnt Hub";

const run = (args: string[]) => {
  const p = Bun.spawnSync(args, { cwd: MAC, stdout: "inherit", stderr: "inherit" });
  if (p.exitCode !== 0) throw new Error(`${args.join(" ")} ended with ${p.exitCode}`);
};

// The app's words are the catalog's, as of this build.
writeFileSync(LINES_FILE, linesSwift());
run(["swift", "build", "-c", "release", "--arch", "arm64", "--arch", "x86_64", "--product", "HubApp"]);
const built = Bun.spawnSync(["swift", "build", "-c", "release", "--arch", "arm64", "--arch", "x86_64", "--show-bin-path"], { cwd: MAC }).stdout.toString().trim();

rmSync(APP, { recursive: true, force: true });
mkdirSync(join(APP, "Contents", "MacOS"), { recursive: true });
mkdirSync(join(APP, "Contents", "Resources"), { recursive: true });
cpSync(join(built, "HubApp"), join(APP, "Contents", "MacOS", NAME));
chmodSync(join(APP, "Contents", "MacOS", NAME), 0o755);
// The Board's teal as the app's accent, light and dark (MA13): every control, link and selection the Mac tints.
run(["xcrun", "actool", join(MAC, "Assets.xcassets"), "--compile", join(APP, "Contents", "Resources"), "--platform", "macosx",
  "--minimum-deployment-target", "14.0", "--accent-color", "AccentColor", "--output-partial-info-plist", join(MAC, ".build", "assets.plist")]);

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>dev.imprnt.hub-app</string>
  <key>CFBundleName</key><string>${NAME}</string>
  <key>CFBundleDisplayName</key><string>${NAME}</string>
  <key>CFBundleExecutable</key><string>${NAME}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${hubPackage.version}</string>
  <key>CFBundleVersion</key><string>${hubPackage.version}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAccentColorName</key><string>AccentColor</string>
  <key>NSSupportsAutomaticTermination</key><false/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <!-- The Board serves plain HTTP on its Tailscale address, which Tailscale encrypts end to end. Local networking alone
         does not cover a Tailscale address (100.64.0.0/10): App Transport Security refuses it, so plain loads are allowed. -->
    <key>NSAllowsArbitraryLoads</key><true/>
  </dict>
</dict>
</plist>
`;
writeFileSync(join(APP, "Contents", "Info.plist"), plist);
run(["codesign", "-s", "-", "--force", "--timestamp=none", APP]);
process.stdout.write(`${APP}\n`);
