# MC Launcher AFK Miner

面向 Minecraft 1.21.11 + Fabric 的服务端挂机挖矿模组。玩家无需安装客户端模组。

- `/afkminer start`：锁定玩家当前朝向，自动挖掘两格高的直线矿道并向前推进。
- `/afkminer stop`：停止自动挖掘。
- `/afkminer status`：查看状态和本次挖掘数量。
- 使用主手镐和原版方块硬度，镐完全损坏或被移走时自动停止。
- 遇到液体、前方临空、无法破坏的方块或玩家偏离矿道时自动停止。
- 玩家离线后会清除任务，不会创建无人在线的假玩家。

此功能适合朋友私服。它不包含寻路、自动移动、自动丢弃物品，也不能保证与领地保护类模组兼容。

构建需要 JDK 21：

```bash
gradle build
```

产物位于 `build/libs/mc-launcher-afk-miner-0.1.0.jar`。
