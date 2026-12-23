import { randomUUID } from "node:crypto";
import {
    Client,
    EmbedBuilder,
    escapeMarkdown,
    Guild,
    MessageCreateOptions,
} from "discord.js";
import { Logger } from "commandkit";
import { api } from "@/api";
import {
  completedShiftsID,
    enableSeparateStaffServer,
    enableStaffPoints,
    filterByGuildMembers,
    guildId,
    maxPoints,
    maxPointsOnUcShiftMiss,
    pointsOnUcShiftComplete,
    shiftsStartedID,
    staffGuildId,
    ucShifterRoleID,
    ucShiftLogsChannel,
    ucShiftMaxRecords,
    ucShiftSchedule,
} from "@/config";
import { db } from "@/db/prisma";
import { Submission } from "@/types/record";
import {
    DAY_MS,
    distributeRecords,
    getDueReminder,
    getMissPenalty,
    getShiftCycle,
} from "@/util/ucShiftLogic";
import type { ucShiftRecords, ucShifts } from "../../generated/prisma/client";

export type UcShift = ucShifts & { records: ucShiftRecords[] };

export const staffServerId = enableSeparateStaffServer ? staffGuildId : guildId;

export const fetchUcSubmissions = async (): Promise<Submission[]> => {
    const response = await api.getAllPages<Submission>("/aredl/submissions", {
        status_filter: "UnderConsideration",
    });
    if (response.error) {
        throw new Error(
            `Error getting UC submissions: status ${response.status}, ${response.data.message}`
        );
    }
    return response.data.sort(
        (a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at)
    );
};

export const getUcIds = (submissions: Submission[]): Set<string> =>
    new Set(submissions.map((submission) => submission.id));

export const getCurrentCycle = (now = new Date()) =>
    getShiftCycle(ucShiftSchedule, now);

export const getActiveShifts = (now = new Date()): Promise<UcShift[]> =>
    db.ucShifts.findMany({
        where: { status: "Running", endAt: { gt: now } },
        include: { records: true },
    });

export const toShiftRecord = (submission: Submission) => ({
    submissionId: submission.id,
    levelName: submission.level.name,
    levelPosition: submission.level.position,
    submitter: submission.submitted_by.global_name,
});

const timestamp = (date: Date, style: string) =>
    `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;

export const getRecordLabel = (
    record: Pick<ucShiftRecords, "levelName" | "levelPosition" | "submitter">
): string => {
    const position =
        record.levelPosition !== null ? `#${record.levelPosition}` : "Pending";
    const label = `[${position}] ${record.submitter} - ${record.levelName}`;
    return label.length > 70 ? `${label.slice(0, 67)}...` : label;
};

export const getRecordLines = async (
    records: ucShiftRecords[],
    isDone: (subm: ucShiftRecords) => boolean
): Promise<string> => {
    const threads = new Map(
        (
            await db.ucThreads.findMany({
                where: {
                    submission_id: { in: records.map((r) => r.submissionId) },
                },
            })
        ).map((thread) => [thread.submission_id, thread.thread_id])
    );
    return records
        .map((record) => {
            const threadId = threads.get(record.submissionId);
            // records without a known thread link to the website instead
            const url = threadId
                ? `https://discord.com/channels/${staffServerId}/${threadId}`
                : `https://aredl.net/staff/submissions/${record.submissionId}?list=classic`;
            const label = escapeMarkdown(
                getRecordLabel(record).replace(/\[/g, "(").replace(/\]/g, ")")
            );
            return `${isDone(record) ? ":white_check_mark:" : ":yellow_circle:"} [${label}](${url})`;
        })
        .join("\n");
};

export const buildShiftEmbed = async (
    shift: UcShift,
    ucIds: Set<string>
): Promise<EmbedBuilder> => {
    const isDone = (record: ucShiftRecords) => !ucIds.has(record.submissionId);
    const done = shift.records.filter(isDone).length;
    const total = shift.records.length;
    return new EmbedBuilder()
        .setColor(done === total ? 0x8fce00 : 0xffff00)
        .setTitle(":hourglass: UC Shift")
        .setDescription(
            `<@${shift.user}>\n\n${await getRecordLines(shift.records, isDone)}`
        )
        .addFields([
            { name: "Progress", value: `${done}/${total}`, inline: true },
            {
                name: "Ends at",
                value: `${timestamp(shift.endAt, "f")}, ${timestamp(shift.endAt, "R")}`,
                inline: true,
            },
        ]);
};

