# 构建 API

## `defineBuild`

```ts
defineBuild(input: {
  outDir?: string;
  profiles: Readonly<Record<string, Profile>>;
  secrets?: Secrets;   // defineSecrets 的返回值
}): BuildDefinition
```

- 拒绝未知字段与访问器，冻结并返回构建定义。`outDir` 必须是非空、无首尾空白、不含 NUL 的路径，相对路径按 CLI 的调用目录解析。
- `profiles` 至少 1 个、最多 16 个，键匹配 `^[a-z0-9][a-z0-9-]*$`，也就是产物的文件名。
- Profile 引用的秘密都必须属于 `secrets`，否则 check 报 `SECRET_UNDECLARED`。省略 `secrets` 时，任何秘密引用都报这个错误。
- 读取不到秘密值时，`build` 以 `SECRET_MISSING` 失败并给出秘密名，不给出值。
- 输入不合法时抛出 `ProfileDefinitionError("INVALID_BUILD_DEFINITION")`。

## `checkBuild`

```ts
checkBuild(definition: BuildDefinition): CheckResult
```

```ts
type CheckResult = {
  ok: boolean;
  code: "CHECKED" | "CHECK_FAILED" | "CASE_FAILED";
  outputDirectoryChecked: boolean;
  profiles: readonly {
    key: string;
    target: Target;
    ok: boolean;
    diagnostics: readonly Diagnostic[];
    selections: readonly Selection[];
  }[];
  cases: readonly (CaseResult & { profile: string })[];
};

type Selection =
  | { kind: "algorithm"; group: string; algorithm: "surge-smart" | "urltest"; parameters?: object }
  | { kind: "ruleSet"; ruleSet: string; branch: "surge" | "singBox" | "mihomo"; nativeName: string }
  | { kind: "name"; resource: string; nativeName: string };
```

`definition` 不是 `defineBuild` 的结果时抛出 `ProfileDefinitionError("INVALID_BUILD_DEFINITION")`。纯函数：不读秘密、不写文件。`outputDirectoryChecked` 表示是否已对照 `outDir` 检查 endpoint 状态目录；没有 `outDir` 时为 false。`Diagnostic` 的结构与诊断码见[目标与原生输出](../targets/README.md#诊断)，`CaseResult` 见[路由案例 API](../routing-cases/library.md#check-结果中的案例)。

## `runBuild`

```ts
runBuild(definition: BuildDefinition, options?: { validation?: boolean; dryRun?: boolean }): Promise<BuildResult>
```

```ts
type DiffLine = {
  kind: "added" | "removed";
  section?: string;
  line: string;
};

type ProfileDiff = {
  file: string;
  status: "added" | "removed" | "modified" | "unchanged";
  added: number;
  removed: number;
  changes: readonly DiffLine[];
};

type BuildResult = {
  published: boolean;
  exitCode: 0 | 1 | 2;
  code: string;
  check: CheckResult;
  active?: string;             // published 为 true 时，活动目录 out 的绝对路径
  diff?: readonly ProfileDiff[]; // dryRun 为 true 且渲染成功时，与活动 out 的脱敏差异
  hint?: string;               // 需要人工恢复时的说明
};
```

先执行与 `checkBuild` 相同的检查，失败时 `published: false`、`exitCode: 1`，不读秘密。检查通过后读取秘密、渲染全部 Profile，再按[批次发布](architecture.md)写入。`dryRun: true` 时跳过发布与锁目录，直接对照活动目录 `out` 生成脱敏后的 `diff` 并返回 `code: "DRY_RUN"`、`published: false`、`exitCode: 0`。没有 `outDir` 时返回 `OUTPUT_DIRECTORY_REQUIRED`。

## `pruneGenerations`

```ts
pruneGenerations(
  definition: BuildDefinition,
  options?: { keep?: number; dryRun?: boolean },
): Promise<PruneResult>
```

```ts
type PruneResult = {
  ok: boolean;
  exitCode: 0 | 1;
  code: string;
  active?: string;             // 当前活动 out 指向的 generation ID（如有）
  kept: readonly string[];     // 保留的受管 generation ID
  removed: readonly string[];  // 删除（或 dryRun 下计划删除）的受管 generation ID
  skippedLegacy: readonly string[]; // 跳过的 legacy-* 备份目录
};
```

清理 `outDir/.generations` 中多余的受管 UUID 批次目录，不读取秘密。`keep` 默认 `5`，必须为 `>= 1` 的安全整数，否则返回 `INVALID_PRUNE_OPTIONS`。始终优先保留当前活动 `out` 指向的 generation，再按修改时间倒序保留最新共计 `keep` 个批次；`legacy-*` 备份目录与非受管条目始终跳过。`dryRun: true` 时不获取 `.build-lock`、不删文件，返回 `code: "DRY_RUN"`；正常清理时复用 `.build-lock`，锁被占用返回 `OUTPUT_LOCKED`。没有 `outDir` 时返回 `OUTPUT_DIRECTORY_REQUIRED`。
