import {
    AutocompleteCommand,
    ChatInputCommand,
    CommandData,
    CommandMetadata,
    Logger,
} from "commandkit";
import {
    ApplicationCommandOptionType,
    EmbedBuilder,
    MessageFlags,
} from "discord.js";
import { enableUcShifts, ucShiftMaxRecords } from "@/config";
import { db } from "@/db/prisma";
import { Submission } from "@/types/record";
import {
    buildShiftEmbed,
    fetchUcSubmissions,
    getActiveShifts,
    getCurrentCycle,
    getRecordLabel,
    getRecordLines,
    getUcIds,
    notifyShifter,
    staffServerId,
    toShiftRecord,
} from "@/util/ucShifts";

export const metadata: CommandMetadata = { guilds: [staffServerId] };

export const command: CommandData = {
    name: "ucshift-admin",
    description: "Commands for leaders to manage UC shifts",
    options: [
        {
            name: "view",
            description: "View the progress of someone's UC shift",
            type: ApplicationCommandOptionType.Subcommand,
            options: [
                {
                    name: "user",
                    description: "The user to view the shift of",
                    type: ApplicationCommandOptionType.User,
                    required: true,
                },
            ],
        },
        {
            name: "all",
            description: "View the progress of all UC shifts",
            type: ApplicationCommandOptionType.Subcommand,
        },
        {
            name: "assign",
            description:
                "Add a UC record to someone's shift, moving it if it's already assigned",
            type: ApplicationCommandOptionType.Subcommand,
            options: [
                {
                    name: "record",
                    description: "The record to assign",
                    type: ApplicationCommandOptionType.String,
                    required: true,
                    autocomplete: true,
                },
                {
                    name: "user",
                    description: "The user to assign the record to",
                    type: ApplicationCommandOptionType.User,
                    required: true,
                },
            ],
        },
        {
            name: "unassign",
            description: "Remove a record from its UC shift",
            type: ApplicationCommandOptionType.Subcommand,
            options: [
                {
                    name: "record",
                    description: "The record to remove",
                    type: ApplicationCommandOptionType.String,
                    required: true,
                    autocomplete: true,
                },
            ],
        },
        {
            name: "transfer",
            description:
                "Move all unfinished records from one UC shift to another",
            type: ApplicationCommandOptionType.Subcommand,
            options: [
                {
                    name: "from",
                    description: "The user to take the records from",
                    type: ApplicationCommandOptionType.User,
                    required: true,
                },
                {
                    name: "to",
                    description: "The user to give the records to",
                    type: ApplicationCommandOptionType.User,
                    required: true,
                },
            ],
        },
        {
            name: "excuse",
            description: "End someone's UC shift without changing their points",
            type: ApplicationCommandOptionType.Subcommand,
            options: [
                {
                    name: "user",
                    description: "The user to excuse",
                    type: ApplicationCommandOptionType.User,
                    required: true,
                },
            ],
        },
    ],
};

const CACHE_MS = 60_000;
let submissionsCache: { fetchedAt: number; data: Submission[] } | null = null;
const getCachedSubmissions = async (): Promise<Submission[]> => {
    if (
        !submissionsCache ||
        Date.now() - submissionsCache.fetchedAt > CACHE_MS
    ) {
        submissionsCache = {
            data: await fetchUcSubmissions(),
            fetchedAt: Date.now(),
        };
    }
    return submissionsCache.data;
};

export const autocomplete: AutocompleteCommand = async ({ interaction }) => {
    if (!enableUcShifts) return await interaction.respond([]);
    const focused = interaction.options.getFocused().toLowerCase();
    const records =
        interaction.options.getSubcommand() === "assign"
            ? (await getCachedSubmissions()).map(toShiftRecord)
            : (await getActiveShifts()).flatMap((shift) => shift.records);

    return await interaction.respond(
        records
            .map((record) => ({
                name: getRecordLabel(record),
                value: record.submissionId,
            }))
            .filter((choice) => choice.name.toLowerCase().includes(focused))
            .slice(0, 25)
    );
};

/** Take a record out of the active shift it's in, if any. */
const removeFromShift = async (submissionId: string, now: Date) => {
    const record = await db.ucShiftRecords.findFirst({
        where: {
            submissionId,
            shift: { status: "Running", endAt: { gt: now } },
        },
        include: { shift: true },
    });
    if (!record) return null;
    await db.$transaction([
        db.ucShiftRecords.delete({
            where: {
                shiftId_submissionId: { shiftId: record.shiftId, submissionId },
            },
        }),
        deleteIfEmpty(record.shiftId),
    ]);
    return record;
};

