/**
 * OR choices in a diet plan: foods of the same day and slot with the same AlternativeGroup are
 * alternatives, of which the patient eats one ("Idli OR Dosa"). Totals over such foods are ranges:
 * every ordinary food, plus the lowest and the highest option of each group.
 */

export interface NutrientRange {
    min: number;
    max: number;
}

/**
 * The range of [value] summed over [items]. [groupOf] gives an item's OR group key (day, slot and
 * group number), or null for an ordinary food.
 */
export function sumRange<T>(items: T[], value: (item: T) => number, groupOf: (item: T) => string | null): NutrientRange {
    let min = 0;
    let max = 0;
    const groups = new Map<string, number[]>();
    for (const item of items) {
        const v = Number(value(item)) || 0;
        const key = groupOf(item);
        if (!key) {
            min += v;
            max += v;
        } else {
            groups.set(key, [...(groups.get(key) ?? []), v]);
        }
    }
    for (const values of groups.values()) {
        min += Math.min(...values);
        max += Math.max(...values);
    }
    return { min, max };
}

/** "1450" or "1450–1620" (en dash), after [format]. */
export function rangeText(range: NutrientRange, format: (n: number) => string = (n) => String(Math.round(n))): string {
    const lo = format(range.min);
    const hi = format(range.max);
    return lo === hi ? hi : `${lo}–${hi}`;
}

/** The OR group key of a plan or template meal entity, or null for an ordinary food. */
export const mealGroupKey = (m: { DayNumber?: number; MealSlot?: string; AlternativeGroup?: number | null }) =>
    m.AlternativeGroup ? `${m.DayNumber ?? 1}|${String(m.MealSlot ?? "").trim().toLowerCase()}|${m.AlternativeGroup}` : null;
