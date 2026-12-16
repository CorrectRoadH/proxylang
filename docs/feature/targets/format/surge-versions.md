# Surge Mac 与 iOS 版本差异

核对日期为 2026-12-16，生成器基线为 proxylang 0.26.0。本页按配置行为整理重要变化，保留旧版的适用范围。完整修复清单见 [Mac 发布记录][mac]和 [iOS 6 发布记录][ios]。

**两台 Mac 分别运行 6.12.0 和 6.13.0 时**，可以共用 Trojan、VLESS 节点和域名规则。若再加一台 iOS 6.0.0 设备，也可以复用这些基本配置。要让请求走同一个节点，直接把该节点传给 `to` 和用例的 `expect`。Smart 会按设备的网络状况和客户端算法选成员。

## 按设备版本查

下表的版本是客户端版本。生成目标由[能力目录](../../../../src/targets/catalog.ts)决定。官方手册提及某版本，并不代表它已发布或已被 proxylang 收录。

| 客户端 | proxylang 目标 | 影响共享配置的变化 |
| --- | --- | --- |
| Mac 6.9.1 | 支持 | GEOIP 和 IP-ASN 可用 UNKNOWN 匹配数据库中查不到的地址。仍不能用 IP Rewrite。[Mac 6.9.1][feed] |
| Mac 6.10.0 | 支持 | 新增 IP Rewrite。可按目标地址执行 `reflect`、`reject` 或 `drop`。[Mac 6.10][feed] |
| Mac 6.11.0 | 支持 | 加入自适应 QUIC 阻断和自动组临时避用成员。不能使用 VLESS。[Mac 6.11][mac] |
| Mac 6.12.0 | 支持 | 新增 VLESS。加载完整配置作为 `policy-path` 时只读其中的 `[Proxy]` 段。Tailscale 开始遵循分域 DNS 路由。[Mac 6.12][mac] |
| Mac 6.13.0 | 支持 | Smart 3.0 考虑传输速度。TLS 默认行为和隧道 DNS 选路变化。`reflect` 不再生效。[Mac 6.13][mac]、[手册][rewrite] |
| iOS 5.22.0 | 支持 | 客户端开始支持 MASQUE，SDK 尚未建模。不能使用 IP Rewrite 或 VLESS。[协议][policies] |
| iOS 5.23.0 | 支持 | 新增 IP Rewrite。可使用 `reflect`，VLESS 仍需升级。[手册][rewrite] |
| iOS 6.0.0 | 支持 | 合入 Mac 6.11 和 6.12 的多项引擎变化，包括 VLESS、自适应 QUIC 阻断。新增设备本地配置历史，可比较和回滚。[引擎][engine]、[历史][history] |
| iOS 6.1.0 | 支持 | Smart 选路和 TLS 更新，引入关联配置。安装托管配置时可选择同步哪些段，其他段可在本机编辑。[iOS 6.1][ios61] |
| iOS 6.2.0 | 未收录 | 手册标明从此版本起忽略 `reflect`。这里只记录功能边界，不推断发布状态。[手册][rewrite] |

iOS 6.0 的发布记录明确列出与 Mac 6.11、6.12 共享的引擎更新。不能由此推导整个平台等价。例如 proxylang 的 iOS 目标拒绝进程名和 MAC 地址条件。截至核对日，[iOS 6 发布页][ios]列出了 6.0 和 6.1 两个章节。

## 旧设备从哪个版本开始排查

以下版本用于迁移排查，不能直接填进 `target.version`。Mac 记录来自[官方更新源][feed]，iOS 协议边界见[策略手册][policies]。

