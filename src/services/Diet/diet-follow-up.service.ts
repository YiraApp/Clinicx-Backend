// Diet plan follow-up reminders for doctors: before a prescribed plan ends, its doctor is reminded to
// follow up with the patient and renew or update the plan.
//
// How many days before the end depends on the plan's length (start to end date, both included):
//   1-3 days: the last day  ·  4-6 days: the last 2 days  ·  7 days or more: the last 3 days.
// Plans without an end date never end, so they get no reminders. A plan that is renewed (a new plan
// completes it), stopped or past its end gets no more.
//
// Where: the doctor's web dashboard lists the plans due today (GET /diet/follow-ups), and a daily job
// adds one in-app notification per plan per reminder day to the doctor's app notification list, without
// a push. DietPlanFollowUpReminders keeps one row per plan per day, so a reminder is never sent twice,
// even when two servers run the job on the same database.
import { AppDataSource } from "../../config/database.js";
import { pushNotificationService } from "../Notifications/push-notification.service.js";

export const FOLLOW_UP_NOTIFICATION_TYPE = "DIET_PLAN_FOLLOW_UP";
/** No reminder goes out before this hour (India time); a server that was down catches up later that day. */
const SEND_FROM_HOUR = 8;

export interface DietFollowUp {
    planId: number;
    planName: string;
    patientId: string;
    patientName: string;
    doctorId: string;
    hospitalName: string | null;
    /** "YYYY-MM-DD" */
    startDate: string;
    endDate: string;
    /** 0 = the plan ends today */
    daysLeft: number;
    lengthDays: number;
    windowDays: number;
}

/** Days before the end that reminders cover: 1 (plans of 1-3 days), 2 (4-6 days) or 3 (7 days or more). */
export function followUpWindowDays(lengthDays: number): number {
    if (lengthDays <= 3) return 1;
    if (lengthDays <= 6) return 2;
    return 3;
}

/** "YYYY-MM-DD" of a date in the app's time (India). */
export function dayKey(value: Date | string): string {
    const d = value instanceof Date ? value : new Date(value);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const dayNumber = (key: string) => Math.round(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10))) / 86_400_000);
const daysBetween = (fromKey: string, toKey: string) => dayNumber(toKey) - dayNumber(fromKey);