const sendToStaffChannel = async (
    guild: Guild,
    channelId: string,
    message: MessageCreateOptions
) => {
    try {
        const channel = await guild.channels.fetch(channelId);
        if (!channel?.isSendable()) {
            throw new Error("channel not found or not sendable");
        }
        await channel.send(message);
    } catch (e) {
        Logger.error(
            `UC Shifts - Could not send to channel ${channelId}: ${e}`
        );
    }
};

export const notifyShifter = async (
    client: Client,
    userId: string,
    embed: EmbedBuilder
) => {
    try {
        const user = await client.users.fetch(userId);
        await user.send({ embeds: [embed] });
    } catch {
        const guild = await client.guilds.fetch(staffServerId);
        await sendToStaffChannel(guild, shiftsStartedID, {
            content: `<@${userId}>`,
            embeds: [embed],
        });
    }
};

const wantsPings = async (userId: string): Promise<boolean> =>
    (await db.settings.findUnique({ where: { user: userId } }))?.shiftPings !==
    false;

const hasLeftGuild = async (guild: Guild, userId: string): Promise<boolean> => {
    try {
        await guild.members.fetch(userId);
        return false;
    } catch (e) {
        // 10007: Unknown Member, 10013: Unknown User
        return [10007, 10013].includes(Number((e as { code?: unknown }).code));
    }
};

const validateShift = async (
    guild: Guild,
    shift: UcShift,
    ucIds: Set<string>
): Promise<EmbedBuilder | null> => {
    const doneIds = shift.records
        .map((record) => record.submissionId)
        .filter((id) => !ucIds.has(id));
    const done = doneIds.length;
    const total = shift.records.length;
    const completed = done === total;
    const updatePoints =
        enableStaffPoints &&
        !(filterByGuildMembers && (await hasLeftGuild(guild, shift.user)));

    const result = await db.$transaction(async (tx) => {
        const { count } = await tx.ucShifts.updateMany({
            where: { id: shift.id, status: "Running" },
            data: { status: completed ? "Completed" : "Missed" },
        });
        if (count === 0) return null; // already validated by another run

        await tx.ucShiftRecords.updateMany({
            where: { shiftId: shift.id, submissionId: { in: doneIds } },
            data: { completed: true },
        });
        if (!updatePoints) return { points: null };

        const { points: before } = await tx.staff_points.upsert({
            where: { user: shift.user },
            create: { user: shift.user },
            update: {},
        });
        const after = completed
            ? Math.min(before + pointsOnUcShiftComplete, maxPoints)
            : Math.max(
                  before - getMissPenalty(done, total, maxPointsOnUcShiftMiss),
                  0
              );
        await tx.staff_points.update({
            where: { user: shift.user },
            data: { points: after },
        });
        await tx.ucShifts.update({
            where: { id: shift.id },
            data: { pointsChange: after - before },
        });
        return { points: { before, after } };
    });
    if (!result) return null;

    return new EmbedBuilder()
        .setColor(completed ? 0x8fce00 : 0xcc0000)
        .setTitle(
            completed
                ? ":white_check_mark: UC shift complete!"
                : ":x: UC shift missed..."
        )
        .setDescription(`<@${shift.user}>`)
        .addFields([
            { name: "Count", value: `${done}/${total}`, inline: true },
            {
                name: "Time",
                value: `${timestamp(shift.startAt, "f")} - ${timestamp(shift.endAt, "f")}`,
                inline: true,
            },
            {
                name: "Points",
                value: result.points
                    ? `${result.points.before} → ${result.points.after}`
                    : "N/A",
                inline: true,
            },
        ])
        .setTimestamp();
};

const validateShifts = async (
    guild: Guild,
    shifts: UcShift[],
    ucIds: Set<string>
) => {
    const completed: EmbedBuilder[] = [];
    const missed: EmbedBuilder[] = [];
    for (const shift of shifts) {
        const embed = await validateShift(guild, shift, ucIds);
        if (!embed) continue;
        const isComplete = shift.records.every(
            (record) => !ucIds.has(record.submissionId)
        );
        (isComplete ? completed : missed).push(embed);
    }
    const embeds = [...completed, ...missed];
    for (let i = 0; i < embeds.length; i += 10) {
        await sendToStaffChannel(guild, completedShiftsID, {
            embeds: embeds.slice(i, i + 10),
        });
    }
};

