import * as guildRepo from "../repository/guilds.repository";
import * as typeRepo from "../repository/types.repository";

export type GuildPatch = guildRepo.GuildPatch;
export type NewType = typeRepo.NewType;
export type TypePatch = typeRepo.TypePatch;

/** Guild settings and ticket type writes for the settings screens and the setup. */
export const configWrites = {
    upsertGuild: guildRepo.upsertGuild,
    insertType: typeRepo.insertType,
    updateType: typeRepo.updateType,
    deleteType: typeRepo.deleteType,
    moveType: typeRepo.moveType,
    duplicateType: typeRepo.duplicateType,
};
