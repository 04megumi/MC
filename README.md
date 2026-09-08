# MC Portable Launcher

一个面向朋友小型联机服的 Docker 化网页启动器。启动器本身可以随时重新下载，Minecraft 世界、模组、插件和配置保存在独立数据目录中，并能导出为可迁移的 `.mcpack` 文件。

项目不依赖数据库，也不需要在 Linux 主机上单独安装 Java。网页执行器和 Java 21 运行环境位于同一个 Docker 容器中。克隆项目后只需运行 `./start.sh`，其余 Minecraft 配置和数据操作均在网页完成。

## 功能

- 从网页启动、停止和重启 Minecraft Java 服务端
- 实时查看日志并执行服务端命令
- 分片上传大型 `.mcpack`、`.tar.gz`、`.tgz` 或 `.zip` 文件
- 扫描并展示全部世界，随时切换 `level-name` 启动世界
- 命名导入新世界，并批量选择要导出的世界
- 展示全部模组，选择启用状态和需要导出的模组
- 内置模组实验室，一键挂载、停用和启动验证自研模组
- 自研 Minecraft 1.21.11 Fabric 两格高直线挂机挖矿模组
- 通过 Geyser + ViaProxy + Floodgate 支持 iOS/Android/Windows 基岩版账号联机
- 完整服务器导出时选择需要包含的世界
- 导入后自动识别 Fabric、Paper、Purpur 或普通服务端 JAR
- 定时和手动创建完整服务器快照
- 自动只保留最近若干份快照
- 下载快照，在另一台 Linux 服务器上重新导入
- 恢复历史快照，恢复前自动创建救援快照
- 导入新数据前自动保存当前服务器
- 所有持久数据与程序代码分离
- 从网页安全停止 Minecraft 和整个启动器

## 数据模型

默认持久化目录是项目中的 `data/`：

```text
data/
├── server/       # 当前 Minecraft 完整服务端目录
├── bedrock/      # ViaProxy/Geyser 配置；包含本机生成的桥接状态
├── snapshots/    # 可下载的滚动 .mcpack 快照
├── uploads/      # 分片上传临时文件
└── state/        # 启动器配置和导入暂存目录
```

`data/server/` 会保留整个服务器目录，包括：

- 世界、下界、末地及 datapacks
- `mods/`、`plugins/` 和它们的配置
- `server.properties`
- 白名单、OP、封禁和玩家缓存
- Fabric、Forge、Paper 等服务端启动文件及依赖
- 服务端资源包和自定义脚本

快照默认排除 `logs/`、`crash-reports/`、缓存和运行时的 `session.lock`。

## 环境要求

- 64 位 Linux
- TencentOS Server 或 OpenCloudOS（安装脚本可自动安装 Docker）
- 本地 macOS 测试需要 Docker Desktop
- 建议至少 2GB 可用内存，以及能够容纳当前数据和一份额外快照的磁盘空间

不需要在宿主机安装 Node.js 或 Java。TencentOS 和 OpenCloudOS 也不需要提前安装 Docker。

## 快速开始

### 克隆后一个命令启动

新机器先克隆项目：

```bash
git clone https://github.com/04megumi/MC.git
cd MC
```

以后无论首次安装还是重新启动，都只运行同一个命令：

```bash
./start.sh
```

TencentOS 和 OpenCloudOS 会在需要时请求 `sudo`，自动安装并启动 Docker。macOS 会自动尝试打开 Docker Desktop 并等待它准备完成。随后访问：

```text
http://服务器IP:8080
```

首次启动会创建 `.env` 并要求设置管理密码：

```dotenv
LAUNCHER_PASSWORD=请设置至少8位的独立密码
```

密码只在服务端读取和校验，不会写入网页代码。设置后再次运行 `./start.sh`。

Minecraft 客户端默认连接：

```text
Java 版：服务器IP:25565（TCP）
iOS/基岩版：服务器IP:19132（UDP）
```

当前 Geyser-Fabric 只直接支持最新 Java 服务器，因此本项目为 Fabric 1.21.11 使用独立的 ViaProxy 协议转换层。每次启动 Fabric 服务端前，启动器都会自动补齐匹配 1.21.11 的 Floodgate 模组；Floodgate 首次生成密钥后，Bedrock 适配容器会自动启动或重载。手机只需登录自己的 Microsoft/Xbox 正版账号，不需要把账号密码交给服务器。

