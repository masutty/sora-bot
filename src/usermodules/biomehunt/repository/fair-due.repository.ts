/** One tick's read of a list shared by every server. */
export interface DueBatch {
    now: Date;
    /** The most rows one server gets. */
    perGuild: number;
    /** The most rows in all. */
    total: number;
    /** Left out of the read, so they take nobody's place (see `createFairRunner`). */
    skip: { keys: string[]; guilds: string[] };
}

/** SQL written in the code, never a value from outside. Names are columns of `from`, which is read as `t`. */
interface DueSource {
    from: string;
    guild: string;
    due: string;
    /** Identifies a row, as `skip.keys` has it. */
    key: string;
    where: string;
}

/**
 * The query for the due rows, oldest first, in turns: every server's first row comes before any server's second, so a full batch
 * never belongs to one server.
 */
export function fairDueSql({ from, guild, due, key, where }: DueSource, batch: DueBatch): [sql: string, params: unknown[]] {
    return [
        `SELECT * FROM (
             SELECT t.*, ROW_NUMBER() OVER (PARTITION BY t.${guild} ORDER BY t.${due}, t.${key}) AS turn
             FROM ${from} t
             WHERE ${where} AND t.${due} <= $1 AND t.${key}::text <> ALL($2::text[]) AND t.${guild} <> ALL($3::text[])
         ) due
         WHERE turn <= $4
         ORDER BY turn, ${due}, ${key}
         LIMIT $5`,
        [batch.now, batch.skip.keys, batch.skip.guilds, batch.perGuild, batch.total],
    ];
}
