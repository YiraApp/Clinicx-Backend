import { AppDataSource } from "../../config/database.js";
import { PatientDietMealLog } from "../../models/Diet/patient-diet-meal-log.model.js";
import { DietValidationError } from "./diet-validation.js";
import { mealGroupKey, sumRange, type NutrientRange } from "./diet-alternatives.js";
import { dateOnly, parseLogDate, rotationDayFor, utcDay } from "./patient-diet-plan.service.js";

/**
 * The doctor's view of how a patient is following a diet plan: for each date, the planned foods,
 * meal by meal, whether the patient marked each one eaten (and its photo), calories and how much
 * of the day's plan was eaten. Built from the patient's meal records (PatientDietMealLogs).
 *
 * Plan meals are re-created when a plan is edited, so a record is matched to a planned food by its
 * meal id first and then by slot and food name; a record that matches nothing is listed as no
 * longer on the plan.
 */

export const MAX_TRACKING_DAYS = 62;

type FoodStatus = "eaten" | "not-eaten" | "not-recorded";

export interface TrackedFood {
    mealId: number;
    foodName: string;
    portion: string;
    calories: number;
    /** Same group number = an OR choice in this slot. */
    alternativeGroup: number | null;
    status: FoodStatus;
    photoUrl: string | null;
    recordedAt: string | null;
}

export interface TrackedDay {
    date: string;
    /** The plan's rotation day on this date. */
    dayNumber: number;
    /** Items on the plan that day; an OR choice counts once. */
    items: number;
    eatenItems: number;
    /** Percent of the day's items eaten; null when nothing was planned. */
    adherence: number | null;
    plannedCalories: NutrientRange;
    eatenCalories: number;
    photos: number;
    /** The patient recorded something that day (eaten, not eaten or a photo). */
    recorded: boolean;
    slots: { name: string; time: string; foods: TrackedFood[] }[];
    /** Records whose food is no longer on the plan (the plan was edited after). */
    other: { foodName: string; mealSlot: string; isEaten: boolean; photoUrl: string | null }[];
}

export interface PlanTracking {
    from: string;
    to: string;
    summary: {
        days: number;
        daysRecorded: number;
        /** Average percent eaten over the days the patient recorded; null when none. */
        averageAdherence: number | null;
        photos: number;
    };
    /** Newest first. */
    days: TrackedDay[];
}

const minutesOf = (time?: string | null) => {
    const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(String(time ?? "").trim());
    if (!m) return 24 * 60;
    let h = Number(m[1]) % 12;
    if (m[3]?.toUpperCase() === "PM") h += 12;
    if (!m[3]) h = Number(m[1]);
    return h * 60 + Number(m[2]);
};

/** Saved calories, else from the macros, else the linked food's per-serving value (as the screens do). */
function mealCalories(m: any): number {
    if (Number(m.Calories) > 0) return Math.round(Number(m.Calories));
    const fromMacros = Math.round((Number(m.ProteinG) || 0) * 4 + (Number(m.CarbsG) || 0) * 4 + (Number(m.FatG) || 0) * 9);
    if (fromMacros > 0) return fromMacros;
    const perServing = Number(m.FoodItem?.CaloriesPerServing) || 0;
    return perServing > 0 ? Math.round(perServing * (Number(m.Quantity) > 0 ? Number(m.Quantity) : 1)) : 0;
}

function portionOf(m: any): string {
    const qty = Number(m.Quantity) || 1;
    const unit = String(m.Unit || "serving").trim();
    const weight = Number(m.WeightAmount) > 0 ? `${Math.round(Number(m.WeightAmount) * 10) / 10} ${m.WeightUnit || "g"}` : "";
    return [`${Math.round(qty * 10) / 10} ${unit}`, weight].filter(Boolean).join(" · ");
}