| 版本 | 变化 | 迁移时检查 |
| --- | --- | --- |
| Mac 5.10.3 | General 可统一设置 `block-quic` | 排查单个节点的 QUIC 行为时同时查看全局设置 |
| Mac 6.0.0 / 6.0.1 | 6.0.0 的 Smart 开始为 UDP 选路，关联配置可引用托管 URL。6.0.1 恢复 Snell v2/v3 | 使用旧 Snell 节点时确认补丁版本 |
| Mac 6.1.0 / 6.2.0 | 6.1.0 修复 Hysteria 2 大 UDP 包兼容问题。6.2.0 可让策略指定的接口也用于 DNS | 分别检查数据流量和 DNS 查询的出口 |
| Mac 6.3.1 / 6.4.0 | 6.3.1 修复 TLS 代理潜在内存泄漏。6.4.0 加入网关 UDP Fast Path | 区分网关转发与设备本机代理 |
| Mac 6.4.3 / iOS 5.17.0 | 加入 AnyTLS | 更早版本不能共享此节点 |
| Mac 6.5.0 / 6.6.0 | 6.5.0 新增 DHCP 段和策略组图标。6.6.0 可在界面编辑图标并写入与 iOS 共用的配置 | 同步配置前检查本机 DHCP 设置与共享分组 |
| Mac 6.7.0 / iOS 5.20.0 | 加入 Tailscale 策略 | 检查出口类型和隧道段是否配套 |
| Mac 6.8.0 / iOS 5.21.0 | Core 编号改为按 Mac 版本派生 | 用应用版本选择目标，不能根据 Core 编号推算 iOS 目标 |
| Mac 6.8.1 / 6.9.0 | 6.8.1 修复 HTTP 模式下意外改写 Host 的问题。6.9.0 加入 MASQUE | 排查 Host 变化时先确认补丁版本 |

## 从 iOS 5.22 升到 6.1

- **5.22 → 5.23**。要共享含 IP Rewrite 的配置，先升级到 5.23。保留旧设备时，含该段的 Profile 会在 `surge.ipRewrite` 报错。
- **5.23 → 6.0**。可以与 Mac 6.12 共用 VLESS。需要兼容旧 iPhone 时，选择所有设备都能使用的节点，例如 Trojan。
- **6.0 → 6.1**。普通 TLS 可以显式选 Chrome 指纹。复查 Smart 成员、TLS 握手和隧道 DNS。6.1 仍可用 `reflect`，和 Mac 6.13 的行为不同。

## 从 Mac 6.12 升级到 6.13

即使生成的文件没有变化，也建议按使用的功能逐项复查。

| 检查项 | 6.12 的基线 | 6.13 的变化 | 如何验证 |
| --- | --- | --- | --- |
| Smart | 已支持自动选路 | 计入首个 MB 的传输时间，更倾向保持现有选择。Google 与 YouTube 等域名合并选路 | 对比同一站点实际选中的成员。`explain` 只能确认命中的组 |
| TLS | VLESS REALITY 默认使用 Chrome 风格的握手 | 新增 `client-fingerprint`，默认 `auto` 当前对应 `apple-26`。未指定 ALPN 时还会提供 HTTP/2 和 HTTP/1.1 | 对要求特定握手的节点做连接测试，检查显式选项和服务端兼容性 |
| Tailscale DNS | 已支持分域 DNS | 隧道段中的 DNS 服务器只有被对端、子网路由或出口节点覆盖时才走隧道，否则走设备自身网络 | 分别检查内网和公共解析器的实际路径。依赖隧道隔离时先核实路由覆盖 |
| IP Rewrite | `reflect` 将包送回发送端 | 仍接受配置行，但会跳过它。后续规则可能命中，否则按正常路径处理 | 查找依赖回环的配置，检查下一条匹配规则。在设备上验证原业务能否运行 |

前三项见 [Mac 更新源][feed] 中的 6.12.0 和 6.13.0。iOS 6.1 有类似的 [Smart][smart]、[TLS][tls] 和[隧道][tunnel]变化。`reflect` 的 iOS 移除边界是 **6.2.0**，详见 [IP Rewrite 手册][rewrite]。

## 按功能查最低版本

