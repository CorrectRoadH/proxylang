// @concord-file
// @concord-implements docs/feature/targets/format/surge.md
export const surgeVersions = {
  ios: ["5.22.0", "5.23.0", "6.0.0", "6.1.0"],
  macos: ["6.9.1", "6.10.0", "6.11.0", "6.12.0", "6.13.0"],
} as const;

export function surgeCapabilities(platform: keyof typeof surgeVersions, version: string) {
  const [major = NaN, minor = NaN, patch = NaN] = version.split(".").map(Number);
  function since(mac: string, ios: string) {
    const [x = NaN, y = NaN, z = NaN] = (platform === "macos" ? mac : ios).split(".").map(Number);
    return major > x || (major === x && (minor > y || (minor === y && patch >= z)));
  }
  return {
    ipRewrite: since("6.10.0", "5.23.0"),
    vless: since("6.12.0", "6.0.0"),
    clientFingerprint: since("6.13.0", "6.1.0"),
    reflectRemoved: since("6.13.0", "6.2.0"),
  };
}