腾讯云安全组必须另外放行 `19132/UDP`。TCP 规则不能代替 UDP；手机端添加服务器时填写公网 IP 和端口 `19132`。

如果机器上还没有 Git，也可以直接使用远程引导命令，它会下载项目并执行同一启动流程：

```bash
curl -fsSL https://raw.githubusercontent.com/04megumi/MC/master/bootstrap.sh | sudo sh
```

`install.sh` 是 `start.sh` 内部使用的兼容入口，平时无需直接操作 Docker 或编辑配置文件。

### 新服务器镜像加速

`./start.sh` 会先探测 DaoCloud 国内镜像代理。可用时自动通过代理拉取精简基础镜像；在 x86_64 的腾讯系服务器上，容器内的软件包会改用腾讯云镜像。代理不可用时自动回退到官方源。项目不再依赖体积较大且在中国大陆经常下载缓慢的 MCR OpenJDK 基础镜像。

如需使用自己的 TCR、ACR 或私有 Harbor，可在同一条启动命令前指定镜像：

```bash
MC_BASE_IMAGE=你的仓库/ubuntu:24.04 ./start.sh
```

也可以明确强制使用官方源：

```bash
MC_BASE_IMAGE=ubuntu:24.04 ./start.sh
```

如需在使用代理基础镜像的同时禁用腾讯 Ubuntu 软件源：

```bash
MC_APT_MIRROR=official ./start.sh
```

## 导入已有服务器

### 只管理世界或模组

网页的“数据管理”页面提供两个常用入口：

- **世界列表**：启动器扫描服务端根目录下所有包含 `level.dat` 的文件夹。使用单选框选择启动世界，保存时安全停止服务器、更新 `server.properties` 的 `level-name` 并重新启动。
- **世界导入**：将世界文件夹压缩为 `.zip`、`.tar.gz` 或 `.tgz`，上传时填写新的世界名称。新世界会独立保存，不再覆盖已有世界，并在导入后成为当前世界。
- **世界导出**：勾选一个或多个世界后下载为一个 `.tar.gz` 文件。
- **模组管理**：列表展示启用和禁用的全部模组。取消“启用”会将文件安全改名为 `.jar.disabled`，重新勾选会恢复为 `.jar`；更改在自动重启后生效。
- **模组导出**：在“导出”列勾选任意模组，只打包所选文件；再次导入时会保留 `.jar.disabled` 的禁用状态。
- **完整服务器导出**：服务端配置、玩家数据和模组全部包含，世界则按勾选结果打包。为保证归档导入后能够启动，当前世界必须包含。

世界或模组导入前会安全停止 Minecraft，并创建一份完整的操作前快照；导入成功后默认自动启动。浏览器无法直接上传文件夹，因此世界文件夹需要先压缩。

完整服务端导入和选择性导出位于“数据管理 → 完整服务器迁移”。

### 方法一：已有 `.mcpack` 或压缩包

1. 启动管理容器并打开网页。
2. 进入“数据管理”，展开“完整服务器迁移”。
3. 选择 `.mcpack`、`.tar.gz`、`.tgz` 或 `.zip`。
4. 点击“上传并导入”。
5. 系统完成校验、解压和安装后自动启动 Minecraft。

压缩包可以直接包含 `server.properties`、世界和 JAR，也可以在最外层多包一层目录。启动器会自动处理单个顶层目录。

### 方法二：将传统服务端目录打包

先安全停止旧服务器，然后在启动器项目中执行：

```bash
./scripts/package-server.sh /path/to/old-minecraft-server
```

如果旧机器已经有 Node.js 18.18 或更高版本，可以先执行可选的完整性检查：

```bash
npm run validate:server -- /path/to/old-minecraft-server
```

检查会读取 JAR 的 ZIP 目录和世界 region 文件头，提前发现复制中断或被截断的数据。即使未手动执行，网页导入时也会自动完成相同检查。空的 POI/entity 辅助 region 会产生警告但不阻止迁移；JAR 或地形 region 检查失败时不要继续迁移，应从原服务器或可靠备份重新复制。

