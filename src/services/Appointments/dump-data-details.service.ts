import { AppDataSource } from "../../config/database.js";

/**
 * Details that came with a clinic's old records and have no field in ClinicX: a medicine's drug group
 * (PrescriptionMedicationDetails) and who referred the patient (PatientReferrals).
 *
 * Only organizations whose type is "Dump Data" have them. For every other organization the lists pass
 * through unchanged, and the two tables are never read, so a database without them works too.
 */
export const DUMP_DATA_ORGANIZATION_TYPE = "Dump Data";

const CACHE_MS = 60_000;

const DASHBOARD_MONTHS = 12;
const DASHBOARD_DRUG_GROUPS = 8;
const DASHBOARD_TOP = 12;
const DASHBOARD_DAYS = 62;
const AGE_BANDS: [string, number, number][] = [
    ["0-9", 0, 9], ["10-19", 10, 19], ["20-29", 20, 29], ["30-39", 30, 39], ["40-49", 40, 49],
    ["50-59", 50, 59], ["60-69", 60, 69], ["70-79", 70, 79], ["80+", 80, 200],
];

// The clinic stored free-text case notes in the Diagnosis field, so there is no clean diagnosis code.
// These patterns pull the common conditions out of that text, counted by distinct patient.
const CONDITIONS: { label: string; re: RegExp }[] = [
    { label: "Type 2 diabetes (T2DM)", re: /\bT2\s?DM\b|\bDM\s?2\b|TYPE\s?2\s?DIAB/i },
    { label: "Hypertension (HT)", re: /\bHTN?\b|HYPERTENS/i },
    { label: "Smoker / tobacco", re: /SMOKER|\bBIDI\b|TOBACCO/i },
    { label: "Insomnia", re: /INSOMN/i },
    { label: "Fever / febrile", re: /FEBRILE|\bFEVER\b/i },
    { label: "GERD / acidity", re: /\bGERD\b|ACIDITY/i },
    { label: "Prediabetes", re: /PRE[\s-]?DIAB/i },
    { label: "Dyslipidemia", re: /DYSLIPID/i },
    { label: "Diabetic neuropathy (DPN)", re: /\bDPN\b/i },
    { label: "Thyroid disorder", re: /THYROID/i },
    { label: "Chronic kidney disease (CKD)", re: /\bCKD\b/i },
    { label: "Cough", re: /COUGH/i },
    { label: "Coronary artery disease", re: /\bCAD\b|\bIHD\b/i },
    { label: "Stroke (CVA)", re: /\bCVA\b|\bCVBA\b/i },
    { label: "Anxiety / depression", re: /ANXIETY|DEPRESS/i },
    { label: "COPD / asthma", re: /\bCOPD\b|ASTHMA/i },
    { label: "Obesity", re: /OBESIT|MORBID\s?OBES/i },
];

// [label, low, high] inclusive bands for the distribution charts.
const VISIT_FREQ: [string, number, number][] = [["1 visit", 1, 1], ["2-3", 2, 3], ["4-9", 4, 9], ["10-24", 10, 24], ["25+", 25, 1e9]];
const SYSTOLIC_BANDS: [string, number, number][] = [["<90", 0, 89], ["90-119", 90, 119], ["120-129", 120, 129], ["130-139", 130, 139], ["140-159", 140, 159], ["160-179", 160, 179], ["180+", 180, 1e9]];
const WEIGHT_BANDS: [string, number, number][] = [["<40", 0, 39], ["40-49", 40, 49], ["50-59", 50, 59], ["60-69", 60, 69], ["70-79", 70, 79], ["80-89", 80, 89], ["90-99", 90, 99], ["100-119", 100, 119], ["120+", 120, 1e9]];
const PULSE_BANDS: [string, number, number][] = [["<60", 0, 59], ["60-79", 60, 79], ["80-99", 80, 99], ["100-119", 100, 119], ["120+", 120, 1e9]];
const histogram = (bands: [string, number, number][], values: number[]) => {
    const out = bands.map(([label]) => ({ label, count: 0 }));
    for (const v of values) {
        const i = bands.findIndex(([, lo, hi]) => v >= lo && v <= hi);
        if (i >= 0) out[i]!.count++;
    }
    return out;
};

