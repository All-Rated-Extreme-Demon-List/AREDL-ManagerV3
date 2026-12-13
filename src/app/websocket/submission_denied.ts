import {
    guildId,
    staffGuildId,
    platArchiveRecordsID,
    platRecordsID,
    classicArchiveRecordsID,
    classicRecordsID,
    ucRecordsID,
    enableSeparateStaffServer,
    adminsArchiveRecordsID,
} from "@/config";
import { api } from "@/api";
import { Client, EmbedBuilder } from "discord.js";
import { getCompletionTime } from "@/util/completionTime";
import { UnresolvedSubmission } from "@/types/record";
import { Logger } from "commandkit";
import { ExtendedLevel } from "@/types/level";
import { User } from "@/types/user";
import { db } from "@/db/prisma";
import {
    checkHiddenReviewerAction,
    isHiddenReviewer,
} from "@/util/reviewersAlert";
import { getUserDisplayValue } from "@/util";

export default {
    notification_type: "SUBMISSION_DENIED",
    handle: async (client: Client, data: UnresolvedSubmission) => {
        const isPlat =
            "completion_time" in data && data.completion_time !== null;

        const [levelResponse, submitterResponse, reviewerResponse] =
            await Promise.all([
                api.send<ExtendedLevel>(
                    `${isPlat ? "/platformer" : "/aredl"}/levels/${data.level_id}`,
                    "GET"
                ),
                api.send<User>(`/users/${data.submitted_by}`, "GET"),
                data.reviewer_id
                    ? api.send<User>(`/users/${data.reviewer_id}`, "GET")
                    : null,
            ]);

        if (levelResponse.error) {
            Logger.error(
                `Error fetching level data: ${levelResponse.data.message}`
            );
            return;
        }

        if (submitterResponse.error) {
            Logger.error(
                `Error fetching user data: ${submitterResponse.data.message}`
            );
            return;
        }
        if (reviewerResponse?.error) {
            Logger.error(
                `Error fetching reviewer data: ${reviewerResponse.data.message}`
            );
            return;
        }

        const level = levelResponse.data;
        const submitter = submitterResponse.data;
        const reviewer = reviewerResponse?.data;
        const reviewerDisplayValue = getUserDisplayValue(reviewer);
        const submitterDisplayValue = getUserDisplayValue(submitter);

        const hiddenReviewer = isHiddenReviewer(reviewer);

        await checkHiddenReviewerAction(client, reviewer, {
            submissionId: String(data.id),
            levelName: level.name,
            levelPosition: level.position,
            state: "Denied",
            isPlat,
        });

        const levelPositionDisplay =
            level.position !== null ? `#${level.position}` : "Pending";

        const archiveEmbed = new EmbedBuilder()
            .setColor(0xcc0000)
            .setTitle(`:x: [${levelPositionDisplay}] ${level.name}`)
            .addFields([
                {
                    name: "Record submitted by",
                    value: submitterDisplayValue,
                },
                {
                    name: "Record rejected by",
                    value: reviewerDisplayValue,
                },
                {
                    name: "Device",
                    value: data.mobile ? "Mobile" : "PC",
                    inline: true,
                },
                {
                    name: "Custom copy ID",
                    value:
                        !data.custom_copy_id || data.custom_copy_id === 0
                            ? "None"
                            : String(data.custom_copy_id),
                    inline: true,
                },
                ...(data.completion_time
                    ? [
                          {
                              name: "Completion time",
                              value: getCompletionTime(data.completion_time),
                          },
                      ]
                    : []),
                { name: "Completion link", value: data.video_url },
                { name: "Raw link", value: data.raw_url || "None" },
                { name: "Mod menu", value: data.mod_menu || "None" },
                {
                    name: "User notes",
                    value:
                        data.user_notes && data.user_notes !== ""
                            ? data.user_notes
                            : "None",
                },
                {
                    name: "Reviewer notes",
                    value:
                        data.reviewer_notes && data.reviewer_notes !== ""
                            ? data.reviewer_notes
                            : "None",
                },
                {
                    name: "Private Reviewer Notes",
                    value:
                        data.private_reviewer_notes &&
                        data.private_reviewer_notes !== ""
                            ? data.private_reviewer_notes
                            : "None",
                },
                {
                    name: "Link",
                    value: `[Open submission](https://aredl.net/staff/submissions/${data.id}?list=${isPlat ? "platformer" : "classic"})`,
                },
            ])
            .setTimestamp();

        // Create embed to send in public channel
        const publicEmbed = new EmbedBuilder()
            .setColor(0xcc0000)
            .setTitle(`:x: [${levelPositionDisplay}] ${level.name}`)
            .setDescription(
                "Denied\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800\u2800"
            )
            .addFields([
                {
                    name: "Record holder",
                    value: `${submitter.global_name}`,
                    inline: true,
                },
                {
                    name: "Device",
                    value: `${data.mobile ? "Mobile" : "PC"}`,
                    inline: true,
                },
                ...(data.completion_time
                    ? [
                          {
                              name: "Completion time",
                              value: getCompletionTime(data.completion_time),
                          },
                      ]
                    : []),
                ...(data?.reviewer_notes && data.reviewer_notes !== ""
                    ? [{ name: "Notes", value: data.reviewer_notes }]
                    : []),
            ]);

        // Send all messages simultaneously
        const guild = await client.guilds.fetch(guildId);
        const staffGuild = enableSeparateStaffServer
            ? await client.guilds.fetch(staffGuildId)
            : guild;

        const staffChannel = staffGuild.channels.cache.get(
            hiddenReviewer && adminsArchiveRecordsID
                ? adminsArchiveRecordsID
                : isPlat
                  ? platArchiveRecordsID
                  : classicArchiveRecordsID
        );

        const publicChannel = guild.channels.cache.get(
            isPlat ? platRecordsID : classicRecordsID
        );

        if (staffChannel && staffChannel.isSendable()) {
            staffChannel.send({ embeds: [archiveEmbed] });
        }

        if (publicChannel && publicChannel.isSendable()) {
            publicChannel.send({
                embeds: [publicEmbed],
                content: submitterResponse.data.discord_id
                    ? `<@${submitter.discord_id}>`
                    : undefined,
            });
            publicChannel.send({ content: `${data.video_url}` });
        }

        // Update UC thread if exists

        const ucThread = await db.ucThreads.findUnique({
            where: { submission_id: String(data.id) },
        });
        if (!ucThread) return;

        try {
            const ucChannel = await staffGuild.channels.fetch(ucRecordsID);
            if (!ucChannel || !ucChannel.isTextBased()) {
                Logger.error("UC channel not found or not valid.");
                return;
            }
            const firstMessage = await ucChannel.messages.fetch(
                ucThread.message_id
            );
            await firstMessage.reactions.removeAll();
            await firstMessage.react("❌");

            const thread = await staffGuild.channels.fetch(ucThread.thread_id);
            if (!thread || !thread.isThread()) {
                Logger.error("UC thread not found or not valid.");
                return;
            }
            const baseName = `[Denied] ${levelPositionDisplay} ${level.name} - ${submitter.global_name}`;
            await thread.setName(
                baseName.length > 100 ? `${baseName.slice(0, 97)}...` : baseName
            );

            await thread.send({
                embeds: [
                    new EmbedBuilder()
                        .setColor(0xcc0000)
                        .setTitle(":x: Denied")
                        .addFields([
                            {
                                name: "Denied by",
                                value: hiddenReviewer
                                    ? "Hidden User"
                                    : reviewerDisplayValue,
                            },
                            {
                                name: "Reviewer notes",
                                value:
                                    data.reviewer_notes &&
                                    data.reviewer_notes !== ""
                                        ? data.reviewer_notes
                                        : "None",
                                inline: true,
                            },
                            {
                                name: "Private reviewer notes",
                                value:
                                    data.private_reviewer_notes &&
                                    data.private_reviewer_notes !== ""
                                        ? data.private_reviewer_notes
                                        : "None",
                                inline: true,
                            },
                        ])
                        .setTimestamp(),
                ],
            });
        } catch (err) {
            Logger.error("Failed to update UC thread after deny:");
            Logger.error(err);
        }
    },
};