脚本会在当前目录生成：

```text
minecraft-server-YYYYMMDD-HHMMSS.mcpack
```

在新服务器网页中上传这个文件即可。也可以指定输出路径：

```bash
./scripts/package-server.sh /path/to/old-server /path/to/backup.mcpack
```

不要在旧 Minecraft 进程仍在写入世界时直接打包。如果无法停止，应先在控制台执行 `save-all flush`。

## 模组实验室与挂机挖矿

启动器镜像会在构建阶段使用 JDK 21 编译 `mods/afk-miner/`，并把模组 JAR 与对应 Fabric API 一起放入只读内置模组仓库。运行时仍使用精简 JRE，不在网页请求中执行任意构建脚本。

使用条件：

- Minecraft Java 1.21.11
- Fabric 服务端，根目录存在 `fabric-server-launch.jar`
- 管理页面的“模组实验室”检测通过

在“模组实验室”中点击“挂载到服务器”后，启动器会：

1. 安全停止 Minecraft。
2. 创建安装前快照。
3. 事务性安装挂机挖矿和 Fabric API，失败时回滚。
4. 重新启动服务器。

“重启并验证”会重启 Minecraft，并在 60 秒内检查 Fabric 是否输出模组就绪标记。进入游戏后使用：

```text
/afkminer start
/afkminer status
/afkminer stop
```

`start` 会锁定玩家当前朝向，依次挖掉前方脚部和头部方块，形成两格高直线矿道，并在清空一列后把玩家向前推进。它使用原版方块硬度、工具效率、掉落和耐久；主手镐完全损坏或被移走时停止。为降低挂机事故风险，遇到液体、前方临空、无法破坏的方块或玩家偏离锁定路线时也会停止。

当前实验版不会转弯、寻路、放置火把、处理背包或创建离线假玩家。领地保护类模组可能需要单独兼容，首次使用前应保留快照并在安全矿区测试。

## 快照机制

默认设置：

- Minecraft 运行期间每 180 分钟创建一次快照
- 只保留最近 5 份
- 快照前执行 `save-off` 和 `save-all flush`
- 归档完成后执行 `save-on`

间隔和保留数量可以在“运行设置”中修改。最旧快照超过保留数量后会从本机永久删除。

快照存储在当前 Linux 服务器上，并不是异地备份。如果服务器可能被直接销毁，请定期在“世界快照”页面下载最新 `.mcpack` 到自己的电脑或其他存储设备。

## 换服务器

在旧服务器上：

1. 打开“数据管理”，展开“完整服务器迁移”。
2. 创建可迁移快照。
3. 等待任务完成。
4. 在“世界快照”中下载最新 `.mcpack`。

在新服务器上：

1. 克隆本项目并运行 `./start.sh`。
2. 打开网页并进入“数据管理”，展开“完整服务器迁移”。
3. 上传刚才下载的 `.mcpack`。
4. 保持“导入完成后立即启动”开启。
5. 等待任务显示完成，然后使用新服务器 IP 联机。

## 配置

### `.env`

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `WEB_PORT` | `8080` | 宿主机网页端口 |
| `MC_PORT` | `25565` | 宿主机 Minecraft 端口 |
| `BEDROCK_PORT` | `19132` | iOS/基岩版 Geyser UDP 端口 |
| `SECURE_COOKIE` | `false` | 使用 HTTPS 时设置为 `true` |

### 网页运行设置

- 最小和最大 Java 内存
- 指定服务端启动 JAR，留空时自动识别
- 额外 Java 参数
- 管理容器启动后自动启动 Minecraft
- 快照间隔、保留数量和保存等待时间

设置保存在 `data/state/config.json`，更新或重建容器不会丢失。

## 服务端 JAR 自动识别

启动器按以下优先级查找根目录中的文件：

1. `fabric-server-launch.jar`
2. `paper*.jar`
3. `purpur*.jar`
4. `server.jar`
5. `forge*.jar`
6. 其他 `.jar`

