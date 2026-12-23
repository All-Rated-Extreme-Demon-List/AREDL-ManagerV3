import { task } from "@commandkit/tasks";
import { Logger } from "commandkit";
import { enableUcShifts } from "@/config";
import { runUcShifts, sendUcShiftReminders } from "@/util/ucShifts";

export default task({
    name: "ucShiftReminders",
    schedule: enableUcShifts ? "0 * * * *" : undefined, // hourly
    async prepare() {
        return enableUcShifts;
    },
    async execute({ client }) {
        await runUcShifts(client).catch((e) => {
            Logger.error("UC Shifts - Error validating or assigning shifts:");
            Logger.error(e);
        });
        await sendUcShiftReminders(client);
    },
});
