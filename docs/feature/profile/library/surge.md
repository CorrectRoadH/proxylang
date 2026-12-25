# Surge Profile 设置与隧道

支持的 macOS 和 iOS 版本见[目标目录](../../targets/README.md#支持的目标)。`surge` 是普通严格对象，接受 `general`、`extraGeneral`、`hosts`、`managed`、`ipRewrite`。节点和隧道列入 Profile 的 `proxies`；分组、路由和 fallback 使用对象引用。

## General 与 Host

`general` 接受单对象或嵌套片段数组，按深度优先、从左到右浅合并；后者整键覆盖，数组不拼接、嵌套对象不深合并，键顺序遵循对象浅合并顺序。每个片段独立校验，非法值不能被后面的覆盖掩盖。

| General 字段 | 接受值 |
| --- | --- |
| `udp-policy-not-supported-behaviour` | `REJECT`、`DIRECT` |
| `loglevel` | `verbose`、`info`、`notify`、`warning` |
| `dns-server` | `system`、IP 或 IP:port 的非空列表 |
| `encrypted-dns-server` | https/h3/quic/tls/tcp DNS URL 的非空列表 |
| `show-error-page-for-reject`、`exclude-simple-hostnames`、`ipv6`、`bypass-system`、`replica` | boolean |
| `http-api-web-dashboard`、`http-api-mcp`、`proxy-restricted-to-lan` | boolean |
| `internet-test-url` | HTTP(S) URL，无认证或 fragment |
| `skip-proxy` | 域名模式、IP 或 CIDR 的非空列表 |
| `ipv6-vif` | `auto`、`always`、`disabled` |
| `tls-provider` | `default`、`openssl` |
| `tun-included-routes` | IPv4 或 IPv6 CIDR 非空列表 |
| `bypass-tun` | CIDR 非空列表 |
| `always-real-ip` | 域名模式非空列表 |
| `http-api`、`external-controller-access` | `{ password: SecretRef, listen: IP:port }` |
| `hijack-dns` | IP、IP:port、`*` 或 `*:port` 的非空列表 |
| `http-listen`、`socks5-listen` | IP 或 IP:port |

列表最多 1000 项，地址端口均受类型校验，拒绝控制字符和原生语法注入。iOS 拒绝 macOS 专属的 `bypass-system`、`replica`、`tls-provider`、`bypass-tun`、`external-controller-access`，也拒绝 processName、MAC 条件。

`extraGeneral` 为尚未纳入强类型表的 Surge `[General]` 透传开关提供显式逃生舱，同样接受嵌套片段数组并按顺序浅合并，输出在 `[General]` 末尾。键须匹配 `^[a-z][a-z0-9-]{0,127}$` 且不得与已受管的 `general` 字段重名（避免绕过类型、平台或秘密校验）；值只接受布尔值、有限数字、非空安全字符串或非空标量列表（每项无逗号或控制字符），不接受对象或秘密引用。每个声明键在编译时输出 `UNVERIFIED_SURGE_OPTION` warning，由原生客户端或 `--check` 验收其版本支持。

`hosts` 接受 `SurgeHost` 的嵌套片段，条目为 `{ pattern, address?, server? }`，address 与 server 至少一个。pattern 支持原生域名 glob；address 为 IP 或域名别名；server 为单个或 1–100 个互不重复的 system、IP DNS 或加密 DNS 列表。顺序保留，不覆盖或去重。与通用 `dns` 的合并及冲突见[DNS 规则](conditions.md#dns-规则)。

## IP Rewrite {#ip-rewrite}

在设备的 Surge Profile 中声明 `surge.ipRewrite`，让 Surge 按目标地址处理进入 VIF 的流量。每项为 `{ target, action }`，目标可为 IPv4 或 IPv6 地址或 CIDR，动作可为 `reflect`、`reject` 或 `drop`。匹配按声明顺序进行，首条命中生效。非空数组要求 Surge iOS 5.23.0 或 macOS 6.10.0 起的版本，并须使用 SDK 支持的精确目标。非法目标或动作在构建检查时报告错误。

以下 SideStore 示例适用于 iOS 6.0.0 目标。Mac 6.13.0 起和 iOS 6.2.0 起，客户端接受但忽略 `reflect`。proxylang 会拒绝为这些版本生成含 `reflect` 的配置，详见[版本差异](../../targets/format/surge-versions.md)。

```ts
surge: {
  general: {
    "ipv6-vif": "disabled",
    "tun-included-routes": ["10.7.0.1/32"],
  },
  ipRewrite: [{ target: "10.7.0.1", action: "reflect" }],
}
```

生成的配置将指定地址路由至 VIF，再由 Surge 回环至设备自身。生成结果测试覆盖 iOS 和 macOS，实际回环由设备验收。[Surge IP Rewrite 手册](https://manual.nssurge.com/features/ip-rewrite.html)

## 托管配置

`managed` 为 `{ url, query?, intervalSeconds, strict }`。URL 为 HTTP(S)，不能含 query、fragment 或认证；query 是字符串或秘密引用的字典，用标准 URL 编码，不用生成后替换。query 键以字母开头，只含字母数字、下划线、连字符，最长 128；字符串值最长 4096。intervalSeconds 是 60–2147483647 的整数，strict 是 boolean。

托管 URL 只在渲染时合并秘密查询值。秘密异常及原生格式不能安全表达的值使用固定错误，不打印原文。

## Tailscale

`surge.tailscale({ id, name?, sectionName, authKey, hostname, exitNode?, dnsServer?, autoAddMagicDnsRule?, idleKeepalive?, allowPeerAccess?, advertiseExitNode?, advertiseRoutes? })` 返回 Surge 隧道。authKey 是秘密引用，hostname 为域名，dnsServer 为 DNS 字符串列表。autoAddMagicDnsRule、allowPeerAccess 与 advertiseExitNode 为布尔值；idleKeepalive 为 -1–2147483647 的整数，advertiseRoutes 为非空 CIDR 列表。

可选的 `exitNode` 写入 Surge 的 `exit-node`。传入短节点名、完整 DNS 名或 Tailnet IP 可指定出口，也可传入 `auto` 或 `none`。省略时不生成此行。选择出口和通过 `advertiseExitNode` 发布本机出口相互独立。

## WireGuard

`surge.wireguard({ id, name?, sectionName, privateKey, selfIp, dnsServer?, mtu?, listenPort?, allowPeerAccess?, peers })` 返回 Surge 隧道。privateKey 为秘密引用，selfIp 为 IPv4，mtu 为 576–9000 整数，listenPort 为 1–65535 整数，allowPeerAccess 为布尔值，peers 为 1–1000 项。

每个 peer 为 `{ publicKey, endpoint?, allowedIps, presharedKey?, persistentKeepalive? }`。endpoint 为 hostname:port 或 IP:port（未设置 `listenPort` 时必填，设置 `listenPort` 后可省略），allowedIps 为非空 CIDR 列表。publicKey 为 32 字节规范 base64，privateKey 与可选 presharedKey 在渲染时按相同格式校验。persistentKeepalive 为 0–65535 整数。

两种隧道的 sectionName 都匹配 `^[A-Za-z][A-Za-z0-9_-]{0,127}$`，Profile 内唯一。SDK 生成 Proxy 行与专属 section，保留显式字段，不管理运行身份、登录或连接。

select、Smart 与节点的 `via` 都可引用已登记的 Surge 隧道（节点 `via` 编码为 `underlying-proxy=<隧道原生名>`）；Smart 不能包含分组或内置出口。名称、编码和逻辑选项位置见[Surge 输出](../../targets/format/surge.md)。

## 分组测试参数

`defineProxyGroup` 的 `surge` 分支声明 Surge 的展示与可用性测试参数：`hidden` 与 `category` 用于 `select`、`surge.smart()`、`group.auto()` 与 `surge.fallback()`；`url`、`intervalSeconds` 与 `timeoutSeconds` 仅用于 `select` 与 `surge.fallback()`，设置时间参数须提供 URL。

`url` 是 HTTP(S) 测试地址，`intervalSeconds` 与 `timeoutSeconds` 是正整数秒，分别编码为 Surge 分组的 `url`、`interval`、`timeout` 参数，取值范围沿用现行实现。省略 `surge` 分支时不输出这些参数。

对不支持测试参数的算法（如 `surge.smart()`、`group.auto()`）声明 `url`、间隔或超时，或对 `group.urltest()` 声明任意 `surge` 分支，均报 `GROUP_OPTION_UNSUPPORTED`。合法的分组 `surge` 分支随共享分组进入非 Surge 目标时按目标忽略，不影响流量路由。

## 不支持 UDP 的出口

仅当合并后的 `general["udp-policy-not-supported-behaviour"]` 显式为 `REJECT` 时，非 TCP 限定路由和 fallback 可以选择 TCP-only 终端节点或含此类节点的分组。原生客户端按实际选中的终端节点拒绝不支持的 UDP；SDK 不添加辅助拒绝路由，不改变分组成员、顺序或路由。省略或设为 `DIRECT` 时仍执行严格 `TCP_ONLY_EXIT` 检查，不依赖客户端默认值。

这项豁免只适用于终端节点自身，不沿 `via` 传播。对非 TCP 限定路由和 fallback，展开出口的分组成员后，任何节点的 `via` 中存在 TCP-only 可选路径时仍报 `TCP_ONLY_EXIT`：HTTP 终端经支持 UDP 的前置可用，UDP 节点或 HTTP 节点经 TCP-only 前置仍不可用。其它引擎的检查保持不变。

General 的各片段仍独立校验，后片段整键覆盖决定最终策略，非法枚举不能由后值掩盖。`explain` 与 cases 只解释逻辑出口，不模拟运行时分组选择或 UDP 连通性。
