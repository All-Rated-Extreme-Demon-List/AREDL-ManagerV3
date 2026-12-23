import {
    ChatInputCommand,
    CommandData,
    CommandMetadata,
    Logger,
} from "commandkit";
import { ApplicationCommandOptionType, MessageFlags } from "discord.js";
import { enableUcShifts } from "@/config";
import { Submission } from "@/types/record";
import {
    buildShiftEmbed,
    fetchUcSubmissions,
    getActiveShifts,
    getUcIds,
    staffServerId,
} from "@/util/ucShifts";

export const metadata: CommandMetadata = { guilds: [staffServerId] };

export const command: CommandData = {
    name: "ucshift",
    description: "Commands for UC shifts",
    options: [
        {
            name: "view",
            description: "View the progress of your UC shift",
            type: ApplicationCommandOptionType.Subcommand,
        },
    ],
};

export const chatInput: ChatInputCommand = async ({ interaction }) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!enableUcShifts) {
        return await interaction.editReply(":x: UC shifts are disabled.");
    }

    const shift = (await getActiveShifts()).find(
        (shift) => shift.user === interaction.user.id
    );
    if (!shift) {
        return await interaction.editReply(
            ":x: You do not have a UC shift right now."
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
    return await interaction.editReply({
        embeds: [await buildShiftEmbed(shift, getUcIds(submissions))],
    });
};
