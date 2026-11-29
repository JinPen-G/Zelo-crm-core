/** 同源元数据及标准包命令；JSON写stdout，package只写明确的新.tgz，不执行服务/安装或覆盖已有包。 */
import { createCrmManifest } from "./manifest";
import { createCrmOpenApi } from "./openapi";
import { closeSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, isAbsolute, resolve } from "node:path";
import { CORE_GUIDE_SOURCE_FILE, CoreSourceSchema } from "@rental-os/core-contracts";
import { packCrmPackage } from "./package";

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === "openapi" && !args.length) process.stdout.write(`${JSON.stringify(createCrmOpenApi(), null, 2)}\n`);
  else if (command === "manifest" && args.length === 2)
    process.stdout.write(`${JSON.stringify(createCrmManifest({ repository: args[0], commit: args[1] }), null, 2)}\n`);
  else if (command === "package" && args.length === 8 && args[4] === "--source-repo" && args[6] === "--platform-repo") {
    const directory = resolve(__dirname, ".."), source = CoreSourceSchema.parse({ repository: args[0], commit: args[1] });
    const repository = args[5], platformRepository = args[7];
    const git = (repo: string, values: string[]) => execFileSync("git", ["--no-replace-objects", "--no-lazy-fetch", ...values],
      { cwd: repo, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024 });
    for (const repo of [repository, platformRepository]) if (!isAbsolute(repo)
      || resolve(git(repo, ["rev-parse", "--show-toplevel"]).toString().trim()) !== resolve(repo))
      throw new Error("须明确提供CRM与底座的真实Git根目录");
    if (git(repository, ["rev-parse", "--verify", source.commit + "^{commit}"]).toString().trim() !== source.commit)
      throw new Error("CRM来源不是完整固定提交");
    // 清单来源固定到真实Git源码；未提交业务/合同差异不能被包装成该提交的发行。
    const paths = ["packages/crm-core"];
    const sameSource = spawnSync("git", ["diff", "--quiet", source.commit, "--", ...paths],
      { cwd: repository, windowsHide: true, stdio: "ignore" });
    const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "--", ...paths],
      { cwd: repository, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    if (sameSource.status !== 0 || untracked.trim()) throw new Error("CRM或接入合同源码与所选固定提交不同，请先提交并从该版本重新构建");
    // 准备后的源码工作区不必是Git仓库；逐个核其业务原文，不能误用上级底座仓库的提交身份。
    const tracked = git(repository, ["ls-tree", "-r", "--name-only", "-z", source.commit, "--", ...paths]).toString().split("\0").filter(Boolean);
    for (const file of tracked) {
      const actual = readFileSync(resolve(directory, file.slice("packages/crm-core/".length)));
      const expected = git(repository, ["show", `${source.commit}:${file}`]);
      if (!actual.equals(expected)) throw new Error("CRM构建输入与固定Git字节不同：" + file);
    }
    const platformSource = CoreSourceSchema.parse(JSON.parse(readFileSync(args[2], "utf8")));
    if (git(platformRepository, ["rev-parse", "--verify", platformSource.commit + "^{commit}"]).toString().trim() !== platformSource.commit)
      throw new Error("底座来源不是完整固定提交");
    const platformTask = git(platformRepository, ["show", `${platformSource.commit}:${CORE_GUIDE_SOURCE_FILE}`]).toString("utf8");
    const pack = packCrmPackage({ directory, source, sourceDirectory: "packages/crm-core", platformSource, platformTask });
    const output = resolve(args[3]);
    if (!output.endsWith(".tgz")) throw new Error("CRM标准包使用.tgz扩展名");
    for (let parent = dirname(output); ; parent = dirname(parent)) {
      const stat = lstatSync(parent);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("输出包的父路径须为不经过链接的普通目录");
      if (dirname(parent) === parent) break;
    }
    let created = false;
    try {
      const file = openSync(output, "wx"); created = true;
      try { writeFileSync(file, pack.bytes); } finally { closeSync(file); }
    } catch (error) { if (created) unlinkSync(output); throw error; }
    process.stdout.write(JSON.stringify({ status: "packed", coreId: pack.manifest.id, version: pack.manifest.version,
      file: output, sha256: pack.sha256, files: pack.fileCount }) + "\n");
  } else throw new Error("用法：metadata.js openapi；manifest <仓库HTTPS地址> <固定提交>；package <仓库HTTPS地址> <固定提交> <底座来源JSON> <新包.tgz> --source-repo <CRM Git根目录> --platform-repo <底座Git根目录>");
} catch (error) {
  console.error(error instanceof Error ? error.message : "CRM元数据生成失败");
  process.exitCode = 1;
}
