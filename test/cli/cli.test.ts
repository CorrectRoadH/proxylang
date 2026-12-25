import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm, readdir, mkdir, access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
const cli = resolve("dist/cli.js");
const run = (cwd: string, args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
const json = (cwd: string, args: string[]) => {
  const r = run(cwd, [...args, "--json"]);
  return {
    status: r.status,
    stderr: r.stderr,
    result: JSON.parse(r.stdout) as {
      code?: string;
      ok?: boolean;
      published?: boolean;
      origin?: { file: string };
      paths?: string[];
      hint?: string;
      targets?: {
        engine: string;
        platform: string;
        version: string;
        modes: string[];
        artifact: string;
      }[];
    },
  };
};
const config = `import {defineBuild,defineProfile,proxy,defineSecrets,group,defineProxyGroup,ruleSet,defineRoutes} from ${JSON.stringify(resolve("dist/index.js"))};
console.log('TEST_CONFIG_LOG');console.info('TEST_CONFIG_INFO');
const secrets=defineSecrets({TEST_PASSWORD:{value:'TEST_DO_NOT_ECHO',validation:'test-valid'}});
const edge=proxy.trojan({id:'edge',server:'192.0.2.10',port:443,password:secrets.TEST_PASSWORD});
const choice=defineProxyGroup({id:'choice',name:'Choice',algorithm:group.auto(),members:[edge]});
export default defineBuild({outDir:'generated',secrets,profiles:{one:defineProfile({target:{engine:'surge',platform:'macos',version:'6.12.0'},proxies:[edge],groups:[choice],routes:defineRoutes({when:ruleSet({id:"external",surge:{url:"https://rules.example.com/list.txt"}}),to:edge}),fallback:choice})}});`;
// @feature docs/feature/build/cli.md#输出
for (const scope of ["module", "commonjs"])
  test(`CLI ${scope} uses one SDK identity scope and isolates stdout during loading/build`, async () => {
    const root = await mkdtemp(join(tmpdir(), "proxylang-cli-"));
    try {
      await writeFile(join(root, "package.json"), JSON.stringify({ type: scope }));
      assert.equal(json(root, ["check"]).result.code, "CONFIG_NOT_FOUND");
      await writeFile(join(root, "proxylang.config.ts"), config);
      const checked = json(root, ["check"]);
      assert.equal(checked.result.ok, true, JSON.stringify(checked));
      assert.match(checked.stderr, /TEST_CONFIG_LOG/);
      assert.match(checked.stderr, /TEST_CONFIG_INFO/);
      assert.doesNotMatch(JSON.stringify(checked.result), /TEST_DO_NOT_ECHO/);
      assert.equal((await readdir(root)).includes("generated"), false);
      const human = run(root, ["check"]);
      assert.equal(human.status, 0);
      assert.match(human.stdout, /✓ one.*surge macos 6.12.0/);
      assert.match(human.stdout, /choice→surge-smart/);
      assert.match(human.stdout, /ruleSets: external→surge/);
      assert.doesNotMatch(human.stdout, /TEST_CONFIG_LOG|TEST_DO_NOT_ECHO/);
      assert.equal(json(root, ["build", "--validation"]).result.published, true);
      await writeFile(
        join(root, "proxylang.config.ts"),
        config.replace("proxies:[edge]", "proxies:[]"),
      );
      const failed = json(root, ["build", "--validation"]);
      assert.equal(failed.status, 1);
      assert.equal(failed.result.code, "CHECK_FAILED");
      await writeFile(
        join(root, "proxylang.config.ts"),
        config.replace("password:secrets.TEST_PASSWORD", "password:'TEST_DO_NOT_ECHO' as never"),
      );
      const structural = json(root, ["check"]);
      assert.equal(structural.result.code, "CONFIG_LOAD_FAILED");
      assert.equal(structural.result.hint, "INVALID_RESOURCE");
      assert.ok(structural.result.origin?.file.endsWith("proxylang.config.ts"));
      assert.doesNotMatch(JSON.stringify(structural.result), /TEST_DO_NOT_ECHO/);
      await writeFile(join(root, "proxylang.config.ts"), "throw new Error('TEST_DO_NOT_ECHO');");
      assert.equal(json(root, ["check"]).result.code, "CONFIG_LOAD_FAILED");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
// @use-case docs/feature/targets/use-case/check-device-target.md
test("CLI lists all versions for the requested platform", async () => {
  const root = await mkdtemp(join(tmpdir(), "proxylang-cli-"));
  try {
    await writeFile(join(root, "proxylang.config.ts"), config.replace("6.12.0", "6.10.1"));
    for (const args of [
      ["check"],
      ["build", "--validation"],
      ["explain", "--profile", "one", "--request", "{}"],
    ]) {
      const result = run(root, args);
      assert.equal(result.status, 1);
      assert.match(
        result.stdout,
        /TARGET_UNSUPPORTED +target\.version +surge macos 支持版本：6\.9\.1、6\.10\.0、6\.11\.0、6\.12\.0、6\.13\.0/,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
// @feature docs/feature/build/cli.md#命令
test("help and targets do not load config; flags reject repeats and unsupported forms before loading", async () => {
  const root = await mkdtemp(join(tmpdir(), "proxylang-cli-"));
  try {
    await writeFile(join(root, "proxylang.config.ts"), "throw new Error('TEST_NOT_LOADED');");
    for (const args of [["--help"], ["check", "--help"], ["targets"], ["targets", "--help"]])
      assert.equal(run(root, args).status, 0);
    const targets = json(root, ["targets"]).result.targets!;
    assert.equal(targets.length, 14);
    assert.deepEqual(
      targets.filter((t) => t.engine === "surge" && t.platform === "macos").map((t) => t.version),
      ["6.9.1", "6.10.0", "6.11.0", "6.12.0", "6.13.0"],
    );
    assert.equal(
      new Set(targets.map(({ engine, platform, version }) => `${engine}/${platform}/${version}`))
        .size,
      targets.length,
    );
    assert.ok(
      targets.some(
        (t) =>
          t.engine === "stash" &&
          t.platform === "macos" &&
          t.modes.join() === "fragment" &&
          t.artifact === ".yaml",
      ),
    );
    for (const args of [
      ["check", "--json", "--json"],
      ["build", "--validation", "--validation"],
      ["check", "--validation"],
      ["explain", "--target", "one", "--request", "{}"],
      ["explain", "--profile", "one"],
      ["explain", "--profile", "one", "--request", "{}", "--request-file", "input.json"],
      ["build", "--config", "unsafe"],
    ])
      assert.equal(json(root, args).result.code, "INVALID_ARGUMENTS");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// @feature docs/feature/build/format/project-config.md
test("relative output stays anchored to the CLI invocation directory when trusted configuration changes cwd", async () => {
  const root = await mkdtemp(join(tmpdir(), "proxylang-cli-cwd-"));
  try {
    await mkdir(join(root, "nested"));
    await writeFile(join(root, "package.json"), '{"type":"module"}');
    await writeFile(
      join(root, "proxylang.config.ts"),
      `process.chdir(${JSON.stringify(join(root, "nested"))});\n` + config,
    );
    const result = json(root, ["build", "--validation"]);
    assert.equal(result.status, 0);
    await access(join(root, "generated/out/one.conf"));
    await assert.rejects(access(join(root, "nested/generated")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// @feature docs/feature/build/cli.md#explain
for (const scope of ["module", "commonjs"])
  test(`CLI ${scope} explain maps rule-set IDs, keeps logical exits, reports trace and accepts UTF-8 BOM`, async () => {
    const root = await mkdtemp(join(tmpdir(), "proxylang-explain-"));
    try {
      await writeFile(join(root, "package.json"), JSON.stringify({ type: scope }));
      await writeFile(join(root, "proxylang.config.ts"), config);
      const args = ["explain", "--profile", "one"];
      const invoke = (request: unknown) => {
        const r = run(root, [...args, "--request", JSON.stringify(request), "--json"]);
        return { status: r.status, result: JSON.parse(r.stdout) };
      };
      const unknown = invoke({});
      assert.equal(unknown.status, 0);
      assert.equal(unknown.result.profile, "one");
      assert.equal(unknown.result.explanation.outcome, "indeterminate");
      assert.deepEqual(unknown.result.explanation.needs, { kind: "ruleSet", id: "external" });
      const hit = invoke({ ruleSets: { external: true } });
      assert.equal(hit.status, 0);
      assert.equal(hit.result.explanation.exit, "edge");
      assert.equal(hit.result.explanation.route.index, 0);
      assert.ok(hit.result.explanation.route.origin.file.endsWith("proxylang.config.ts"));
      const miss = invoke({ ruleSets: { external: false } });
      assert.equal(miss.result.explanation.outcome, "fallback");
      assert.equal(miss.result.explanation.exit, "choice");
      const human = run(root, [...args, "--request", '{"ruleSets":{"external":true}}']);
      assert.match(human.stdout, /one: matched → edge/);
      assert.match(human.stdout, /routes\[0\]: hit.*proxylang.config.ts/);
      assert.doesNotMatch(human.stdout, /TEST_DO_NOT_ECHO|TEST_CONFIG_LOG/);
      assert.equal(
        invoke({ ruleSets: { foreign: true } }).result.code,
        "ASSUMPTION_UNKNOWN_RULESET",
      );
      assert.equal(invoke({ ruleSets: { external: "yes" } }).result.code, "INVALID_REQUEST");
      assert.equal(invoke({ port: 0 }).result.code, "INVALID_REQUEST");
      assert.equal(
        invoke({ ip: "192.0.2.1", resolvedIp: "192.0.2.2" }).result.code,
        "INVALID_REQUEST",
      );
      assert.equal(
        json(root, ["explain", "--profile", "missing", "--request", "{}"]).result.code,
        "UNKNOWN_PROFILE",
      );
      await writeFile(join(root, "request.json"), '\ufeff{"ruleSets":{"external":false}}');
      assert.equal(run(root, [...args, "--request-file", "request.json", "--json"]).status, 0);
      await writeFile(join(root, "request.json"), Buffer.from([0xff]));
      assert.equal(
        json(root, [...args, "--request-file", "request.json"]).result.code,
        "REQUEST_FILE_READ_FAILED",
      );
      await writeFile(join(root, "request.json"), Buffer.alloc(1024 * 1024 + 1, 32));
      assert.equal(
        json(root, [...args, "--request-file", "request.json"]).result.code,
        "REQUEST_FILE_TOO_LARGE",
      );
      await writeFile(join(root, "request.json"), "{}" + " ".repeat(1024 * 1024 - 2));
      assert.equal(run(root, [...args, "--request-file", "request.json", "--json"]).status, 0);
      for (const path of ["missing.json", "."])
        assert.equal(
          json(root, [...args, "--request-file", path]).result.code,
          "REQUEST_FILE_READ_FAILED",
        );
      assert.equal(json(root, [...args, "--request", "{bad"]).result.code, "INVALID_REQUEST");
      await writeFile(
        join(root, "proxylang.config.ts"),
        config.replace("proxies:[edge]", "proxies:[]"),
      );
      assert.equal(json(root, [...args, "--request", "{bad"]).result.code, "CHECK_FAILED");
      await writeFile(join(root, "proxylang.config.ts"), "throw Error('TEST_DO_NOT_ECHO')");
      assert.equal(
        json(root, [...args, "--request-file", "missing.json"]).result.code,
        "CONFIG_LOAD_FAILED",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
// @feature docs/feature/build/cli.md#explain
test("CLI explain supports top-level restMiss and rejects non-boolean values", async () => {
  const root = await mkdtemp(join(tmpdir(), "proxylang-explain-restmiss-"));
  try {
    await writeFile(join(root, "package.json"), '{"type":"module"}');
    await writeFile(
      join(root, "proxylang.config.ts"),
      `import {defineBuild,defineProfile,defineRoutes,ruleSet,outbound} from ${JSON.stringify(resolve("dist/index.js"))};
const first=ruleSet({id:'first',surge:{url:'https://rules.example.com/a.txt'}});
const second=ruleSet({id:'second',surge:{url:'https://rules.example.com/b.txt'}});
export default defineBuild({profiles:{one:defineProfile({target:{engine:'surge',platform:'macos',version:'6.12.0'},proxies:[],groups:[],routes:[...defineRoutes({when:first,to:outbound.reject}),...defineRoutes({when:second,to:outbound.direct})],fallback:outbound.rejectDrop})}});`,
    );
    const args = ["explain", "--profile", "one"];
    const invoke = (request: unknown) => {
      const r = run(root, [...args, "--request", JSON.stringify(request), "--json"]);
      return { status: r.status, result: JSON.parse(r.stdout) };
    };
    const allMiss = invoke({ restMiss: true });
    assert.equal(allMiss.status, 0);
    assert.equal(allMiss.result.explanation.outcome, "fallback");
    assert.equal(allMiss.result.explanation.exit, "REJECT-DROP");
    const hitSecond = invoke({ ruleSets: { second: true }, restMiss: true });
    assert.equal(hitSecond.status, 0);
    assert.equal(hitSecond.result.explanation.outcome, "matched");
    assert.equal(hitSecond.result.explanation.exit, "DIRECT");
    assert.equal(hitSecond.result.explanation.route.index, 1);
    const disabled = invoke({ restMiss: false });
    assert.equal(disabled.status, 0);
    assert.equal(disabled.result.explanation.outcome, "indeterminate");
    assert.deepEqual(disabled.result.explanation.needs, { kind: "ruleSet", id: "first" });
    const invalid = invoke({ restMiss: "yes" });
    assert.equal(invalid.status, 1);
    assert.deepEqual(invalid.result, { ok: false, code: "INVALID_REQUEST", paths: ["restMiss"] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
// @feature docs/feature/build/cli.md#输出
test("CLI check/build expose failed cases while explain remains usable for a valid profile", async () => {
  const root = await mkdtemp(join(tmpdir(), "proxylang-cli-cases-"));
  try {
    await writeFile(join(root, "package.json"), '{"type":"module"}');
    await writeFile(
      join(root, "proxylang.config.ts"),
      config.replace(
        "fallback:choice",
        "cases:[{name:'wrong',request:{},assume:{miss:[]},expect:choice}],fallback:choice",
      ),
    );
    for (const command of ["check", "build"])
      assert.equal(json(root, [command]).result.code, "CASE_FAILED");
    const human = run(root, ["check"]);
    assert.match(human.stdout, /cases: 0 passed, 1 failed/);
    assert.match(human.stdout, /wrong.*indeterminate.*needs: ruleSet external/);
    assert.equal(run(root, ["explain", "--profile", "one", "--request", "{}", "--json"]).status, 0);
    assert.equal((await readdir(root)).includes("generated"), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
// @feature docs/feature/build/cli.md#输出
test("CLI de-duplicated rule-set conflicts use the same failure envelope and CLI field path", async () => {
  const root = await mkdtemp(join(tmpdir(), "proxylang-cli-assume-"));
  try {
    await writeFile(join(root, "package.json"), '{"type":"module"}');
    await writeFile(
      join(root, "proxylang.config.ts"),
      `import {defineBuild,defineProfile,defineRoutes,ruleSet,outbound} from ${JSON.stringify(resolve("dist/index.js"))};
const source={url:'https://rules.example.com/list.json',format:'source',intervalSeconds:86400};
const first=ruleSet({id:'first',singBox:source}),second=ruleSet({id:'second',singBox:source});
export default defineBuild({profiles:{gateway:defineProfile({target:{engine:'sing-box',platform:'linux',version:'1.14.4'},singBox:{mode:'fragment'},proxies:[],groups:[],routes:defineRoutes({when:[first,second],to:outbound.reject}),fallback:outbound.direct})}});`,
    );
    const args = [
      "explain",
      "--profile",
      "gateway",
      "--request",
      '{"ruleSets":{"first":true,"second":false}}',
    ];
    const failed = json(root, args);
    assert.equal(failed.status, 1);
    assert.deepEqual(failed.result, {
      ok: false,
      code: "INVALID_ASSUMPTIONS",
      paths: ["ruleSets"],
    });
    const human = run(root, args);
    assert.match(human.stdout, /INVALID_ASSUMPTIONS.*ruleSets/);
    assert.doesNotMatch(human.stdout, /assume\.miss|profile:/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
// @feature docs/feature/build/cli.md#输出
test("CLI human check collapses multiple EXTERNAL_RULESET_UNVERIFIED warnings while JSON preserves all", async () => {
  const root = await mkdtemp(join(tmpdir(), "proxylang-cli-collapse-"));
  try {
    await writeFile(join(root, "package.json"), '{"type":"module"}');
    await writeFile(
      join(root, "proxylang.config.ts"),
      `import {defineBuild,defineProfile,defineRoutes,ruleSet,outbound} from ${JSON.stringify(resolve("dist/index.js"))};
const first=ruleSet({id:'first',surge:{url:'https://rules.example.com/a.txt'},singBox:{url:'https://rules.example.com/a.json',format:'source',intervalSeconds:86400}});
const alias=ruleSet({id:'alias',surge:{url:'https://rules.example.com/a.txt',noResolve:true},singBox:{url:'https://rules.example.com/a.json',format:'source',intervalSeconds:86400}});
const second=ruleSet({id:'second',surge:{url:'https://rules.example.com/b.txt'},singBox:{url:'https://rules.example.com/b.json',format:'source',intervalSeconds:86400}});
export default defineBuild({profiles:{gateway:defineProfile({target:{engine:'sing-box',platform:'linux',version:'1.14.4'},singBox:{mode:'fragment'},proxies:[],groups:[],routes:defineRoutes({when:[first,alias,second],to:outbound.reject}),fallback:outbound.direct}),laptop:defineProfile({target:{engine:'surge',platform:'macos',version:'6.12.0'},proxies:[],groups:[],routes:defineRoutes({when:[first,alias,second],to:outbound.reject}),fallback:outbound.direct})}});`,
    );
    const human = run(root, ["check"]);
    assert.equal(human.status, 0);
    assert.equal(
      human.stdout.match(
        /warning EXTERNAL_RULESET_UNVERIFIED  2 external rule sets \(use --json for details\)/g,
      )?.length,
      2,
      human.stdout,
    );
    const structured = json(root, ["check"]);
    assert.equal(structured.status, 0);
    const profiles = (
      structured.result as {
        profiles: { key: string; diagnostics: { code: string; path: string }[] }[];
      }
    ).profiles;
    for (const profile of profiles) {
      assert.deepEqual(
        profile.diagnostics
          .filter((d) => d.code === "EXTERNAL_RULESET_UNVERIFIED")
          .map((d) => d.path),
        ["ruleSets.first", "ruleSets.second"],
        profile.key,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