/** Today's date where the clinic is (the server runs on India time). */
function localToday(): string {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const addDays = (date: string, days: number) => new Date((utcDay(date) + days) * 86_400_000).toISOString().slice(0, 10);
const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();

export class DietTrackingService {
    private get logs() {
        return AppDataSource.getRepository(PatientDietMealLog);
    }

    /**
     * [plan] with its Meals (and their FoodItem). [fromRaw]/[toRaw] default to the last 14 days of the
     * plan up to today; the range is kept within the plan's dates and today.
     */
    async forPlan(plan: any, fromRaw?: unknown, toRaw?: unknown): Promise<PlanTracking> {
        const start = dateOnly(plan.StartDate);
        if (!start) throw new DietValidationError("This plan has no start date.");
        const today = localToday();
        const planEnd = dateOnly(plan.EndDate);
        const lastDay = planEnd && planEnd < today ? planEnd : today;

        let to = toRaw ? parseLogDate(toRaw, "To date") : lastDay;
        let from = fromRaw ? parseLogDate(fromRaw, "From date") : addDays(to, -13);
        if (to > lastDay) to = lastDay;
        if (from < start) from = start;
        if (to < from) return { from, to: from, summary: { days: 0, daysRecorded: 0, averageAdherence: null, photos: 0 }, days: [] };
        if (utcDay(to) - utcDay(from) + 1 > MAX_TRACKING_DAYS) {
            throw new DietValidationError(`Ask for at most ${MAX_TRACKING_DAYS} days at a time.`);
        }

        const meals: any[] = plan.Meals ?? [];
        const logs = await this.logs.createQueryBuilder("l")
            .where("l.PlanId = :planId AND l.LogDate BETWEEN :from AND :to", { planId: plan.Id, from, to })
            .getMany();
        const logsByDate = new Map<string, PatientDietMealLog[]>();
        for (const log of logs) {
            const date = dateOnly(log.LogDate as any) ?? "";
            logsByDate.set(date, [...(logsByDate.get(date) ?? []), log]);
        }

        const days: TrackedDay[] = [];
        for (let date = to; date >= from; date = addDays(date, -1)) {
            const dayNumber = rotationDayFor(plan, date) ?? 1;
            const planned = meals
                .filter((m) => Number(m.DayNumber) === dayNumber)
                .sort((a, b) => minutesOf(a.MealTime) - minutesOf(b.MealTime) || (a.SortOrder ?? 0) - (b.SortOrder ?? 0));
            const unmatched = [...(logsByDate.get(date) ?? [])];
            const take = (find: (log: PatientDietMealLog) => boolean) => {
                const i = unmatched.findIndex(find);
                return i < 0 ? null : unmatched.splice(i, 1)[0];
            };
            // By meal id first, then by slot and food name
            const logFor = new Map<number, PatientDietMealLog | null>();
            for (const m of planned) logFor.set(m.Id, take((l) => l.PlanMealId === m.Id));
            for (const m of planned) {
                if (!logFor.get(m.Id)) logFor.set(m.Id, take((l) => norm(l.MealSlot) === norm(m.MealSlot) && norm(l.FoodName) === norm(m.FoodName)));
            }

            const slots = new Map<string, { name: string; time: string; foods: TrackedFood[] }>();
            for (const m of planned) {
                const log = logFor.get(m.Id) ?? null;
                const key = norm(m.MealSlot);
                const slot = slots.get(key) ?? { name: String(m.MealSlot), time: String(m.MealTime ?? ""), foods: [] as TrackedFood[] };
                slot.foods.push({
                    mealId: m.Id,
                    foodName: m.FoodName,
                    portion: portionOf(m),
                    calories: mealCalories(m),
                    alternativeGroup: m.AlternativeGroup ?? null,
                    status: (!log ? "not-recorded" : log.IsEaten ? "eaten" : "not-eaten") as FoodStatus,
                    photoUrl: log?.PhotoUrl ?? null,
                    recordedAt: log ? new Date(log.UpdatedAt ?? log.CreatedAt).toISOString() : null,
                });
                slots.set(key, slot);
            }

            // An OR choice is one item, eaten when any of its options was
            const entries = new Map<string, boolean>();
            for (const m of planned) {
                const key = mealGroupKey(m) ?? `food-${m.Id}`;
                const eaten = !!logFor.get(m.Id)?.IsEaten;
                entries.set(key, (entries.get(key) ?? false) || eaten);
            }
            const items = entries.size;
            const eatenItems = [...entries.values()].filter(Boolean).length;
            const dayLogs = logsByDate.get(date) ?? [];
            days.push({
                date,
                dayNumber,
                items,
                eatenItems,
                adherence: items > 0 ? Math.round((eatenItems / items) * 100) : null,
                plannedCalories: sumRange(planned, mealCalories, mealGroupKey),
                eatenCalories: planned.filter((m) => logFor.get(m.Id)?.IsEaten).reduce((sum, m) => sum + mealCalories(m), 0),
                photos: dayLogs.filter((l) => l.PhotoUrl).length,
                recorded: dayLogs.length > 0,
                slots: [...slots.values()],
                other: unmatched.map((l) => ({ foodName: l.FoodName, mealSlot: l.MealSlot, isEaten: !!l.IsEaten, photoUrl: l.PhotoUrl ?? null })),
            });
        }

        const recordedDays = days.filter((d) => d.recorded && d.adherence !== null);
        return {
            from,
            to,
            summary: {
                days: days.length,
                daysRecorded: days.filter((d) => d.recorded).length,
                averageAdherence: recordedDays.length ? Math.round(recordedDays.reduce((s, d) => s + (d.adherence ?? 0), 0) / recordedDays.length) : null,
                photos: days.reduce((s, d) => s + d.photos, 0),
            },
            days,
        };
    }
}

export const dietTrackingService = new DietTrackingService();