如果自动结果不正确，在“运行设置”中填写准确文件名。需要使用 `run.sh` 的特殊 Forge 安装，可以通过后续启动适配器扩展；当前版本优先支持能够通过 `java -jar` 启动的服务端。

## 常用 Docker 命令

```bash
# 查看管理容器日志
docker compose logs -f

# 更新代码后重建
git pull
docker compose up -d --build

# 停止整个管理容器
docker compose down

# 查看状态
docker compose ps
```

不要使用 `docker compose down -v`，也不要手动删除 `data/`，除非已经确认世界数据有其他备份。

如果 Linux 首次启动提示 Docker daemon 未就绪，脚本会等待最多 60 秒并自动打印服务日志。也可以手动检查：

```bash
sudo systemctl restart docker
sudo systemctl status docker --no-pager -l
docker info
docker compose version
```

## 安全建议

- 使用私有网络、Tailscale 或带 HTTPS 的反向代理访问管理页面。
- 不要直接向公网暴露 8080，除非已经配置防火墙和 HTTPS。
- `.env`、`data/` 和 `.mcpack` 已被 Git 忽略，不要将世界或密码提交到代码仓库。
- 使用 Minecraft 正版验证时，将 `server.properties` 中的 `online-mode` 设置为 `true`。
- `data/server/config/floodgate/key.pem` 是身份桥接私钥，不要分享、提交或放入公开下载。
- 导入功能只允许归档内的相对路径，并拒绝符号链接；仍应只导入自己信任的服务器文件。

## 本地开发

需要 Node.js 18.18 或更高版本：

```bash
npm run dev
```

开发模式需要先通过环境变量提供密码，例如：

```bash
LAUNCHER_PASSWORD=local-dev-password npm run dev
```

默认地址为 `http://localhost:8080`，数据位于 `./data`。

执行检查和测试：

```bash
npm run check
npm test
```

项目仅使用 Node.js 标准库，生产运行没有 npm 第三方依赖。

## 代码结构与扩展

```text
src/
├── index.js              # 依赖装配与进程生命周期
├── bedrock-compatibility.js # Fabric 启动前补齐 Floodgate 适配
├── resource-manager.js   # 世界与模组的局部导入导出
├── mod-lab-manager.js    # 内置模组的事务挂载、启停与启动验证
├── http-server.js        # HTTP API、认证和静态页面
├── server-manager.js     # Java 子进程和控制台
├── snapshot-manager.js   # 定时快照、保留和恢复
├── archive-manager.js    # 安全解压与原子数据替换
├── upload-manager.js     # 可恢复的分片上传基础
├── import-manager.js     # 导入事务流程
├── config.js             # 持久配置和验证
└── task-manager.js       # 后台任务状态
```

自研模组源码位于 `mods/afk-miner/`，Docker 使用 Gradle 9.5.0 和 JDK 21 构建，目标版本由该目录下的 `gradle.properties` 固定。`bedrock/` 保存独立 ViaProxy/Geyser 适配容器的启动与默认配置。

各模块通过构造函数注入依赖，方便增加：

- S3、OSS、WebDAV 等外部快照存储适配器
- Forge `run.sh` 或其他启动适配器
- RCON、在线玩家和资源监控
- 多实例管理
- 更完整的用户和权限系统

## 当前限制

- 一套启动器只管理一个正在运行的 Minecraft 实例。
- 快照是完整归档，不是增量备份；保留数量应根据磁盘大小设置。
- 后台任务在管理容器重启后不会继续，但已完成的快照和服务器数据不会丢失。
- 网页认证是适合小型私人服务器的单密码模式，不面向公共托管平台。
- 管理密码仅从未提交到 Git 的 `.env` 读取，并只在服务端校验；不要把 8080 管理端口直接暴露到公网。

## 停止与再次启动

在网页左侧底部点击“停止整个启动器”，系统会先安全关闭 Minecraft，再关闭网页管理容器。若有世界导入、快照等数据任务正在执行，系统会要求等待任务结束，避免破坏数据。

启动器停止后，浏览器无法自行唤醒已经停止的程序。下次回到项目目录，再运行相同命令即可：

```bash
./start.sh
```

世界、模组、配置和快照都保存在 `data/`，停止、启动或重建容器都不会删除它们。
