// A prescription can be edited at any time. Each edit that changes it is a revision: the version it
// replaces is kept (its content as JSON and a copy of its PDF) in PrescriptionRevisions, and the
// prescription then shows "Reviewed and Revised" with the time of the latest revision, on its PDF,
// in the patient portal and on the doctor's screens. The PDF link itself never changes.
//
// Reads tolerate the table not existing yet (a database the startup migration hasn't reached):
// revisions are then simply not recorded or shown, and prescriptions work as before.
import { AppDataSource } from "../../config/database.js";
import { PatientPrescription } from "../../models/Appointments/patient-prescription.model.js";
import { User } from "../../models/Account/user.model.js";
import { sortMedications } from "../../utils/prescription-medications.js";
import { blobService } from "../Common/blob.service.js";

export interface PrescriptionRevisionInfo {
    number: number;
    revisedAt: Date;
    revisedBy: string | null;
}

export interface PrescriptionRevisionEntry extends PrescriptionRevisionInfo {
    /** The version this revision replaced: its content and a copy of its PDF. */
    previousPdfUrl: string | null;
    previous: PrescriptionSnapshot | null;
}

/** Who made the edit: a name when the client sends one, else the signed-in user's id. */
export interface PrescriptionEditor {
    name?: string | null;
    userId?: string | null;
}

/** What a prescription says. A save that leaves all of this unchanged is not a revision. */
export interface PrescriptionSnapshot {
    doctorId: string | null;
    appointmentId: string | null;
    medicalRecordId: string | null;
    issuedAt: string | null;
    diagnoses: Array<{ diagnosis: string; conceptId: string | null }>;
    medications: Array<{ name: string; dosage: string | null; frequency: string | null; durationValue: number | null; durationUnit: string | null; route: string | null; instructions: string | null }>;
    labTests: Array<{ name: string; category: string | null; priority: string | null; instructions: string | null }>;
    notes: string | null;
}

const clean = (value: unknown) => {
    const s = value === null || value === undefined ? "" : String(value).trim();
    return s === "" ? null : s;
};
const sameId = (a: unknown, b: unknown) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();

let tableExists: boolean | null = null;
/** Whether PrescriptionRevisions exists. Checked once found; rechecked while missing (the migration may run later). */
async function hasTable(): Promise<boolean> {
    if (tableExists) return true;
    try {
        const [row] = await AppDataSource.query("SELECT CASE WHEN OBJECT_ID('PrescriptionRevisions') IS NULL THEN 0 ELSE 1 END AS Present");
        tableExists = Number(row?.Present) === 1;
    } catch {
        tableExists = false;
    }
    return tableExists;
}

async function loadPrescription(id: string): Promise<PatientPrescription | null> {
    return AppDataSource.getRepository(PatientPrescription).findOne({
        where: { Id: id },
        relations: ["Diagnoses", "Medications", "LabTests"],
    });
}

function snapshotOf(rx: PatientPrescription): PrescriptionSnapshot {
    return {
        doctorId: clean(rx.DoctorId),
        // "0" and empty both mean "no appointment" (the clients save either)
        appointmentId: clean(rx.AppointmentId) === "0" ? null : clean(rx.AppointmentId),
        medicalRecordId: clean(rx.MedicalRecordId),
        issuedAt: rx.CreatedAt ? new Date(rx.CreatedAt).toISOString() : null,
        diagnoses: (rx.Diagnoses || [])
            .map((d) => ({ diagnosis: clean(d.Diagnosis) ?? "", conceptId: clean(d.DiagnosisConceptId) }))
            .sort((a, b) => a.diagnosis.localeCompare(b.diagnosis)),
        medications: sortMedications(rx.Medications || []).map((m) => ({
            name: clean(m.Medication) ?? "",
            dosage: clean(m.Dosage),
            frequency: clean(m.FrequencyType),
            durationValue: m.DurationValue ?? null,
            durationUnit: clean(m.DurationUnit),
            route: clean(m.Route),
            instructions: clean(m.Instructions),
        })),
        labTests: [...(rx.LabTests || [])]
            .sort((a, b) => Number(a.Id) - Number(b.Id))
            .map((t) => ({ name: clean(t.TestName) ?? "", category: clean(t.Category), priority: clean(t.Priority), instructions: clean(t.Instructions) })),
        notes: clean(rx.Notes),
    };
}