export interface DumpDataDashboard {
    patients: number;
    visits: number;
    firstVisit: string | null;
    lastVisit: string | null;
    prescriptions: number;
    medicines: number;
    appointments: number;
    referredVisits: number;
    referredPatients: number;
    /** The 12 months up to the latest visit, oldest first; months without a visit are 0. */
    months: { month: string; visits: number; patients: number }[];
    /** Visits per day over the stored range, oldest first (useful when the records cover a short span). */
    days: { date: string; visits: number; patients: number }[];
    topDrugGroups: { group: string; patients: number }[];
    topMedicines: { name: string; patients: number; lines: number }[];
    topDiagnoses: { diagnosis: string; patients: number }[];
    /** Conditions pulled out of the free-text Diagnosis notes, by distinct patient. */
    topConditions: { label: string; patients: number }[];
    topPatients: { name: string; patientId: string; visits: number }[];
    referralSources: { by: string; count: number }[];
    diagnoses: number;
    gender: { label: string; count: number }[];
    ageBands: { band: string; count: number }[];
    /** How many times each patient came, bucketed. */
    visitFrequency: { label: string; count: number }[];
    /** Distributions of the vitals recorded at the visit. */
    vitals: {
        systolic: { label: string; count: number }[];
        weight: { label: string; count: number }[];
        pulse: { label: string; count: number }[];
        readings: { systolic: number; weight: number; pulse: number };
        systolicHighPct: number;
    };
    clinic: { name: string; logoUrl: string | null; line: string | null };
}

type Query = (sql: string, params?: unknown[]) => Promise<any[]>;
const same = (id: unknown) => String(id ?? "").toLowerCase();

export class DumpDataDetailsService {
    private dumpOrgs = new Set<number>();
    private loadedAt = 0;

    constructor(private query: Query = (sql, params) => AppDataSource.query(sql, params as any[])) { }

    /** Adds `DrugGroup` to the medicines of a "Dump Data" organization's prescriptions. */
    async withDrugGroups<T extends { PatientId?: string; OrganizationId?: number; Medications?: any[] }>(list: T[]): Promise<T[]> {
        await this.eachDumpGroup(list, "drug groups", async (orgId, patientId, rows) => {
            const found = await this.query(
                `SELECT d.PrescriptionMedicationId AS Id, d.DrugGroup
                 FROM PatientPrescription p
                 JOIN PrescriptionMedication m ON m.PrescriptionId = p.Id
                 JOIN PrescriptionMedicationDetails d ON d.PrescriptionMedicationId = m.Id
                 WHERE p.PatientId = @0 AND p.OrganizationId = @1 AND d.OrganizationId = @1 AND d.DrugGroup IS NOT NULL`,
                [patientId, orgId]
            );
            const groups = new Map(found.map((r) => [same(r.Id), r.DrugGroup]));
            for (const row of rows) {
                for (const med of row.Medications ?? []) {
                    const group = groups.get(same(med.Id));
                    if (group) med.DrugGroup = group;
                }
            }
        });
        return list;
    }

    /** Adds `ReferredBy` to the visits of a "Dump Data" organization that came by referral. */
    async withReferrals<T extends { Id?: string; PatientId?: string; OrganizationId?: number }>(list: T[]): Promise<T[]> {
        await this.eachDumpGroup(list, "referrals", async (orgId, patientId, rows) => {
            const found = await this.query(
                "SELECT MedicalRecordId AS Id, ReferredBy FROM PatientReferrals WHERE PatientId = @0 AND OrganizationId = @1 AND MedicalRecordId IS NOT NULL",
                [patientId, orgId]
            );
            const referrals = new Map(found.map((r) => [same(r.Id), r.ReferredBy]));
            for (const row of rows) {
                const by = referrals.get(same(row.Id));
                if (by) Object.assign(row, { ReferredBy: by });
            }
        });
        return list;
    }

    /** The "Dump Data" organization a hospital belongs to, or null for every other hospital. */
    async dumpOrganizationOf(hospitalId: number): Promise<number | null> {
        const [row] = await this.query(
            "SELECT o.Id FROM Hospitals h JOIN Organizations o ON o.Id = h.OrganizationId WHERE h.Id = @0 AND o.OrganizationType = @1",
            [hospitalId, DUMP_DATA_ORGANIZATION_TYPE]
        );
        return row ? Number(row.Id) : null;
    }