const deleteIfEmpty = (shiftId: string) =>
    db.ucShifts.deleteMany({ where: { id: shiftId, records: { none: {} } } });

export const chatInput: ChatInputCommand = async ({ interaction }) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!enableUcShifts) {
        return await interaction.editReply(":x: UC shifts are disabled.");
    }

    const subcommand = interaction.options.getSubcommand();
    const now = new Date();
    const shifts = await getActiveShifts(now);
    const getShift = (userId: string) =>
        shifts.find((shift) => shift.user === userId);

    if (subcommand === "unassign") {
        const submissionId = interaction.options.getString("record", true);
        const removed = await removeFromShift(submissionId, now);
        return await interaction.editReply(
            removed
                ? `:white_check_mark: Removed **${getRecordLabel(removed)}** from <@${removed.shift.user}>'s UC shift.`
                : ":x: This record isn't in a UC shift."
        );
    }

    if (subcommand === "excuse") {
        const user = interaction.options.getUser("user", true);
        const { count } = await db.ucShifts.updateMany({
            where: { user: user.id, status: "Running", endAt: { gt: now } },
            data: { status: "Excused" },
        });
        return await interaction.editReply(
            count > 0
                ? `:white_check_mark: Excused <@${user.id}> from their UC shift. Their unfinished records can now be assigned to someone else.`
                : `:x: <@${user.id}> does not have a UC shift.`
        );
    }

    let submissions: Submission[];
    try {
        submissions = await fetchUcSubmissions();
    } catch (e) {
        Logger.error(e);
        return await interaction.editReply(
            ":x: Error fetching the UC records!"
        );
    }
    const ucIds = getUcIds(submissions);

    if (subcommand === "view") {
        const user = interaction.options.getUser("user", true);
        const shift = getShift(user.id);
        if (!shift) {
            return await interaction.editReply(
                `:x: <@${user.id}> does not have a UC shift right now.`
            );
        }
        return await interaction.editReply({
            embeds: [await buildShiftEmbed(shift, ucIds)],
        });
    } else if (subcommand === "all") {
        const assignedIds = new Set(
            shifts.flatMap((shift) => shift.records.map((r) => r.submissionId))
        );
        const unassigned = submissions.filter((s) => !assignedIds.has(s.id));
        const progress = shifts
            .map((shift) => {
                const total = shift.records.length;
                const done = shift.records.filter(
                    (record) => !ucIds.has(record.submissionId)
                ).length;
                return { user: shift.user, done, total };
            })
            .sort((a, b) => b.done / b.total - a.done / a.total);
        const done = progress.reduce((sum, shift) => sum + shift.done, 0);
        const total = progress.reduce((sum, shift) => sum + shift.total, 0);
        const lines = progress.map((shift) => {
            const filled = Math.floor((shift.done / shift.total) * 10);
            return `${shift.done === shift.total ? "✅" : "⏳"} \`${"█".repeat(filled)}${"░".repeat(10 - filled)}\` **${shift.done}/${shift.total}** <@${shift.user}>`;
        });
        const maxLines = 60;
        if (lines.length > maxLines) {
            const hidden = lines.length - maxLines;
            lines.splice(maxLines, hidden, `...and ${hidden} more`);
        }
        const endAt = Math.floor(getCurrentCycle(now).endAt.getTime() / 1000);
        return await interaction.editReply({
            embeds: [
                new EmbedBuilder()
                    .setColor(0x75c8ff)
                    .setTitle("UC Shifts")
                    .setDescription(
                        lines.length > 0
                            ? lines.join("\n")
                            : "There are no UC shifts right now."
                    )
                    .addFields([
                        {
                            name: "Total",
                            value: `${done}/${total}`,
                            inline: true,
                        },
                        {
                            name: "Unassigned records",
                            value: `${unassigned.length}`,
                            inline: true,
                        },
                        {
                            name: "Ends at",
                            value: `<t:${endAt}:f>, <t:${endAt}:R>`,
                            inline: true,
                        },
                    ]),
            ],
        });
    } else if (subcommand === "assign") {
        const submissionId = interaction.options.getString("record", true);
        const user = interaction.options.getUser("user", true);
        const submission = submissions.find((s) => s.id === submissionId);
        if (!submission) {
            return await interaction.editReply(
                ":x: This is not a classic record under consideration. Please pick one from the list."
            );
        }
        if (user.bot) {
            return await interaction.editReply(
                ":x: Bots can't have a UC shift."
            );
        }
        if (submission.submitted_by.discord_id === user.id) {
            return await interaction.editReply(
                `:x: <@${user.id}> submitted this record themselves.`
            );
        }
        const target = getShift(user.id);
        if (target?.records.some((r) => r.submissionId === submissionId)) {
            return await interaction.editReply(
                `:x: This record is already in <@${user.id}>'s UC shift.`
            );
        }
        if (target && target.records.length >= ucShiftMaxRecords) {
            return await interaction.editReply(
                `:x: <@${user.id}>'s UC shift already has the maximum of ${ucShiftMaxRecords} records.`
            );
        }

        const removed = await removeFromShift(submissionId, now);
        const record = toShiftRecord(submission);
        const shift = target
            ? await db.ucShifts.update({
                  where: { id: target.id },
                  data: { records: { create: record } },
                  include: { records: true },
              })
            : await db.ucShifts.create({
                  data: {
                      user: user.id,
                      startAt: now,
                      endAt: getCurrentCycle(now).endAt,
                      records: { create: record },
                  },
                  include: { records: true },
              });
        await notifyShifter(
            interaction.client,
            user.id,
            (await buildShiftEmbed(shift, ucIds)).setTitle(
                ":inbox_tray: A record was added to your UC shift"
            )
        );
        return await interaction.editReply(
            `:white_check_mark: Assigned **${getRecordLabel(record)}** to <@${user.id}>${removed ? ` (previously <@${removed.shift.user}>)` : ""}.`
        );
    } else if (subcommand === "transfer") {
        const from = interaction.options.getUser("from", true);
        const to = interaction.options.getUser("to", true);
        if (from.id === to.id || to.bot) {
            return await interaction.editReply(
                ":x: Please pick a different user to give the records to."
            );
        }
        const source = getShift(from.id);
        const target = getShift(to.id);
        const ownIds = new Set(
            submissions
                .filter((s) => s.submitted_by.discord_id === to.id)
                .map((s) => s.id)
        );
        const unfinished =
            source?.records.filter((r) => ucIds.has(r.submissionId)) ?? [];
        const moving = unfinished.filter((r) => !ownIds.has(r.submissionId));
        if (!source || moving.length === 0) {
            return await interaction.editReply(
                `:x: <@${from.id}> does not have any unfinished UC records to transfer.`
            );
        }
        const newCount = (target?.records.length ?? 0) + moving.length;
        if (newCount > ucShiftMaxRecords) {
            return await interaction.editReply(
                `:x: <@${to.id}> would have ${newCount} records, but the maximum is ${ucShiftMaxRecords}.`
            );
        }

        const shift = await db.$transaction(async (tx) => {
            const { id } =
                target ??
                (await tx.ucShifts.create({
                    data: { user: to.id, startAt: now, endAt: source.endAt },
                }));
            await tx.ucShiftRecords.updateMany({
                where: {
                    shiftId: source.id,
                    submissionId: { in: moving.map((r) => r.submissionId) },
                },
                data: { shiftId: id },
            });
            await tx.ucShifts.deleteMany({
                where: { id: source.id, records: { none: {} } },
            });
            return await tx.ucShifts.findUniqueOrThrow({
                where: { id },
                include: { records: true },
            });
        });
        await notifyShifter(
            interaction.client,
            to.id,
            (await buildShiftEmbed(shift, ucIds)).setTitle(
                `:inbox_tray: ${moving.length} record(s) were added to your UC shift`
            )
        );
        const skipped = unfinished.length - moving.length;
        return await interaction.editReply({
            content: `:white_check_mark: Moved ${moving.length} record(s) from <@${from.id}> to <@${to.id}>.${skipped > 0 ? ` ${skipped} record(s) submitted by <@${to.id}> were not moved.` : ""}`,
            embeds: [
                new EmbedBuilder()
                    .setColor(0x8fce00)
                    .setDescription(await getRecordLines(moving, () => false)),
            ],
        });
    }
};
