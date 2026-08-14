package cn.mcportable.afkminer;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.command.v2.CommandRegistrationCallback;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.minecraft.block.BlockState;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.command.CommandManager;
import net.minecraft.server.command.ServerCommandSource;
import net.minecraft.server.network.ServerPlayerEntity;
import net.minecraft.text.Text;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;

import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.UUID;

public final class AfkMinerMod implements ModInitializer {
    public static final String MOD_ID = "mc_launcher_afk_miner";
    private final Map<UUID, MiningSession> sessions = new HashMap<>();

    @Override
    public void onInitialize() {
        CommandRegistrationCallback.EVENT.register((dispatcher, registryAccess, environment) -> registerCommands(dispatcher));
        ServerTickEvents.END_SERVER_TICK.register(this::tick);
        ServerLifecycleEvents.SERVER_STOPPING.register(server -> clearAll());
        System.out.println("[AFK Miner] Ready for Minecraft 1.21.11");
    }

    private void registerCommands(CommandDispatcher<ServerCommandSource> dispatcher) {
        dispatcher.register(CommandManager.literal("afkminer")
            .then(CommandManager.literal("start").executes(context -> start(context.getSource())))
            .then(CommandManager.literal("stop").executes(context -> stop(context.getSource())))
            .then(CommandManager.literal("status").executes(context -> status(context.getSource()))));
    }

    private int start(ServerCommandSource source) throws CommandSyntaxException {
        ServerPlayerEntity player = source.getPlayerOrThrow();
        Direction direction = player.getHorizontalFacing();
        sessions.put(player.getUuid(), new MiningSession(direction, player.getBlockPos().offset(direction)));
        source.sendFeedback(() -> Text.literal("挂机挖矿已启动：将朝 " + direction.asString() + " 挖掘两格高直线矿道，直到镐损坏。"), false);
        return 1;
    }

    private int stop(ServerCommandSource source) throws CommandSyntaxException {
        ServerPlayerEntity player = source.getPlayerOrThrow();
        MiningSession removed = sessions.remove(player.getUuid());
        if (removed != null) clearProgress(player, removed);
        source.sendFeedback(() -> Text.literal("挂机挖矿已停止。"), false);
        return removed == null ? 0 : 1;
    }

    private int status(ServerCommandSource source) throws CommandSyntaxException {
        ServerPlayerEntity player = source.getPlayerOrThrow();
        MiningSession session = sessions.get(player.getUuid());
        String message = session == null
            ? "挂机挖矿：未启用"
            : "挂机挖矿：运行中，已挖掘 " + session.blocksMined + " 个方块";
        source.sendFeedback(() -> Text.literal(message), false);
        return session == null ? 0 : 1;
    }

    private void tick(MinecraftServer server) {
        Iterator<Map.Entry<UUID, MiningSession>> iterator = sessions.entrySet().iterator();
        while (iterator.hasNext()) {
            Map.Entry<UUID, MiningSession> entry = iterator.next();
            ServerPlayerEntity player = server.getPlayerManager().getPlayer(entry.getKey());
            MiningSession session = entry.getValue();
            if (player == null) {
                iterator.remove();
                continue;
            }
            if (!player.isAlive() || player.isSpectator()) {
                clearProgress(player, session);
                continue;
            }
            if (!holdingPickaxe(player)) {
                clearProgress(player, session);
                iterator.remove();
                player.sendMessage(Text.literal("挂机挖矿已停止：主手镐已经损坏或被移走。"), false);
                continue;
            }
            if (!mineTunnel(player, session)) iterator.remove();
        }
    }

    private boolean mineTunnel(ServerPlayerEntity player, MiningSession session) {
        BlockPos foot = session.nextFoot;
        BlockPos head = foot.up();
        BlockPos floor = foot.down();
        var world = player.getEntityWorld();

        double distanceX = player.getX() - (foot.getX() + 0.5D);
        double distanceZ = player.getZ() - (foot.getZ() + 0.5D);
        if (distanceX * distanceX + distanceZ * distanceZ > 6.25D) {
            clearProgress(player, session);
            player.sendMessage(Text.literal("挂机挖矿已停止：玩家偏离了锁定的直线矿道。"), false);
            return false;
        }
        if (world.getBlockState(floor).isAir() || !world.getFluidState(floor).isEmpty()
            || !world.getFluidState(foot).isEmpty() || !world.getFluidState(head).isEmpty()) {
            clearProgress(player, session);
            player.sendMessage(Text.literal("挂机挖矿已停止：前方存在空洞或液体。"), false);
            return false;
        }

        BlockPos target = !world.getBlockState(foot).isAir() ? foot
            : !world.getBlockState(head).isAir() ? head : null;
        if (target == null) {
            clearProgress(player, session);
            player.requestTeleport(foot.getX() + 0.5D, player.getY(), foot.getZ() + 0.5D);
            session.nextFoot = foot.offset(session.direction);
            return true;
        }

        BlockState state = world.getBlockState(target);
        if (state.getHardness(world, target) < 0.0F) {
            clearProgress(player, session);
            player.sendMessage(Text.literal("挂机挖矿已停止：前方存在无法破坏的方块。"), false);
            return false;
        }

        if (!target.equals(session.target)) {
            clearProgress(player, session);
            session.target = target.toImmutable();
        }

        session.progress += state.calcBlockBreakingDelta(player, world, target);
        int stage = Math.min(9, Math.max(0, (int) (session.progress * 10.0F)));
        world.setBlockBreakingInfo(player.getId(), target, stage);

        if (session.progress >= 1.0F) {
            boolean mined = player.interactionManager.tryBreakBlock(target);
            world.setBlockBreakingInfo(player.getId(), target, -1);
            session.target = null;
            session.progress = 0.0F;
            if (mined) session.blocksMined++;
        }
        return true;
    }

    private boolean holdingPickaxe(ServerPlayerEntity player) {
        return player.getMainHandStack().isIn(ItemTags.PICKAXES);
    }

    private void clearProgress(ServerPlayerEntity player, MiningSession session) {
        if (session.target != null) player.getEntityWorld().setBlockBreakingInfo(player.getId(), session.target, -1);
        session.target = null;
        session.progress = 0.0F;
    }

    private void clearAll() {
        sessions.clear();
    }

    private static final class MiningSession {
        private final Direction direction;
        private BlockPos nextFoot;
        private BlockPos target;
        private float progress;
        private long blocksMined;

        private MiningSession(Direction direction, BlockPos nextFoot) {
            this.direction = direction;
            this.nextFoot = nextFoot.toImmutable();
        }
    }
}
