import { BaseUser } from "./user";
import { ProfileRecord } from "./record";
import { NamedId } from "./api";

export interface BaseLevel extends NamedId {
    level_id: number;
    two_player: boolean;
    position: number | null;
    points: number;
    legacy: boolean;
}

export interface Level extends BaseLevel {
    publisher_id: string;
    tags: string[];
}

export interface ExtendedLevel extends Omit<Level, "tags"> {
    tags: NamedId[];
    description: string | null;
    song: number;
    edel_enjoyment: number;
    is_edel_pending: boolean;
    gddl_tier: number;
    nlw_tier: string | null;
    publisher: BaseUser;
    verifications: ProfileRecord[];
}

export interface PackTier extends NamedId {
    color: string;
}

export interface Pack extends NamedId {
    tier: PackTier;
}