    /** Totals over all the records of a "Dump Data" hospital, old and new. */
    async dashboard(orgId: number, hospitalId: number): Promise<DumpDataDashboard> {
        const at = [orgId, hospitalId];
        const [
            [patients], [visits], [prescriptions], [medicines], [referrals], months, groups,
            medsTop, diagsTop, refSources, [diagnoses], genders, ages, days, [clinicRow], [appointments], topPatientsRows,
        ] = await Promise.all([
            this.query("SELECT COUNT(*) AS n FROM PatientRegistrations WHERE OrganizationId = @0 AND HospitalId = @1 AND ISNULL(IsDeleted, 0) = 0", at),
            this.query("SELECT COUNT(*) AS n, CONVERT(char(10), MIN(Date), 126) AS firstVisit, CONVERT(char(10), MAX(Date), 126) AS lastVisit FROM PatientMedicalRecord WHERE OrganizationId = @0 AND HospitalId = @1", at),
            this.query("SELECT COUNT(*) AS n FROM PatientPrescription WHERE OrganizationId = @0 AND HospitalId = @1", at),
            this.query("SELECT COUNT(*) AS n FROM PrescriptionMedication m JOIN PatientPrescription p ON p.Id = m.PrescriptionId WHERE p.OrganizationId = @0 AND p.HospitalId = @1", at),
            this.query("SELECT COUNT(*) AS n, COUNT(DISTINCT PatientId) AS patients FROM PatientReferrals WHERE OrganizationId = @0 AND HospitalId = @1", at),
            this.query(
                `SELECT TOP ${DASHBOARD_MONTHS} CONVERT(char(7), Date, 126) AS month, COUNT(*) AS visits, COUNT(DISTINCT PatientId) AS patients
                 FROM PatientMedicalRecord WHERE OrganizationId = @0 AND HospitalId = @1 AND Date IS NOT NULL
                 GROUP BY CONVERT(char(7), Date, 126) ORDER BY 1 DESC`, at),
            this.query(
                `SELECT TOP ${DASHBOARD_DRUG_GROUPS} d.DrugGroup AS drugGroup, COUNT(DISTINCT p.PatientId) AS patients
                 FROM PrescriptionMedicationDetails d
                 JOIN PrescriptionMedication m ON m.Id = d.PrescriptionMedicationId
                 JOIN PatientPrescription p ON p.Id = m.PrescriptionId
                 WHERE d.OrganizationId = @0 AND d.HospitalId = @1 AND d.DrugGroup IS NOT NULL
                 GROUP BY d.DrugGroup ORDER BY 2 DESC, 1`, at),
            this.query(
                `SELECT TOP ${DASHBOARD_TOP} m.Medication AS name, COUNT(DISTINCT p.PatientId) AS patients, COUNT(*) AS lines
                 FROM PrescriptionMedication m JOIN PatientPrescription p ON p.Id = m.PrescriptionId
                 WHERE p.OrganizationId = @0 AND p.HospitalId = @1 AND m.Medication IS NOT NULL AND LTRIM(RTRIM(m.Medication)) <> ''
                 GROUP BY m.Medication ORDER BY lines DESC, name`, at),
            this.query(
                `SELECT TOP ${DASHBOARD_TOP} x.Diagnosis AS diagnosis, COUNT(DISTINCT p.PatientId) AS patients
                 FROM PrescriptionDiagnosis x JOIN PatientPrescription p ON p.Id = x.PrescriptionId
                 WHERE p.OrganizationId = @0 AND p.HospitalId = @1 AND x.Diagnosis IS NOT NULL AND LTRIM(RTRIM(x.Diagnosis)) <> ''
                 GROUP BY x.Diagnosis HAVING COUNT(DISTINCT p.PatientId) >= 2 ORDER BY patients DESC, diagnosis`, at),
            this.query(
                `SELECT TOP 10 ReferredBy AS [by], COUNT(*) AS [count]
                 FROM PatientReferrals WHERE OrganizationId = @0 AND HospitalId = @1 AND ReferredBy IS NOT NULL AND LTRIM(RTRIM(ReferredBy)) <> ''
                 GROUP BY ReferredBy ORDER BY [count] DESC, ReferredBy`, at),
            this.query(
                `SELECT COUNT(DISTINCT x.Diagnosis) AS n FROM PrescriptionDiagnosis x JOIN PatientPrescription p ON p.Id = x.PrescriptionId
                 WHERE p.OrganizationId = @0 AND p.HospitalId = @1 AND x.Diagnosis IS NOT NULL AND LTRIM(RTRIM(x.Diagnosis)) <> ''`, at),
            this.query(
                `SELECT ISNULL(NULLIF(LTRIM(RTRIM(u.Gender)), ''), 'Unknown') AS label, COUNT(*) AS [count]
                 FROM PatientRegistrations r JOIN Users u ON u.Id = r.UserId
                 WHERE r.OrganizationId = @0 AND r.HospitalId = @1 AND ISNULL(r.IsDeleted, 0) = 0
                 GROUP BY ISNULL(NULLIF(LTRIM(RTRIM(u.Gender)), ''), 'Unknown') ORDER BY [count] DESC`, at),
            this.query(
                `SELECT DATEDIFF(YEAR, u.DateOfBirth, GETDATE()) AS age
                 FROM PatientRegistrations r JOIN Users u ON u.Id = r.UserId
                 WHERE r.OrganizationId = @0 AND r.HospitalId = @1 AND ISNULL(r.IsDeleted, 0) = 0 AND u.DateOfBirth IS NOT NULL`, at),
            this.query(
                `SELECT TOP ${DASHBOARD_DAYS} CONVERT(char(10), Date, 126) AS date, COUNT(*) AS visits, COUNT(DISTINCT PatientId) AS patients
                 FROM PatientMedicalRecord WHERE OrganizationId = @0 AND HospitalId = @1 AND Date IS NOT NULL
                 GROUP BY CONVERT(char(10), Date, 126) ORDER BY 1 DESC`, at),
            this.query("SELECT Name, ImageUrl, Address, City, HelplineNumber FROM Hospitals WHERE Id = @1", at),
            this.query("SELECT COUNT(*) AS n FROM Appointments WHERE OrgId = @0 AND HospitalId = @1", at),
            this.query(
                `SELECT TOP ${DASHBOARD_TOP} r.PatientId AS patientId, u.FirstName AS firstName, u.LastName AS lastName, COUNT(*) AS visits
                 FROM PatientMedicalRecord r JOIN Users u ON u.Id = r.PatientId
                 WHERE r.OrganizationId = @0 AND r.HospitalId = @1
                 GROUP BY r.PatientId, u.FirstName, u.LastName ORDER BY visits DESC, u.FirstName`, at),
        ]);
        const bands = AGE_BANDS.map(([band]) => ({ band, count: 0 }));
        for (const r of ages) {
            const a = Number(r.age);
            const hit = AGE_BANDS.find(([, lo, hi]) => a >= lo && a <= hi);
            if (hit) bands.find((b) => b.band === hit[0])!.count++;
        }
        const dxRows = await this.query(
            `SELECT p.PatientId AS patientId, x.Diagnosis AS dx
             FROM PrescriptionDiagnosis x JOIN PatientPrescription p ON p.Id = x.PrescriptionId
             WHERE p.OrganizationId = @0 AND p.HospitalId = @1 AND x.Diagnosis IS NOT NULL AND LTRIM(RTRIM(x.Diagnosis)) <> ''`, at);
        const condSets = CONDITIONS.map(() => new Set<string>());
        for (const r of dxRows) {
            const t = String(r.dx);
            CONDITIONS.forEach((c, i) => { if (c.re.test(t)) condSets[i]!.add(String(r.patientId)); });
        }
        const topConditions = CONDITIONS
            .map((c, i) => ({ label: c.label, patients: condSets[i]!.size }))
            .filter((c) => c.patients > 0)
            .sort((a, b) => b.patients - a.patients)
            .slice(0, DASHBOARD_TOP);
        const [vitalsRows, freqRows] = await Promise.all([
            this.query("SELECT BloodPressure AS bp, Weight AS wt, HeartRate AS hr FROM PatientMedicalRecord WHERE OrganizationId = @0 AND HospitalId = @1", at),
            this.query("SELECT COUNT(*) AS c FROM PatientMedicalRecord WHERE OrganizationId = @0 AND HospitalId = @1 GROUP BY PatientId", at),
        ]);
        const num = (s: unknown) => { const n = parseFloat(String(s ?? "").replace(/[^0-9.]/g, "")); return Number.isFinite(n) ? n : null; };
        const systolicVals: number[] = [], weightVals: number[] = [], pulseVals: number[] = [];
        for (const r of vitalsRows) {
            const sys = r.bp ? num(String(r.bp).split("/")[0]) : null;
            if (sys && sys > 0) systolicVals.push(sys);
            const w = num(r.wt); if (w && w > 0) weightVals.push(w);
            const p = num(r.hr); if (p && p > 0) pulseVals.push(p);
        }
        const visitFrequency = histogram(VISIT_FREQ, freqRows.map((r) => Number(r.c)));
        const systolicHigh = systolicVals.filter((v) => v >= 140).length;
        const vitals = {
            systolic: histogram(SYSTOLIC_BANDS, systolicVals),
            weight: histogram(WEIGHT_BANDS, weightVals),
            pulse: histogram(PULSE_BANDS, pulseVals),
            readings: { systolic: systolicVals.length, weight: weightVals.length, pulse: pulseVals.length },
            systolicHighPct: systolicVals.length ? Math.round((systolicHigh / systolicVals.length) * 100) : 0,
        };
        const addr = clinicRow ? [clinicRow.Address, clinicRow.City].map((s: string) => (s || "").trim()).filter(Boolean).join(", ") : "";
        const phone = clinicRow?.HelplineNumber ? ` \u00b7 Ph: ${String(clinicRow.HelplineNumber).trim()}` : "";
        return {
            patients: Number(patients?.n ?? 0),
            visits: Number(visits?.n ?? 0),
            firstVisit: visits?.firstVisit ?? null,
            lastVisit: visits?.lastVisit ?? null,
            prescriptions: Number(prescriptions?.n ?? 0),
            medicines: Number(medicines?.n ?? 0),
            appointments: Number(appointments?.n ?? 0),
            referredVisits: Number(referrals?.n ?? 0),
            referredPatients: Number(referrals?.patients ?? 0),
            months: this.lastMonths(visits?.lastVisit ?? null, months),
            days: days.map((d) => ({ date: String(d.date), visits: Number(d.visits), patients: Number(d.patients) })).reverse(),
            topDrugGroups: groups.map((g) => ({ group: String(g.drugGroup), patients: Number(g.patients) })),
            topMedicines: medsTop.map((m) => ({ name: String(m.name), patients: Number(m.patients), lines: Number(m.lines) })),
            topDiagnoses: diagsTop.map((d) => ({ diagnosis: String(d.diagnosis), patients: Number(d.patients) })),
            topConditions,
            topPatients: topPatientsRows.map((p) => ({
                name: `${p.firstName ?? ""} ${p.lastName ?? ""}`.trim() || "Unknown",
                patientId: String(p.patientId),
                visits: Number(p.visits),
            })),
            referralSources: refSources.map((r) => ({ by: String(r.by), count: Number(r.count) })),
            diagnoses: Number(diagnoses?.n ?? 0),
            gender: genders.map((g) => ({ label: String(g.label), count: Number(g.count) })),
            ageBands: bands.filter((b) => b.count > 0),
            visitFrequency,
            vitals,
            clinic: {
                name: clinicRow ? String(clinicRow.Name || "") : "",
                logoUrl: clinicRow?.ImageUrl || null,
                line: clinicRow ? (addr + phone) || null : null,
            },
        };
    }