表内数值表示该项功能的起始版本，不代表所有子选项同时可用。旧设备可按此排查客户端差异。填写 Profile 前仍需核对[精确目标](../README.md#支持的目标)。

| 功能 | Mac | iOS | 对配置作者的影响 |
| --- | --- | --- | --- |
| [Hysteria 2][policies] | 5.4.0 | 5.8.0 | 基础协议可用，端口跳跃等选项另查 |
| [关联配置引用托管 URL][feed] | 6.0.0 | [6.1][linked] | iOS 6.0 的配置历史不能替代分段同步 |
| [AnyTLS][policies] | 6.4.3 | 5.17.0 | 旧设备导入前先核对协议 |
| [Tailscale 策略][policies] | 6.7.0 | 5.20.0 | 可把隧道作为出口，和对外提供出口节点是两项能力 |
| [Core 版本编号调整][feed] | 6.8.0 | 5.21.0 | Core 编号按对应 Mac 版本派生，Profile 仍填写各端应用版本 |
| [MASQUE][policies] | 6.9.0 | 5.22.0 | 上游已支持，当前 SDK 没有该节点构造器 |
| [IP Rewrite][rewrite] | 6.10.0 | 5.23.0 | 在 VIF 的规则匹配之前处理数据包，仅适用于进入 VIF 的流量 |
| [自适应 QUIC 阻断][mac] | 6.11.0 | [6.0][engine] | `auto` 对非 DIRECT 策略采用自适应行为，不能转发 UDP 的策略仍会阻断 QUIC |
| [VLESS][policies] | 6.12.0 | 6.0.0 | Mac 6.11.0 用此节点会收到 `PROTOCOL_UNSUPPORTED` |
| [TLS 客户端指纹参数][policies] | 6.13.0 | 6.1.0 | Mac 6.12 通过语法检查不代表能选择指纹 |

## 哪些差异由 proxylang 检查

- **平台限制**。iOS 目标不接受 `processName`、`macAddress`。Mac 专用的 General 字段也需拆开，详见 [Surge Profile](../../profile/library/surge.md)。共享域名规则，按设备单独添加进程规则。
- **协议选项**。普通 TLS 的 VLESS 节点显式指定 Chrome 指纹，需 Mac 6.13.0 或 iOS 6.1.0 起。REALITY 另有兼容处理，见 [VLESS 编码](surge.md#vless)。
- **功能已移除**。Mac 6.13.0 的 `reflect` 触发 `SURGE_IP_REWRITE_REFLECT_REMOVED`，整批停止发布。仍支持该动作的目标只发出 `SURGE_IP_REWRITE_REFLECT_DEPRECATED` 警告。不要自动改成 `drop`，丢包与回送数据包的效果不同。
- **上游能力未建模**。Mac 6.13 和 iOS 6.1 的 Tailscale 支持 `listen-port` 与 `magic-dns-short-name`。当前 [SDK 隧道定义](../../../../src/model/surge-schema.ts) 中的 `listenPort` 属于 WireGuard，不能套到 Tailscale 上。

## 如何维护

发布新版本或调整目标目录时，按以下顺序更新本页。

1. 在 [Mac 更新源][feed] 和 [iOS 发布记录][ios] 核对应用版本。区分新增选项、默认行为改变和移除功能。手册若提前写明版本，单独标明证据范围。
2. 在按设备查询的表中加入版本和来源。新增功能补到最低版本表，保留旧记录。移除功能时同时写明最后可用的范围和升级后如何处理旧配置。
3. 在[版本目录](../../../../src/targets/surge.ts)分平台登记精确版本和功能边界。运行 `npm run test:golden:update` 后审阅新增样例，Mac 版本还需在 CI 固定原生检查器及 SHA-256。运行下列命令核对当前仓库能生成的版本。上游先发布、SDK 尚未接入时标为未收录。同步检查[能力表](../README.md#能力)、[原生输出](surge.md)和 [Profile 示例](../../profile/library/surge.md)。
4. 按[测试架构](../../../engineering/testing/README.md)验证。记录核对日期、生成器版本和未验证项。不要用语法检查结果推断运行时行为。

```sh
npm run build
node dist/cli.js targets | grep '^surge '
vp test run test/build/surge-ip-rewrite.test.ts test/build/diagnostics.test.ts
```

2026-12-16 用同一份含 `192.0.2.1 = reflect` 的最小配置运行 Mac 6.11.0、6.12.0、6.13.0 的 `surge-cli --check`，均返回 `OK`。运行时行为根据官方手册记录，未在设备上发送流量。iOS 仅核对文档和生成结果，未做真机验收。

[mac]: https://www.nssurge.com/support/mac/release-notes/
[feed]: https://www.nssurge.com/mac/latest/appcast-signed.xml
[ios]: https://www.nssurge.com/surge-ios-6/release-notes
[ios61]: https://www.nssurge.com/surge-ios-6/release-notes#v6-1
[engine]: https://www.nssurge.com/surge-ios-6/release-notes#engine
[history]: https://www.nssurge.com/surge-ios-6/release-notes#history
[smart]: https://www.nssurge.com/surge-ios-6/release-notes#v61-smart-group
[linked]: https://www.nssurge.com/surge-ios-6/release-notes#v61-profiles
[tls]: https://www.nssurge.com/surge-ios-6/release-notes#v61-tls-and-proxy-protocols
[tunnel]: https://www.nssurge.com/surge-ios-6/release-notes#v61-wireguard-and-tailscale
[policies]: https://manual.nssurge.com/policies/overview.html
[rewrite]: https://manual.nssurge.com/features/ip-rewrite.html