/** The parts that decide whether the prescription changed (not when it was issued). */
const contentKey = (s: PrescriptionSnapshot) =>
    JSON.stringify([s.doctorId?.toLowerCase() ?? null, s.appointmentId, s.medicalRecordId, s.diagnoses, s.medications, s.labTests, s.notes]);

async function userName(userId: string | null): Promise<string | null> {
    if (!userId) return null;
    const user = await AppDataSource.getRepository(User).findOne({ where: { Id: userId } }).catch(() => null);
    const name = user ? `${user.FirstName || ""} ${user.LastName || ""}`.trim() : "";
    return name || null;
}

/** The signed-in user's name first (they made the edit), then a name the client sent, then the prescription's doctor. */
async function editorName(editor: PrescriptionEditor | undefined, rx: PatientPrescription): Promise<string | null> {
    const name = (await userName(clean(editor?.userId))) ?? clean(editor?.name) ?? (await userName(clean(rx.DoctorId)));
    if (!name) return null;
    return /^dr\.?\s/i.test(name) ? name : `Dr. ${name}`;
}

/** The blob path inside the container for a blob URL of ours ("<folder>/prescriptions/Prescription_<id>.pdf"). */
export function blobPathOf(url: string | null | undefined): string | null {
    if (!url || !/^https?:\/\//i.test(url) || /localhost|192\.168\./.test(url)) return null;
    try {
        const parts = new URL(url).pathname.split("/").filter(Boolean).map(decodeURIComponent);
        // /<container>/<path...>
        return parts.length >= 2 ? parts.slice(1).join("/") : null;
    } catch {
        return null;
    }
}

const toInfo = (row: any): PrescriptionRevisionInfo => ({
    number: Number(row.RevisionNumber),
    revisedAt: new Date(row.RevisedAt),
    revisedBy: row.RevisedBy ?? null,
});

class PrescriptionRevisionService {
    /**
     * Applies [update] to prescription [id] and, when it changed what the prescription says, records
     * a revision of the version it replaced. Returns the new revision, or null when nothing changed
     * (or revisions can't be recorded here yet).
     */
    async updateWithRevision(id: string, update: () => Promise<void>, editor?: PrescriptionEditor): Promise<PrescriptionRevisionInfo | null> {
        const before = await loadPrescription(id).catch(() => null);
        await update();
        if (!before || !(await hasTable())) return null;

        const after = await loadPrescription(id);
        if (!after) return null;
        const previous = snapshotOf(before);
        if (contentKey(previous) === contentKey(snapshotOf(after))) return null;

        const [last] = await AppDataSource.query("SELECT ISNULL(MAX(RevisionNumber), 0) AS LastNumber FROM PrescriptionRevisions WHERE PrescriptionId = @0", [id]);
        const number = Number(last?.LastNumber ?? 0) + 1;
        const revisedAt = new Date(); // India time, as the app writes all its times (process TZ)
        const revisedBy = await editorName(editor, after);

        // A copy of the PDF being replaced; the prescription's own link then gets the revised one.
        let previousPdfUrl: string | null = null;
        const sourcePath = blobPathOf(before.PdfUrl);
        if (sourcePath) {
            const folder = sourcePath.includes("/") ? sourcePath.slice(0, sourcePath.lastIndexOf("/")) : "prescriptions";
            const archivePath = `${folder}/history/Prescription_${id}_r${number}.pdf`;
            previousPdfUrl = await blobService.copyBlob(sourcePath, archivePath).catch((error: any) => {
                console.warn(`[Prescription revision] Previous PDF of ${id} not archived:`, error?.message ?? error);
                return null;
            });
        }

        await AppDataSource.query(
            `INSERT INTO PrescriptionRevisions (PrescriptionId, RevisionNumber, RevisedAt, RevisedBy, RevisedByUserId, PreviousSnapshot, PreviousPdfUrl)
             VALUES (@0, @1, @2, @3, @4, @5, @6)`,
            [id, number, revisedAt, revisedBy, clean(editor?.userId), JSON.stringify(previous), previousPdfUrl]
        );
        console.info(`[Prescription revision] ${id} revision ${number} by ${revisedBy ?? "unknown"}`);
        return { number, revisedAt, revisedBy };
    }

    /** The latest revision of a prescription, or null when it was never revised. */
    async latestRevision(id: string | null | undefined): Promise<PrescriptionRevisionInfo | null> {
        if (!id || !(await hasTable())) return null;
        const [row] = await AppDataSource.query(
            "SELECT TOP 1 RevisionNumber, RevisedAt, RevisedBy FROM PrescriptionRevisions WHERE PrescriptionId = @0 ORDER BY RevisionNumber DESC",
            [String(id)]
        ).catch(() => []);
        return row ? toInfo(row) : null;
    }

    /** The latest revision of each of [ids], in one query (for lists). */
    async latestRevisions(ids: string[]): Promise<Map<string, PrescriptionRevisionInfo>> {
        const result = new Map<string, PrescriptionRevisionInfo>();
        const unique = [...new Set(ids.filter(Boolean).map(String))];
        if (!unique.length || !(await hasTable())) return result;
        for (let start = 0; start < unique.length; start += 500) {
            const chunk = unique.slice(start, start + 500);
            const rows: any[] = await AppDataSource.query(
                `SELECT r.PrescriptionId, r.RevisionNumber, r.RevisedAt, r.RevisedBy
                 FROM PrescriptionRevisions r
                 WHERE r.PrescriptionId IN (${chunk.map((_, i) => `@${i}`).join(",")})
                   AND r.RevisionNumber = (SELECT MAX(x.RevisionNumber) FROM PrescriptionRevisions x WHERE x.PrescriptionId = r.PrescriptionId)`,
                chunk
            ).catch(() => []);
            for (const row of rows) result.set(String(row.PrescriptionId).toLowerCase(), toInfo(row));
        }
        return result;
    }

    /** Adds `revision` (latest, or null) to each prescription in [list]. */
    async withRevisions<T extends { Id?: string }>(list: T[]): Promise<Array<T & { revision: PrescriptionRevisionInfo | null }>> {
        const latest = await this.latestRevisions(list.map((p) => String(p.Id ?? "")));
        return list.map((p) => Object.assign(p, { revision: latest.get(String(p.Id ?? "").toLowerCase()) ?? null }));
    }

    /** Every revision of a prescription, newest first, with the versions they replaced. */
    async listRevisions(id: string): Promise<PrescriptionRevisionEntry[]> {
        if (!(await hasTable())) return [];
        const rows: any[] = await AppDataSource.query(
            "SELECT RevisionNumber, RevisedAt, RevisedBy, PreviousSnapshot, PreviousPdfUrl FROM PrescriptionRevisions WHERE PrescriptionId = @0 ORDER BY RevisionNumber DESC",
            [id]
        );
        return rows.map((row) => {
            let previous: PrescriptionSnapshot | null = null;
            try { previous = row.PreviousSnapshot ? JSON.parse(row.PreviousSnapshot) : null; } catch { previous = null; }
            return { ...toInfo(row), previousPdfUrl: row.PreviousPdfUrl ?? null, previous };
        });
    }

    /** For the update handlers: who is editing (the signed-in user, and any name the client sent). */
    editorFrom(req: { body?: any; user?: any } | any): PrescriptionEditor {
        const body = req?.body ?? {};
        const user = req?.user ?? {};
        const userId = clean(user.tokenUserId ?? user.userId ?? user.Id);
        const name = clean(body.updatedBy ?? body.UpdatedBy ?? body.doctorName ?? body.DoctorName);
        return { name, userId: userId && !sameId(userId, "undefined") ? userId : null };
    }
}

export const prescriptionRevisionService = new PrescriptionRevisionService();
