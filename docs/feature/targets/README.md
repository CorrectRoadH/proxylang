# 目标与原生输出

给需要知道某份 Profile 能否生成、会生成成什么样的作者。每份 Profile 指定一个精确[目标](../../concepts.md#target)；proxylang 按能力目录检查这份 Profile，再编码成这个客户端的原生配置。不支持的行为报错，不降级（[t-6](../../taste.md#t-6)）。

## 支持的目标

[Surge Mac 与 iOS 版本差异](format/surge-versions.md)按设备和功能对照官方版本与 SDK 支持情况。

| 引擎 | 平台 | 版本 | 模式 | 产物 |
| --- | --- | --- | --- | --- |
| `surge` | `ios` | `5.22.0`、`5.23.0`、`6.0.0`、`6.1.0` | 完整配置 | `.conf` |
| `surge` | `macos` | `6.9.1`、`6.10.0`、`6.11.0`、`6.12.0`、`6.13.0` | 完整配置 | `.conf` |
| `sing-box` | `macos`、`linux` | `1.14.4` | `standalone` 或 `fragment` | `.json` |
| `mihomo` | `macos`、`linux` | `1.19.34` | `standalone` 或 `fragment` | `.yaml` |
| `stash` | `macos` | `5.0.0` | 只有 `fragment` | `.yaml` |

Surge Mac 和 iOS 按设备实际安装的版本选择目标。多台设备可共用节点、路由和用例，各自声明精确版本。升级一台设备无需更改其他 Profile。授权决定用户能安装哪个版本，proxylang 不读取授权信息。其他引擎和平台继续维护单个稳定版。加入目标须同步验证生成结果和可用的原生检查，见[测试架构](../../engineering/testing/README.md)。

引擎、平台和版本必须同时匹配。未知平台报 `TARGET_UNSUPPORTED`，未知版本在 `target.version` 列出该平台的所有支持值，不选择近似版本。若需要相同节点，路由和用例直接引用该节点。自动分组只保证选中分组，客户端可能选择不同成员。

Surge Mac 6.12.0 之前和 iOS 6.0.0 之前不支持 VLESS，引用该协议的 Profile 报 `PROTOCOL_UNSUPPORTED`，整个批次不发布。版本目录按平台分别维护可选版本。VLESS、普通 TLS 指纹、IP Rewrite 和 reflect 的起止版本由同一套规则判定。新版本必须显式登记，不能仅因达到最低版本就通过目标检查。差异依据 [Surge Mac 发布记录](https://www.nssurge.com/mac/latest/appcast-signed.xml)。

## 能力

本表是能力目录的摘要；协议选项、版本与模式之间的完整矩阵写在各引擎的输出页中。单元格写“不支持”的能力，在该目标上使用时报 error。实现时发现本表与现有行为不符，先报告并修正本表，再改代码。

| 能力 | Surge | sing-box | Mihomo | Stash |
| --- | --- | --- | --- | --- |
| 协议 | http、socks5、trojan、anytls、hysteria2、shadowsocks、vmess、vless（VLESS 需 Mac 6.12.0 或 iOS 6.0.0 起） | 同列协议，VLESS 扩展见输出页 | 同列协议，VLESS 为 TCP-only | 同列协议，VLESS 为 TCP-only |
| 分组算法 | select、Smart | select、urltest | select、urltest | select |
| `group.auto()` | Smart | urltest | urltest | 不支持 |
| 分组成员与 `via` 中的隧道 | select、Smart 与节点 `via` 可以引用 Surge 隧道 | standalone 的 select 与节点 `via` 可以引用 Tailscale endpoint | 无隧道 | 无隧道 |
| `match.processName` | 只在 macOS | 支持 | 支持 | 支持 |
| `includeSniffed: true` | extended-matching | 需要 `singBox.domainMatching: "prefer-sniffed"` | 不支持 | 不支持 |
| 规则集 | `surge` 分支 | `singBox` 分支 | `mihomo` 分支 | 不支持 |
| 隧道 | `surge.tailscale`、`surge.wireguard` | `singbox.tailscale` | 不支持 | 不支持 |
| 相对 endpoint 状态目录 | 不适用 | 支持，基准为客户端工作目录 | 不适用 | 不适用 |
| DNS 规则 | `[Host]` | `dns.rules`，只在 `standalone` | 不支持 | 不支持 |
| 默认 DNS 上游（`defaultDns`） | 不适用 | 只在 `standalone` | 不支持 | 不支持 |
| 规则集下载代理（`ruleSetDetour`） | 不适用 | 支持（`fragment` 不含 endpoint） | 不支持 | 不支持 |
| 真实 IP 域名（`realIp`） | `[General]` `always-real-ip` | 只在 `standalone`（无 Fake-IP） | 只在 `standalone`（redir-host） | 不支持 |
| 服务端域名别名（`serverAliases`） | `[Host]` | `standalone` 与 `fragment` | 不支持 | 不支持 |
| Tailscale DNS | 不支持 | standalone 的 DNS 规则可以引用已登记的 Tailscale endpoint | 不支持 | 不支持 |
| TUN | 不适用 | 只在 `standalone` | 不支持 | 不支持 |

`group.auto()` 与 `group.urltest()` 省略参数时的默认测速 URL、间隔与容差，以及 sing-box 额外输出的 `idle_timeout` 等固定字段，沿用现行实现，写在 [sing-box 输出](format/sing-box.md)与 [Mihomo 输出](format/mihomo.md)中。

编码细节见 [Surge 输出](format/surge.md)、[sing-box 输出](format/sing-box.md)、[Mihomo 输出](format/mihomo.md)与 [Stash 输出](format/stash.md)。Surge macOS 可离线检查生成的配置。Surge iOS 与 Stash 的产物由生成结果比对和使用方验收覆盖。

## 资源图

- 分组成员与节点的非内置 `via` 构成一张依赖图，图中不能有环，包括“节点 → `via` 分组 → 成员节点”这样跨类型的环。`via` 为 `outbound.direct` 时不加入依赖图。
- 节点的 TCP-only 属性沿所有可选路径传播：一个出口的任何可选路径上有 TCP-only 节点时，指向它的路由必须用 `match.network("tcp")` 限定，`fallback` 也不能指向它。Surge 显式 `udp-policy-not-supported-behaviour: "REJECT"` 与 sing-box 的 `singBox.unsupportedUdp: "reject"` 仅豁免终端节点能力，不豁免 `via` 前置链路中的 TCP-only 路径。
- 同一构建批次内，sing-box endpoint 的绝对状态目录彼此比较，相对状态目录也彼此比较。相同目录或按路径段互相包含均算重叠，包括不同 Profile 的声明。构建输出目录只与绝对状态目录比较。相对状态目录以客户端工作目录为基准。

## 原生名字

- 每个资源在原生配置中的名字是 `name`，省略时是 id。四个引擎都一样：Surge 的策略名、sing-box 的 tag、Mihomo 与 Stash 的 `name`。所有引用位置（分组成员、默认成员、`via` 对应的 `underlying-proxy`/`detour`/`dialer-proxy`、路由与 `final`）都使用同一个原生名字。
- 原生名字在一份 Profile 内必须唯一，不能与内置出口名（`DIRECT`、`REJECT` 等）相同，也不能包含该引擎格式的分隔符。冲突报 `DUPLICATE_NATIVE_NAME`，非法字符报 `NAME_UNSAFE`。
- 修改资源的 `name` 会改变原生名字。客户端里保存的分组手动选择可能因此重置一次，这一点写进发版说明。

## 编码规则

- 作者路由的相对顺序在原生配置中保持不变。引擎需要时会在作者路由之间插入辅助原生规则（例如 sing-box 的嗅探、DNS 劫持与解析动作）；插入位置与原生序号到作者路由序号的映射写在对应的输出页中，诊断与案例结果总是使用作者路由序号。
- `fallback` 编码为该引擎的默认出口，例如 Surge 的 `FINAL` 与 sing-box 的 `route.final`。
- 规则集按引擎去重：sing-box 与 Mihomo 中，来源相同的两个规则集对象只生成一个定义，规则详见 [Profile 编写 API](../profile/library/README.md#规则集)。
- `group.auto()`、规则集来源和原生名字映射记录在 check 结果的 `selections` 中。
- 同样的 Profile 每次生成字节相同的产物。

## 诊断

check 结果中的每条诊断有 `severity`、`code`、`profile`、`path`，能取得定义位置时还有 `origin: { file, line, column }`。`path` 指向规范化模型，例如 `routes[12].to`、`groups.ai.members[3]`。结构有效的 Profile 会汇总各处可独立判断的诊断；一处资源或路由错误不遮蔽其它位置的错误。相同 `code` 出现在不同 `path` 时分别保留，已确定的 `selections` 不因后续不支持项而清空。

| code | severity | 触发 |
| --- | --- | --- |
| `TARGET_UNSUPPORTED` | error | 目标或模式不在能力目录中。版本不匹配时给出该引擎与平台支持的版本 |
| `DUPLICATE_ID` | error | 同一 Profile 中两个不同的资源或规则集对象使用同一个 id |
| `UNLISTED_EXIT` | error | 路由、分组成员、`via`、`fallback`、案例或 `singBox.ruleSetDetour` 引用的对象没有列在这份 Profile 的 `proxies` 或 `groups` 中，或 `dns[i].server.endpoint` 引用的端点对象没有列在 `proxies` 中 |
| `SECRET_UNDECLARED` | error | 引用的秘密不属于构建定义的秘密集合 |
| `GROUP_CYCLE` | error | 分组成员与 `via` 构成环，诊断列出环上的全部 id |
| `EXIT_UNSUPPORTED` | error | 内置出口不被目标或字段支持，例如非 Surge 目标使用 `outbound.rejectDrop` 或 `singBox.ruleSetDetour` 使用 `REJECT*`；诊断指向实际路径 |
| `MEMBER_TYPE_UNSUPPORTED` | error | 分组成员、`via` 或 `singBox.ruleSetDetour` 的类型不被目标或模式允许，例如 URLTest 或 `fragment` 的 `via`/`ruleSetDetour` 引用 Tailscale endpoint，或 `via` 传入 `REJECT*` |
| `TCP_ONLY_EXIT` | error | 出口的可选路径上有 TCP-only 节点，但路由没有限定 TCP，或者用作 `fallback`；Surge 与 sing-box 的显式 UDP 拒绝策略仅豁免终端节点，`via` 前置链路不豁免 |
| `PROTOCOL_UNSUPPORTED` | error | 节点协议不被目标支持 |
| `PROXY_OPTION_UNSUPPORTED` | error | 节点选项不被目标支持，例如某个版本不支持的 vless 扩展 |
| `GROUP_ALGORITHM_UNSUPPORTED` | error | 分组算法不被目标支持 |
| `GROUP_OPTION_UNSUPPORTED` | error | 分组的引擎专属参数用在了不支持它的算法上 |
| `ALGORITHM_ENGINE_MISMATCH` | error | 引擎专属算法用在了别的引擎 |
| `CONDITION_UNSUPPORTED` | error | 条件或条件选项不被目标支持，例如 iOS 上的 `processName`、Mihomo 上的 `includeSniffed: true` |
| `RESOLVE_NESTED` | error | 会触发解析的条件出现在 `all`、`any`、`not` 内部，而目标只能在整条规则之前解析 |
| `RULESET_UNSUPPORTED` | error | 目标不支持规则集 |
| `RULESET_SOURCE_MISSING` | error | 规则集没有目标引擎的分支 |
| `RULESET_SOURCE_CONFLICT` | error | 两个规则集的来源地址相同，但其它来源字段不同 |
| `DNS_UNSUPPORTED` | error | 目标或模式不支持 Profile 的 DNS 规则，fragment 模式声明非空 `realIp` 或 `singBox.defaultDns`，或在 sing-box standalone 以外使用 Tailscale DNS（`dns[i].server`） |
| `TAILSCALE_DNS_OPTIONS_CONFLICT` | error | `dns[i].server.acceptDefaultResolvers` 与同一端点首条 DNS 规则的生效值不同 |
| `TUNNEL_UNSUPPORTED` | error | 隧道类型不被目标支持 |
| `ENDPOINT_STATE_OVERLAP` | error | 状态目录按[资源图](#资源图)规则重叠 |
| `DUPLICATE_NATIVE_NAME` | error | 两个资源的原生名字相同，或与内置出口名相同 |
| `NAME_UNSAFE` | error | 原生名字包含该引擎格式的分隔符或控制字符 |
| `EXTERNAL_RULESET_UNVERIFIED` | warning | 每个去重后的外部规则集各一条，路径为 `ruleSets.<id>`，提示规则集内容由客户端拉取并负责，不阻断检查或发布 |
| `SHADOWED_ROUTE` | warning | 顶层原子路由的条件被前序顶层原子路由严格完全遮蔽，路径为 `routes[i]`，不阻断检查或发布 |

各引擎输出页中还可以定义专属诊断码，但不能与本表重名。

## 用户故事

- [为设备检查并生成原生配置](use-case/check-device-target.md)
