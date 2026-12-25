import type { ProxyNode, Target, Diagnostic } from "../model/types.js";
import { surgeCapabilities } from "./surge.js";
export { nodeIsTcpOnly } from "../model/protocols.js";
export function validateProxyOptions(
  node: ProxyNode,
  target: Pick<Target, "engine" | "id"> & Partial<Omit<Target, "engine" | "id">>,
  diagnostics: Diagnostic[],
): void {
  if (node.type === "hysteria2") {
    if (target.engine === "surge" && node.portHopping && node.via)
      diagnostics.push({
        severity: "error",
        code: "PROXY_OPTION_UNSUPPORTED",
        target: target.id,
        path: `proxies.${node.id}`,
        message: "Surge 端口跳跃不能与 underlying-proxy 同用",
      });
    return;
  }
  const tls = "tls" in node ? node.tls : undefined;
  const singBox = target.engine === "sing-box";
  if (
    node.type === "vless" &&
    !singBox &&
    target.engine !== "surge" &&
    (node.flow !== undefined ||
      node.packetEncoding !== undefined ||
      node.reality !== undefined ||
      node.utlsFingerprint !== undefined)
  )
    diagnostics.push({
      severity: "error",
      code: "PROXY_OPTION_UNSUPPORTED",
      target: target.id,
      path: `proxies.${node.id}`,
      message: "VLESS 扩展选项仅支持 sing-box",
    });
  if (target.engine !== "surge") {
    const surgeOptions = "surge" in node ? node.surge : undefined;
    const supportedUdpDeclaration =
      surgeOptions !== undefined &&
      Object.keys(surgeOptions).length === 1 &&
      "udpRelay" in surgeOptions &&
      surgeOptions.udpRelay === true &&
      (singBox
        ? ["trojan", "anytls", "shadowsocks", "socks5"].includes(node.type)
        : ["trojan", "shadowsocks", "socks5"].includes(node.type));
    const nonTrafficSurgeHint =
      node.type === "http" &&
      surgeOptions !== undefined &&
      Object.keys(surgeOptions).every((k) => k === "testUrl");
    if (
      (singBox && node.type === "anytls" && node.tcpFastOpen === true) ||
      (surgeOptions !== undefined && !supportedUdpDeclaration && !nonTrafficSurgeHint)
    )
      diagnostics.push({
        severity: "error",
        code: "PROXY_OPTION_UNSUPPORTED",
        target: target.id,
        path: `proxies.${node.id}`,
        message: "显式节点选项尚未实现此精确目标的编码",
      });
    return;
  }
  const name = "serverName" in node ? node.serverName : tls?.serverName;
  if (node.type === "vless") {
    const path = `proxies.${node.id}`;
    const unsupported = (field: string, message: string) =>
      diagnostics.push({
        severity: "error",
        code: "PROXY_OPTION_UNSUPPORTED",
        target: target.id,
        path: `${path}.${field}`,
        message,
      });

    if (node.packetEncoding === "packetaddr")
      unsupported("packetEncoding", "Surge VLESS 仅支持 XUDP");
    if (node.reality && node.transport)
      unsupported("transport", "Surge VLESS REALITY 不支持 WebSocket");
    if (node.reality && tls?.skipCertVerify === true)
      unsupported("tls.skipCertVerify", "Surge REALITY 由握手验证服务端");
    if (
      node.utlsFingerprint &&
      !node.reality &&
      !(
        tls &&
        (target.platform === "macos" || target.platform === "ios") &&
        target.version &&
        surgeCapabilities(target.platform, target.version).clientFingerprint
      )
    )
      unsupported(
        "utlsFingerprint",
        "Chrome 指纹需要启用 TLS 并使用 Surge Mac 6.13.0 或 iOS 6.1.0 及以上版本",
      );
    if (tls?.alpn && (node.reality || tls.alpn.some((value) => !/^[A-Za-z0-9._/-]+$/.test(value))))
      unsupported("tls.alpn", "Surge VLESS ALPN 必须能安全编码，且仅适用于普通 TLS");
  }
  if (name === "off" || (node.type !== "vless" && tls?.alpn !== undefined)) {
    diagnostics.push({
      severity: "error",
      code: "PROXY_OPTION_UNSUPPORTED",
      target: target.id,
      path: `proxies.${node.id}`,
      message: "Surge 编码不接受特殊 SNI off 或显式 ALPN；不会丢弃 TLS 选项",
    });
  }
}
