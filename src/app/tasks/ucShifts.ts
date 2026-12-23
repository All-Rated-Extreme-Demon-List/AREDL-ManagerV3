import { task } from "@commandkit/tasks";
import { enableUcShifts, ucShiftSchedule } from "@/config";
import { runUcShifts } from "@/util/ucShifts";
import { Logger } from "commandkit";

export default task({
    name: "ucShifts",
    schedule: enableUcShifts ? ucShiftSchedule : undefined,
    timezone: "UTC",
    async prepare() {
        return enableUcShifts;
    },
    async execute({ client }) {
        Logger.log("Running UC shifts validation");
        await runUcShifts(client);
    },
});
