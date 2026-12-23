import { CronExpressionParser } from "cron-parser";

export const DAY_MS = 24 * 60 * 60 * 1000;

export const REMINDER_DAYS = [1, 2];

export const getShiftCycle = (
    schedule: string,
    now: Date
): { startAt: Date; endAt: Date } => {
    const startAt = CronExpressionParser.parse(schedule, {
        tz: "UTC",
        // prev() excludes the current date, and a week starts exactly on time
        currentDate: new Date(now.getTime() + 1),
    })
        .prev()
        .toDate();
    const endAt = CronExpressionParser.parse(schedule, {
        tz: "UTC",
        currentDate: startAt,
    })
        .next()
        .toDate();
    return { startAt, endAt };
};

const shuffle = <T>(items: T[]): T[] => {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [result[i], result[j]] = [result[j]!, result[i]!];
    }
    return result;
};

export const distributeRecords = <T>(
    records: T[],
    shifters: string[],
    max: number,
    getSubmitter: (record: T) => string | null | undefined
): Map<string, T[]> => {
    // shuffled so the same people don't always get the extra record
    const shifts = new Map<string, T[]>(shuffle(shifters).map((s) => [s, []]));

    for (const record of records) {
        const submitter = getSubmitter(record);
        let smallest: T[] | undefined;
        for (const [shifter, assigned] of shifts) {
            if (shifter === submitter || assigned.length >= max) continue;
            if (!smallest || assigned.length < smallest.length) {
                smallest = assigned;
            }
        }
        smallest?.push(record);
    }

    return new Map([...shifts].filter(([, assigned]) => assigned.length > 0));
};

export const getMissPenalty = (
    done: number,
    total: number,
    maxPenalty: number
): number => {
    // compare integers to avoid rounding errors at the tier boundaries
    const thirds = done * 3 >= total * 2 ? 1 : done * 3 >= total ? 2 : 3;
    // points are stored as integers
    return Math.round((maxPenalty * thirds) / 3);
};

export const getDueReminder = (
    msLeft: number,
    remindedDays: number | null
): number | null => {
    if (msLeft <= 0) return null;
    const due = REMINDER_DAYS.filter((days) => msLeft <= days * DAY_MS);
    if (due.length === 0) return null;
    const days = Math.min(...due);
    return remindedDays !== null && remindedDays <= days ? null : days;
};
