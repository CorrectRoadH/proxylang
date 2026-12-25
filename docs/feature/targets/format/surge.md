# Surge 原生输出

[目录中的 Surge Mac 与 iOS 目标](../README.md#支持的目标) 生成 UTF-8 `.conf`。托管行在文件开头，随后按声明编码 General、Proxy、Proxy Group、Rule、Host 和隧道 section。macOS 可用同版本的 `surge-cli --check` 检查配置，iOS 使用生成结果比对与设备验收。

## 名字与引用

节点、隧道与组用 `name ?? id`，所有路由、成员与 `underlying-proxy` 同步使用此映射。名字允许 Unicode、emoji 与内部空格，最长 256 字符；拒绝空串、首尾空白、控制字符、行分隔符及 `,=[]()#;`。`pl-` 前缀及 DIRECT、REJECT、REJECT-DROP、REJECT-NO-DROP、REJECT-TINYGIF 不区分大小写保留。

名字非法报 `NAME_UNSAFE`，最终名字碰撞报 `DUPLICATE_NATIVE_NAME`。隧道 sectionName 独立检查唯一。修改名字可能重置客户端持久选择。

## 节点与分组

HTTP 与 SOCKS5 编码用户名和密码；Trojan、AnyTLS 编码密码、SNI 与显式 TLS/TFO/UDP 参数。Trojan 默认输出 `udp-relay=true`；AnyTLS 与 SOCKS5 仅在声明 `surge.udpRelay: true` 时输出 `udp-relay=true`，否则视为 TCP-only。SS 编码 `ss`、`encrypt-method`、`udp-relay=true`、`block-quic=off`，显式选项按[节点契约](../../profile/library/proxies.md#目标选项与-udp)覆盖。

VMess UUID 编为 `username`，固定 `vmess-aead=true`、`encrypt-method=aes-128-gcm`，TLS 用 `tls`/`sni`，WS 用 `ws`/`ws-path`/`ws-headers`。Hysteria2 使用 `hysteria2`、`port-hopping`、`port-hopping-interval`，保留未声明字段的原生默认。链式代理使用 `underlying-proxy`，支持节点、分组与已登记的 Surge 隧道，`via` 为 `outbound.direct` 时省略。Mac 6.11.0 起，支持 UDP 转发的代理策略使用 `block-quic=auto` 时按自适应模式执行。

select 编码 `select`，Smart 编码 `smart`，成员按声明顺序，不插入默认测试参数。select 首成员是新配置的初始选择，运行时持久选择由客户端拥有。`group.auto()` 选择 Smart；固定 `group.urltest()` 不支持，不生成 URLTest 默认 URL、间隔或容差。

## VLESS

VLESS 需 macOS 6.12.0 或 iOS 6.0.0 起。

`proxy.vless()` 将 UUID 秘密编为 `username`，默认使用 RAW，或用 `ws=true`、`ws-path`、可选的 `ws-headers=Host:…` 编码 WebSocket。显式 TLS 使用 `tls=true`、`sni`、可选的 `skip-cert-verify` 与 `alpn`。ALPN 标识须能安全写入参数，多项用双引号包住并以逗号连接。

REALITY 仅支持 RAW。它用 `reality-public-key` 启用 TLS，使用 `sni` 和 `reality-short-id`，由 REALITY 握手验证服务端。REALITY 接受 `tls.skipCertVerify: false`，由原生握手验证服务端。声明 `tls.skipCertVerify: true` 或显式 ALPN 报 `PROXY_OPTION_UNSUPPORTED`。iOS 6.0.0 和 macOS 6.12.0 的 REALITY 默认使用 Chrome ClientHello。带 `utlsFingerprint: "chrome"` 的 REALITY 额外输出 `client-fingerprint=chromium-155`，让使用同一配置的 iOS 6.1.0+ 和 macOS 6.13.0+ 继续使用 Chrome。macOS 6.12.0 的原生检查接受此参数；iOS 6.0.0 的参数兼容性由设备验收覆盖。普通 TLS 上显式声明 Chrome 指纹需 macOS 6.13.0 或 iOS 6.1.0 起，输出同一参数。其他版本或未启用 TLS 时报错。RAW 上显式 Vision 编码为 `flow=xtls-rprx-vision`。

Surge 原生使用 XUDP，省略 `packetEncoding` 或声明 `xudp` 生成同样的原生策略，`packetaddr` 报 `PROXY_OPTION_UNSUPPORTED`。VLESS 可直接被 UDP 路由或默认出口引用，前置链路仍须满足 UDP 检查。协议字段依据 [Surge VLESS 手册](https://manual.nssurge.com/policies/vless.html) 和[各版本发布说明](surge-versions.md)。

## 条件与路由

域名、后缀、IPv4、IPv6、ASN、源 IP、目标端口、源端口、网络分别编码 DOMAIN、DOMAIN-SUFFIX、IP-CIDR、IP-CIDR6、IP-ASN、SRC-IP、DEST-PORT、SRC-PORT、PROTOCOL。进程和 MAC 分别编码 PROCESS-NAME、MAC-ADDRESS。all/any/not 编码 AND/OR/NOT，保留括号与子条件顺序。

顶层 `no-resolve`、`extended-matching` 与 `update-interval=N` 放在出口之后，逻辑子条件选项放在对应括号内。嵌套更新间隔拒绝。外部规则集编码 RULE-SET 或 DOMAIN-SET 加 URL，内置集合用 LAN/SYSTEM，不下载内容。

每条作者路由产生一条原生 Rule 行，无辅助路由重排；0-based 原生规则索引 i 映射作者 `routes[i]`。最后追加 FINAL，其来源是 fallback，没有作者路由序号。内置出口分别编码 DIRECT 与各 REJECT 形式。

## IP Rewrite {#ip-rewrite}

非空 `surge.ipRewrite` 在 General 后生成 `[IP Rewrite]` 段，每项按数组顺序输出为 `<target> = <action>`。空数组和省略字段均不生成该段。`tun-included-routes` 在 General 中按顺序以逗号和空格分隔各 CIDR。声明方式见 [Surge Profile 契约](../../profile/library/surge.md#ip-rewrite)。检查阶段对 `tun-included-routes` 发出 `SURGE_TUN_INCLUDED_ROUTES_WARNING` 警告。Mac 6.10.0 和 iOS 5.23.0 之前的非空规则报 `TARGET_UNSUPPORTED`。支持 `reflect` 时保留 `SURGE_IP_REWRITE_REFLECT_DEPRECATED` 警告。Mac 6.13.0 或 iOS 6.2.0 起，`reflect` 报 `SURGE_IP_REWRITE_REFLECT_REMOVED`，定位到每条规则的 action 并阻止整批发布。其他动作不受影响。

## DNS 与隧道

通用 DNS 条目在 Host 段中位于顶层 `serverAliases` 与原生 `surge.hosts` 之前，DoH 路径和端口保持。多上游 `server` 列表按声明顺序编码为 `server:<s1>,<s2>`（逗号后无空格），所有已收录的 Surge Mac 与 iOS 目标均支持此语法。非空 `realIp` 编码为 `[General]` 中的 `always-real-ip`。隧道生成 Proxy 行及对应 Tailscale/WireGuard section，字段与格式限制见[Surge 编写 API](../../profile/library/surge.md)。

密码、密钥等值只进入构建产物；参数中不能安全表达的逗号、控制字符或分隔符必须拒绝，不能截断、改写或插入原生行。

## 不支持 UDP 的策略

显式声明的 `udp-policy-not-supported-behaviour` 在 General 中原样编码为 `REJECT` 或 `DIRECT`，省略时不生成此字段。不添加整组 UDP 拒绝规则；终端节点与前置链路的检查边界见[Surge 契约](../../profile/library/surge.md#不支持-udp-的出口)。