const assignShifts = async (
    guild: Guild,
    submissions: Submission[],
    cycle: { startAt: Date; endAt: Date },
    now: Date
) => {
    const role = await guild.roles.fetch(ucShifterRoleID).catch(() => null);
    if (!role) {
        throw new Error(
            `UC Shifter role ${ucShifterRoleID} not found in the staff server`
        );
    }
    const members = await guild.members.fetch();
    const shifters = members
        .filter((m) => !m.user.bot && m.roles.cache.has(ucShifterRoleID))
        .map((m) => m.id);
    if (shifters.length === 0) {
        Logger.warn("UC Shifts - Nobody has the UC Shifter role");
        return;
    }

    // normally empty, unless a leader created a shift before this ran
    const active = await getActiveShifts(now);
    const takenIds = new Set(
        active.flatMap((shift) => shift.records.map((r) => r.submissionId))
    );
    const busyUsers = new Set(active.map((shift) => shift.user));

    const records = submissions.filter((s) => !takenIds.has(s.id));
    const assignments = distributeRecords(
        records,
        shifters.filter((user) => !busyUsers.has(user)),
        ucShiftMaxRecords,
        (submission) => submission.submitted_by.discord_id
    );
    const shifts = [...assignments].map(([user, assigned]) => ({
        id: randomUUID(),
        user,
        assigned,
    }));

    try {
        await db.$transaction([
            // fails if this week's shifts were already assigned
            db.ucShiftCycles.create({ data: { startAt: cycle.startAt } }),
            db.ucShifts.createMany({
                data: shifts.map(({ id, user }) => ({ id, user, ...cycle })),
            }),
            db.ucShiftRecords.createMany({
                data: shifts.flatMap(({ id, assigned }) =>
                    assigned.map((submission) => ({
                        shiftId: id,
                        ...toShiftRecord(submission),
                    }))
                ),
            }),
        ]);
    } catch (e) {
        if ((e as { code?: unknown }).code === "P2002") return;
        throw e;
    }

    const assignedCount = shifts.reduce((n, s) => n + s.assigned.length, 0);
    Logger.info(
        `UC Shifts - Assigned ${assignedCount}/${records.length} records to ${shifts.length} shifters`
    );

    const ucIds = getUcIds(submissions);
    const created = await db.ucShifts.findMany({
        where: { id: { in: shifts.map((shift) => shift.id) } },
        include: { records: true },
    });
    for (const shift of created) {
        const embed = await buildShiftEmbed(shift, ucIds);
        await sendToStaffChannel(guild, ucShiftLogsChannel, {
            content: (await wantsPings(shift.user))
                ? `<@${shift.user}>`
                : undefined,
            embeds: [embed.setTitle(":white_check_mark: UC shift started!")],
        });
    }
};

let currentRun: Promise<void> | null = null;

// safe to call at any time and more than once
export const runUcShifts = (client: Client): Promise<void> => {
    currentRun ??= (async () => {
        const now = new Date();
        const ended = await db.ucShifts.findMany({
            where: { status: "Running", endAt: { lte: now } },
            include: { records: true },
        });
        const cycle = getCurrentCycle(now);
        // don't hand out shifts in the middle of the week
        const shouldAssign =
            now.getTime() - cycle.startAt.getTime() < DAY_MS &&
            !(await db.ucShiftCycles.findUnique({
                where: { startAt: cycle.startAt },
            }));
        if (ended.length === 0 && !shouldAssign) return;

        const guild = await client.guilds.fetch(staffServerId);
        const submissions = await fetchUcSubmissions();
        await validateShifts(guild, ended, getUcIds(submissions));
        if (shouldAssign) {
            await assignShifts(guild, submissions, cycle, now);
        }
    })().finally(() => {
        currentRun = null;
    });
    return currentRun;
};

export const sendUcShiftReminders = async (client: Client) => {
    const now = new Date();
    const due = (await getActiveShifts(now)).flatMap((shift) => {
        const days = getDueReminder(
            shift.endAt.getTime() - now.getTime(),
            shift.remindedDays
        );
        return days === null ? [] : [{ shift, days }];
    });
    if (due.length === 0) return;

    const ucIds = getUcIds(await fetchUcSubmissions());
    for (const { shift, days } of due) {
        const remaining = shift.records.filter((record) =>
            ucIds.has(record.submissionId)
        );
        if (remaining.length === 0) continue;

        // mark as sent first, so overlapping runs can't send it twice
        const { count } = await db.ucShifts.updateMany({
            where: { id: shift.id, remindedDays: shift.remindedDays },
            data: { remindedDays: days },
        });
        if (count === 0 || !(await wantsPings(shift.user))) continue;

        await notifyShifter(
            client,
            shift.user,
            new EmbedBuilder()
                .setColor(0xf59842)
                .setTitle(":warning: UC Shift Reminder")
                .setDescription(
                    `Your UC shift ends ${timestamp(shift.endAt, "R")} and **${remaining.length}/${shift.records.length}** records are still under consideration!\n\n${await getRecordLines(remaining, () => false)}`
                )
                .setTimestamp()
        );
    }
};
