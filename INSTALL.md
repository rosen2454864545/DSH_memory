# 安装与使用

这份说明面向第一次安装的人。插件本身不是独立 App，需要装进已有的 DSH。

## 需要准备

- DSH 的 `web` profile（DSH 能正常打开）
- Node.js 22 或更高
- Python 3，以及 `zstandard`（`python3 -m pip install zstandard`）
- 一个 `$DSH_HOME/memory/INDEX.md` 文件（可以是空文件）
- 如果要用 `recall.py` 搜原话，还需要自己的 DSH 会话数据（`$DSH_HOME/sessions/`）

`DSH_HOME` 默认是 `~/.dsh`。

## 解压 / 获取代码

从 GitHub 下载源码压缩包并解压，或 `git clone`：

```bash
unzip /path/to/dsh-memory-public.zip -d "$HOME"
# 解压后是 $HOME/dsh-memory/
```

`dsh plugin` 需要的是解压后的目录，不能直接传 zip 或压缩包路径。

## 一键安装（可选）

解压后，在仓库目录里：

```bash
cd "$HOME/dsh-memory"
./install.sh
```

脚本会：

1. 检查 `node`、`python3`、`dsh` 和 `zstandard`
2. 把 `recall.py` 放到 `$DSH_HOME/memory/recall.py`（已有文件不会覆盖）
3. 在 `$DSH_HOME/memory/` 下创建空的 `INDEX.md`（如果还没有）
4. 执行 `dsh plugin --profile web add link:<当前目录>`

脚本不会重启 DSH。装完后请手动重启一次，再刷新浏览器页面。

## 手动安装

```bash
cd "$HOME/dsh-memory"
export DSH_HOME="${DSH_HOME:-$HOME/.dsh}"

python3 -m pip install zstandard
mkdir -p "$DSH_HOME/memory"
cp recall.py "$DSH_HOME/memory/recall.py"
chmod +x "$DSH_HOME/memory/recall.py"
[ -f "$DSH_HOME/memory/INDEX.md" ] || touch "$DSH_HOME/memory/INDEX.md"

cd "$DSH_HOME/profiles/web"
dsh plugin --profile web add link:"$HOME/dsh-memory"
```

如果 `dsh plugin ...` 失败（例如安装 profile 依赖时网络不通），可以手动改
`$DSH_HOME/profiles/web/package.json`：

- `dependencies` 加入 `"dsh-memory": "link:/你的路径/dsh-memory"`
- `dsh.profile.bundles` 末尾加入 `"dsh-memory"`

改完重启 DSH。

## 验证

1. 重启 DSH，浏览器刷新一次。
2. 打开 **设置 →「记忆」**，应该能看到「设置 / 会话入库 / 星图 / 条目」四个页签。
3. 也可以看加载日志：

```bash
tail -2 "$DSH_HOME/memory/plugin-load.log"
# 期望看到 {"event":"loaded","version":"0.3.1",...}
```

## 第一次使用

- 新的会话会自动带上一份精简记忆目录（默认开）。
- 设置 →「记忆」→ 设置里可以开关「加深关联词检索」「注入完整目录」、配置 CWD 白名单。
- 旧会话不会自动进入索引。去「会话入库」勾选后手动入库，或等「闲置天数」到了自动入库。
- 入库时会调用当前 DSH 默认模型生成摘要；模型不可用时用第一句话兜底。
- 索引是 `$DSH_HOME/memory/INDEX.md`，它是唯一来源；不要手工放进仓库，也不要公开分享。

## 常见问题

- **设置里没有「记忆」**：确认插件装进了正确的 profile，且已重启 DSH；检查 `plugin-load.log`。
- **没有原话节选**：确认 `recall.py` 在 `$DSH_HOME/memory/`，并且 `python3 -c "import zstandard"` 成功。
- **`recall.py` 报找不到会话**：确认 `$DSH_HOME/sessions/` 下有会话文件；`DSH_HOME` 要和 DSH 一致。
- **当前会话不能入库**：当前会话和正在运行的会话不能选，等它结束后再试。
- **CWD 白名单**：每行一个完整路径、精确匹配；留空表示所有工作区。

## 卸载

```bash
dsh plugin --profile web remove dsh-memory
```

并从 `$DSH_HOME/profiles/web/package.json` 的 `dsh.profile.bundles` 里删掉 `dsh-memory`，重启 DSH。
`$DSH_HOME/memory/` 下的 `INDEX.md`、`recall.py`、设置文件可以选择保留——它们是你的本地记忆数据，不属于插件源码。