/** The reminder days of a plan running [startKey]..[endKey] ("YYYY-MM-DD"), oldest first. */
export function reminderDays(startKey: string, endKey: string): string[] {
    const length = daysBetween(startKey, endKey) + 1;
    if (length < 1) return [];
    const window = followUpWindowDays(length);
    const end = dayNumber(endKey);
    return Array.from({ length: window }, (_, i) => {
        const d = new Date((end - (window - 1) + i) * 86_400_000);
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    });
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDate = (key: string) => `${Number(key.slice(8, 10))} ${MONTHS[Number(key.slice(5, 7)) - 1]}`;

class DietFollowUpService {
    private timer: NodeJS.Timeout | null = null;
    private running = false;

    /**
     * The prescribed plans whose reminder days include [today]: active or paused, made by a doctor,
     * with an end date. [doctorId] limits them to that doctor's plans; [planIds] to those plans.
     */
    async dueFollowUps(options: { doctorId?: string | null; today?: Date; planIds?: number[] } = {}): Promise<DietFollowUp[]> {
        const todayKey = dayKey(options.today ?? new Date());
        // A reminder window is at most 3 days, so only plans ending today or in the next 2 days can be due
        const lastKey = dayKeyPlus(todayKey, 2);
        const planFilter = options.planIds?.length ? `AND p.Id IN (${options.planIds.map((_, i) => `@${i + 3}`).join(",")})` : "";
        const rows: any[] = await AppDataSource.query(
            `SELECT p.Id, p.PlanName, p.PatientId, p.AssignedByDoctorId, p.StartDate, p.EndDate,
                    u.FirstName, u.LastName, h.Name AS HospitalName
             FROM PatientDietPlans p
             JOIN Users u ON u.Id = p.PatientId
             LEFT JOIN Hospitals h ON h.Id = p.HospitalId
             WHERE ISNULL(p.CreatedByPatient, 0) = 0 AND p.Status IN ('active', 'paused')
               AND p.EndDate IS NOT NULL AND p.AssignedByDoctorId IS NOT NULL
               AND CAST(p.EndDate AS date) BETWEEN @0 AND @1
               AND (@2 IS NULL OR p.AssignedByDoctorId = @2)
               ${planFilter}`,
            [todayKey, lastKey, options.doctorId ?? null, ...(options.planIds ?? [])]
        );
        const due: DietFollowUp[] = [];
        for (const r of rows) {
            const startDate = dayKey(r.StartDate ?? r.EndDate);
            const endDate = dayKey(r.EndDate);
            if (!reminderDays(startDate, endDate).includes(todayKey)) continue;
            const lengthDays = daysBetween(startDate, endDate) + 1;
            due.push({
                planId: Number(r.Id),
                planName: String(r.PlanName ?? "Diet plan").trim(),
                patientId: String(r.PatientId),
                patientName: [r.FirstName, r.LastName].filter(Boolean).join(" ").trim() || "Patient",
                doctorId: String(r.AssignedByDoctorId),
                hospitalName: r.HospitalName ?? null,
                startDate,
                endDate,
                daysLeft: daysBetween(todayKey, endDate),
                lengthDays,
                windowDays: followUpWindowDays(lengthDays),
            });
        }
        return due.sort((a, b) => a.daysLeft - b.daysLeft || a.patientName.localeCompare(b.patientName));
    }

    /**
     * Adds today's reminder to each due plan's doctor's in-app notifications (no push), once per plan per
     * day. Returns how many were sent and how many had already been sent today.
     */
    async sendDailyReminders(options: { today?: Date; planIds?: number[] } = {}): Promise<{ sent: number; alreadySent: number }> {
        const today = options.today ?? new Date();
        const todayKey = dayKey(today);
        const due = await this.dueFollowUps({ today, planIds: options.planIds });
        let sent = 0;
        let alreadySent = 0;
        for (const plan of due) {
            // Claim today's reminder for this plan first; another run (or server) that got there first wins
            let reminderId: number | null = null;
            try {
                const [row] = await AppDataSource.query(
                    `INSERT INTO DietPlanFollowUpReminders (PlanId, DoctorId, ReminderDate, CreatedAt) OUTPUT INSERTED.Id VALUES (@0, @1, @2, @3)`,
                    [plan.planId, plan.doctorId, todayKey, new Date()]
                );
                reminderId = Number(row?.Id) || null;
            } catch (error: any) {
                const number = error?.number ?? error?.originalError?.info?.number ?? error?.driverError?.number;
                if (number === 2601 || number === 2627 || /duplicate key|UNIQUE/i.test(String(error?.message))) { alreadySent++; continue; }
                throw error;
            }
            const when = plan.daysLeft === 0 ? "today" : plan.daysLeft === 1 ? `tomorrow (${shortDate(plan.endDate)})` : `on ${shortDate(plan.endDate)} (in ${plan.daysLeft} days)`;
            try {
                const notification: any = await pushNotificationService.sendNotification({
                    userId: plan.doctorId,
                    senderId: null,
                    title: "Diet plan ending soon",
                    body: `${plan.patientName}'s diet plan "${plan.planName}" ends ${when}. Follow up to renew or update it.`,
                    type: FOLLOW_UP_NOTIFICATION_TYPE,
                    referenceId: String(plan.planId),
                    route: null,
                    push: false,
                    includeAccountHolder: false,
                    additionalData: { planId: plan.planId, patientId: plan.patientId, endDate: plan.endDate, daysLeft: plan.daysLeft },
                });
                if (reminderId && notification?.Id) {
                    await AppDataSource.query("UPDATE DietPlanFollowUpReminders SET NotificationId = @0 WHERE Id = @1", [String(notification.Id), reminderId]);
                }
                sent++;
            } catch (error: any) {
                // Not sent: release the claim so the next run tries again
                if (reminderId) await AppDataSource.query("DELETE FROM DietPlanFollowUpReminders WHERE Id = @0", [reminderId]).catch(() => {});
                console.error(`[DietFollowUp] Reminder for plan ${plan.planId} not sent:`, error?.message ?? error);
            }
        }
        if (sent) console.log(`[DietFollowUp] ${sent} diet plan follow-up reminder(s) sent for ${todayKey}`);
        return { sent, alreadySent };
    }

    /** Hourly from startup; reminders go out from 8 AM India time. DIET_FOLLOWUP_REMINDERS=off turns it off. */
    startScheduler() {
        if (String(process.env.DIET_FOLLOWUP_REMINDERS ?? "").toLowerCase() === "off") {
            console.log("[DietFollowUp] Follow-up reminders are off (DIET_FOLLOWUP_REMINDERS=off)");
            return;
        }
        if (this.timer) clearInterval(this.timer);
        const run = async () => {
            if (this.running || new Date().getHours() < SEND_FROM_HOUR) return;
            this.running = true;
            try {
                await this.sendDailyReminders();
            } catch (error: any) {
                console.error("[DietFollowUp] Daily reminders failed:", error?.message ?? error);
            } finally {
                this.running = false;
            }
        };
        setTimeout(() => void run(), 30_000);
        this.timer = setInterval(() => void run(), 60 * 60 * 1000);
        console.log("[DietFollowUp] Diet plan follow-up reminders on (hourly, from 8 AM)");
    }
}

function dayKeyPlus(key: string, days: number): string {
    const d = new Date((dayNumber(key) + days) * 86_400_000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export const dietFollowUpService = new DietFollowUpService();
