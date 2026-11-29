/** Builds the `SET` list for an UPDATE from the defined keys of `patch`; JSON columns are stringified (pg would send arrays as PG arrays). */
export function buildSet<T extends object>(
    patch: Partial<T>,
    columns: readonly (keyof T & string)[],
    jsonColumns: readonly string[],
    firstParam: number,
): { sets: string; params: unknown[] } | null {
    const used = columns.filter((column) => patch[column] !== undefined);
    if (used.length === 0) return null;
    const params = used.map((column) => {
        const value = patch[column];
        return jsonColumns.includes(column) && value !== null ? JSON.stringify(value) : value;
    });
    const sets = used.map((column, i) => `${column} = $${firstParam + i}`).join(", ");
    return { sets, params };
}

export const json = (value: unknown): string | null => (value === null || value === undefined ? null : JSON.stringify(value));