    private lastMonths(lastVisit: string | null, rows: any[]): DumpDataDashboard["months"] {
        if (!lastVisit) return [];
        const found = new Map(rows.map((r) => [String(r.month), r]));
        const last = Number(lastVisit.slice(0, 4)) * 12 + Number(lastVisit.slice(5, 7)) - 1;
        return Array.from({ length: DASHBOARD_MONTHS }, (_, i) => {
            const at = last - (DASHBOARD_MONTHS - 1) + i;
            const month = `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, "0")}`;
            const row = found.get(month);
            return { month, visits: Number(row?.visits ?? 0), patients: Number(row?.patients ?? 0) };
        });
    }

    /** Runs [add] once per patient and "Dump Data" organization in the list. These details are extra: if they can't be read, the list still shows. */
    private async eachDumpGroup<T extends { PatientId?: string; OrganizationId?: number }>(
        list: T[], what: string, add: (orgId: number, patientId: string, rows: T[]) => Promise<void>
    ): Promise<void> {
        if (!list.length) return;
        try {
            const dumpOrgs = await this.dumpOrganizations();
            const groups = new Map<string, T[]>();
            for (const row of list) {
                if (!row.PatientId || !dumpOrgs.has(Number(row.OrganizationId))) continue;
                const key = `${Number(row.OrganizationId)}|${row.PatientId}`;
                groups.set(key, [...(groups.get(key) ?? []), row]);
            }
            for (const rows of groups.values()) await add(Number(rows[0]!.OrganizationId), String(rows[0]!.PatientId), rows);
        } catch (error: any) {
            console.error(`[DumpData] Could not add ${what}:`, error?.message || error);
        }
    }

    private async dumpOrganizations(): Promise<Set<number>> {
        if (Date.now() - this.loadedAt > CACHE_MS) {
            const rows = await this.query("SELECT Id FROM Organizations WHERE OrganizationType = @0", [DUMP_DATA_ORGANIZATION_TYPE]);
            this.dumpOrgs = new Set(rows.map((r) => Number(r.Id)));
            this.loadedAt = Date.now();
        }
        return this.dumpOrgs;
    }
}

export const dumpDataDetailsService = new DumpDataDetailsService();
