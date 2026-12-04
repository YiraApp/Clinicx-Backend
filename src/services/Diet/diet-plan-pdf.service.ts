import PDFDocument from "pdfkit";
import { rangeText, sumRange, type NutrientRange } from "./diet-alternatives.js";
import fs from "fs";
import path from "path";
import axios from "axios";
import { keepUnits, pdfText } from "../../utils/pdf-text.js";

// Text cleaning is shared with the prescription PDF.
export { pdfText };

export interface DietPlanPdfMeal {
    dayNumber: number;
    slot: string;
    time?: string;
    food: string;
    portion: string;
    calories: number;
    /** True when the calories were worked out from the macros or the food, not entered. */
    estimated?: boolean;
    proteinG?: number;
    carbsG?: number;
    fatG?: number;
    notes?: string;
    /** Foods of the same day and slot with the same group are alternatives: printed "Idli OR Dosa". */
    alternativeGroup?: number | null;
}

export interface DietPlanPdfInput {
    hospital: {
        name?: string;
        address?: string;
        city?: string;
        state?: string;
        pincode?: string;
        helpline?: string;
        email?: string;
        website?: string;
        logoUrl?: string;
    };
    doctor: {
        name?: string;
        qualification?: string;
        specialty?: string;
        registrationNumber?: string;
    };
    patient: {
        name?: string;
        patientId?: string;
        age?: string | number;
        gender?: string;
        phoneNumber?: string;
        bloodGroup?: string;
        /** The height, weight and allergies the doctor prepared the plan for. */
        heightCm?: number;
        weightKg?: number;
        allergies?: string;
    };
    plan: {
        id: number;
        name: string;
        condition?: string;
        description?: string;
        dietType?: string;
        /** "YYYY-MM-DD" */
        prescribedOn?: string;
        startDate?: string;
        endDate?: string;
        totalDays: number;
        targets: { calories?: number; proteinG?: number; carbsG?: number; fatG?: number };
        foodsToPrefer: string[];
        foodsToAvoid: string[];
        doctorNotes?: string;
        meals: DietPlanPdfMeal[];
    };
}

const NAVY = "#1E3A8A";
const SKY = "#0284C7";
const INK = "#0F172A";
const BODY = "#334155";
const MUTED = "#64748B";
const FAINT = "#94A3B8";
const LINE = "#E2E8F0";

// A4 landscape, so a week's menu reads across the page: one column per day.
const PAGE_WIDTH = 841.89;
const PAGE_HEIGHT = 595.28;
const MARGIN = 36;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
/** Content stops here; the page number sits below it. */
const FLOW_BOTTOM = PAGE_HEIGHT - 62;
/** Text past this line would make PDFKit start a new page on its own. */
const PAGE_BOTTOM = PAGE_HEIGHT - 30;
const PAGE_TOP = 36;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "11 Nov 2026" from "2026-11-11". */
export function pdfDate(value?: string): string {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "");
    if (!match) return "";
    return `${Number(match[3])} ${MONTHS[Number(match[2]) - 1]} ${match[1]}`;
}

const minutesOf = (time?: string) => {
    const match = /^(\d{1,2})[:.](\d{2})\s*([AaPp][Mm])?$/.exec((time ?? "").trim());
    if (!match) return 24 * 60;
    let hour = Number(match[1]);
    const period = match[3]?.toUpperCase();
    if (period === "PM" && hour < 12) hour += 12;
    if (period === "AM" && hour === 12) hour = 0;
    return hour * 60 + Number(match[2]);
};

const num = (value: number) => (Number.isInteger(value) ? value.toLocaleString("en-IN") : (Math.round(value * 10) / 10).toLocaleString("en-IN"));
const grams = (value?: number) => (value !== undefined && value !== null && value > 0 ? `${num(value)} g` : "-");
/** A total that may be a range (OR choices): "1,450" or "1,450–1,620". */
const numRange = (r: NutrientRange) => rangeText(r, (n) => num(Math.round(n)));
const gramsRange = (r: NutrientRange) => (r.max > 0 ? `${rangeText(r, (n) => num(Math.round(n * 10) / 10))} g` : "-");
const hasValue = (value?: number) => value !== undefined && value !== null && value > 0;

function isValidImageBuffer(buf: Buffer): boolean {
    if (!buf || buf.length < 4) return false;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    return isPng || isJpg;
}

async function loadLogo(url?: string): Promise<Buffer | null> {
    if (url && url.startsWith("http")) {
        try {
            const resp = await axios.get(url, { responseType: "arraybuffer", timeout: 4000 });
            const candidate = Buffer.from(resp.data);
            if (isValidImageBuffer(candidate)) return candidate;
        } catch {
            // No logo is fine; the fallback below is used.
        }
    }
    const fallbackPath = path.resolve(process.cwd(), "public/images/hospital_logo.png");
    if (fs.existsSync(fallbackPath)) {
        const local = fs.readFileSync(fallbackPath);
        if (isValidImageBuffer(local)) return local;
    }
    return null;
}

/** One instruction per line, with the separators doctors type between lines tidied away. */
function adviceLines(notes?: string): string[] {
    return (notes ?? "")
        .split(/\r?\n/)
        .map((line) => pdfText(line).replace(/^[\s,;.•]+|[\s,;]+$/g, ""))
        .filter((line) => line.length > 0);
}

/** A food of a slot; [orOption] when it is an alternative to the food before it ("OR Dosa"). */
type SlotItem = DietPlanPdfMeal & { orOption?: boolean };
type Slot = { name: string; time: string; items: SlotItem[] };

/** The OR group key of a meal (day, slot and group), or null for an ordinary food. */
const groupKey = (m: DietPlanPdfMeal) => (m.alternativeGroup ? `${m.dayNumber}|${pdfText(m.slot).toLowerCase()}|${m.alternativeGroup}` : null);

function slotsOfDay(meals: DietPlanPdfMeal[], day: number): Slot[] {
    const slots = new Map<string, Slot>();
    meals
        .filter((m) => m.dayNumber === day)
        .forEach((meal) => {
            const key = pdfText(meal.slot).toLowerCase() || "meal";
            const slot = slots.get(key) ?? { name: pdfText(meal.slot) || "Meal", time: pdfText(meal.time), items: [] };
            slot.items.push(meal);
            slots.set(key, slot);
        });
    // The options of an OR choice are printed together, each after the first marked "OR"
    for (const slot of slots.values()) {
        const ordered: SlotItem[] = [];
        const placed = new Set<DietPlanPdfMeal>();
        for (const item of slot.items) {
            if (placed.has(item)) continue;
            const key = groupKey(item);
            const options = key ? slot.items.filter((m) => groupKey(m) === key) : [item];
            options.forEach((m, i) => { ordered.push({ ...m, orOption: i > 0 }); placed.add(m); });
        }
        slot.items = ordered;
    }
    return [...slots.values()].sort((a, b) => minutesOf(a.time) - minutesOf(b.time));
}

export class DietPlanPdfService {
    /** A printable diet plan: the hospital header, patient and doctor, targets, the menu for each day and the doctor's guidance. */
    async generateDietPlanPdf(data: DietPlanPdfInput): Promise<Buffer> {
        const logo = await loadLogo(data.hospital.logoUrl);
        const patientName = pdfText(data.patient.name) || "Patient";
        const planName = pdfText(data.plan.name) || "Diet Plan";
        const rawDoctor = pdfText(data.doctor.name);
        // Nothing missing is printed as "NA": it is left blank (the doctor can write it in) or left out
        const doctorName = rawDoctor ? (rawDoctor.toLowerCase().startsWith("dr") ? rawDoctor : `Dr. ${rawDoctor}`) : "";

        return new Promise<Buffer>((resolve, reject) => {
            try {
                const doc = new PDFDocument({
                    size: "A4",
                    layout: "landscape",
                    margins: { top: 30, bottom: 30, left: MARGIN, right: MARGIN },
                    bufferPages: true,
                    info: {
                        Title: `Diet Plan - ${planName} - ${patientName}`,
                        Author: doctorName,
                        Subject: `Diet plan ${data.plan.id}`,
                        Creator: "ClinX Health Systems",
                    },
                });
                const chunks: Buffer[] = [];
                doc.on("data", (chunk: Buffer) => chunks.push(chunk));
                doc.on("end", () => resolve(Buffer.concat(chunks)));
                doc.on("error", reject);

                let y = 22;
                const newPage = () => {
                    doc.addPage();
                    y = PAGE_TOP;
                };
                const ensureRoom = (needed: number) => {
                    if (y + needed > FLOW_BOTTOM) newPage();
                };
                // Text is never cut short: every block wraps, and boxes grow to fit what is in them.
                type Line = { text: string; font: string; size: number; color: string; gap?: number; align?: "left" | "center" | "right" };
                const stackHeight = (lines: Line[], width: number) =>
                    lines.reduce((h, l) => {
                        doc.font(l.font).fontSize(l.size);
                        return h + (l.gap ?? 0) + doc.heightOfString(l.text, { width });
                    }, 0);
                const drawStack = (lines: Line[], x: number, top: number, width: number) => {
                    let cy = top;
                    for (const l of lines) {
                        cy += l.gap ?? 0;
                        doc.font(l.font).fontSize(l.size).fillColor(l.color).text(l.text, x, cy, { width, align: l.align ?? "left" });
                        cy = doc.y;
                    }
                    return cy;
                };

                // ── Hospital header ──
                doc.rect(0, 0, PAGE_WIDTH, 5).fill(NAVY);
                if (logo) {
                    try {
                        doc.image(logo, MARGIN, y, { fit: [56, 56] });
                    } catch (error) {
                        console.warn("[DietPlanPdf] Could not draw the logo:", error);
                    }
                }
                const badgeWidth = 100;
                const headerX = MARGIN + 66;
                const headerWidth = CONTENT_WIDTH - 66 - badgeWidth - 8;
                const state = pdfText(data.hospital.state);
                const pincode = pdfText(data.hospital.pincode);
                const address = [pdfText(data.hospital.address), pdfText(data.hospital.city), state ? `${state}${pincode ? ` - ${pincode}` : ""}` : pincode]
                    .filter(Boolean)
                    .join(", ");
                // A missing contact is left out of the line
                const contact = [
                    pdfText(data.hospital.helpline) ? `Ph: ${pdfText(data.hospital.helpline)}` : "",
                    pdfText(data.hospital.email) ? `Email: ${pdfText(data.hospital.email)}` : "",
                    pdfText(data.hospital.website) ? `Web: ${pdfText(data.hospital.website)}` : "",
                ].filter(Boolean).join("  |  ");
                const headerBottom = drawStack([
                    { text: pdfText(data.hospital.name), font: "Helvetica-Bold", size: 15, color: NAVY },
                    { text: address, font: "Helvetica", size: 8, color: "#475569", gap: 4 },
                    { text: contact, font: "Helvetica", size: 7.5, color: MUTED, gap: 3 },
                ], headerX, y + 2, headerWidth);

                const badgeX = PAGE_WIDTH - MARGIN - badgeWidth;
                doc.roundedRect(badgeX, y + 8, badgeWidth, 22, 4).fillAndStroke("#EFF6FF", "#BFDBFE");
                doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#1E40AF")
                    .text("DIET PLAN", badgeX, y + 15, { width: badgeWidth, align: "center", lineBreak: false });

                // The divider sits under the logo, or under the hospital's details when they run longer.
                y = Math.max(86, Math.ceil(headerBottom) + 8);
                doc.rect(MARGIN, y, CONTENT_WIDTH, 1.5).fill(SKY);
                doc.rect(MARGIN, y + 1.5, CONTENT_WIDTH, 0.5).fill(LINE);

                // ── Reference bar ──
                y += 8;
                doc.roundedRect(MARGIN, y, CONTENT_WIDTH, 22, 4).fillAndStroke("#F0F9FF", "#E0F2FE");
                const start = pdfDate(data.plan.startDate);
                const end = pdfDate(data.plan.endDate);
                const validity = start ? (end ? `Valid: ${start} to ${end}` : `From ${start}, no end date`) : "";
                // A draft being previewed has no number yet.
                doc.font("Helvetica-Bold").fontSize(8.5).fillColor(NAVY).text(data.plan.id ? `Plan No: ${data.plan.id}` : "Preview - not saved", MARGIN + 10, y + 7, { lineBreak: false });
                doc.font("Helvetica").fontSize(8).fillColor(BODY)
                    .text(`Prescribed: ${pdfDate(data.plan.prescribedOn) || ""}`.trim(), MARGIN + 130, y + 7, { lineBreak: false });
                doc.font("Helvetica-Bold").fontSize(8).fillColor(SKY)
                    .text(validity, MARGIN + 270, y + 7, { width: CONTENT_WIDTH - 280, align: "right", lineBreak: false });

                // ── Patient and doctor ──
                y += 30;
                const half = CONTENT_WIDTH / 2;
                const colWidth = half - 24;
                // The doctor's details keep their labels, blank when missing; the patient's missing ones are left out
                const qual = pdfText(data.doctor.qualification);
                const spec = pdfText(data.doctor.specialty);
                const reg = pdfText(data.doctor.registrationNumber);
                const age = data.patient.age !== undefined && data.patient.age !== null && String(data.patient.age).trim() !== "" ? `${data.patient.age} Yrs` : "";
                const rawPatientId = pdfText(data.patient.patientId);
                const patientId = !rawPatientId || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(rawPatientId) ? "" : rawPatientId;
                const joinPresent = (parts: string[]) => parts.filter(Boolean).join("  |  ");
                const patientFacts = joinPresent([age ? `Age: ${age}` : "", pdfText(data.patient.gender) ? `Gender: ${pdfText(data.patient.gender)}` : "", pdfText(data.patient.bloodGroup) ? `Blood: ${pdfText(data.patient.bloodGroup)}` : ""]);
                const patientContact = joinPresent([patientId ? `Patient ID: ${patientId}` : "", pdfText(data.patient.phoneNumber) ? `Ph: ${pdfText(data.patient.phoneNumber)}` : ""]);
                const patientLines: Line[] = [
                    { text: "PATIENT", font: "Helvetica-Bold", size: 7.5, color: SKY },
                    { text: patientName, font: "Helvetica-Bold", size: 10, color: INK, gap: 4 },
                    ...(patientFacts ? [{ text: patientFacts, font: "Helvetica", size: 8, color: BODY, gap: 3 } as Line] : []),
                    ...(patientContact ? [{ text: patientContact, font: "Helvetica", size: 8, color: MUTED, gap: 2 } as Line] : []),
                    // The height, weight and allergies the plan was prepared for (left out when not given)
                    ...(() => {
                        const h = Number(data.patient.heightCm) > 0 ? Number(data.patient.heightCm) : 0;
                        const w = Number(data.patient.weightKg) > 0 ? Number(data.patient.weightKg) : 0;
                        const bmi = h && w ? Math.round((w / ((h / 100) ** 2)) * 10) / 10 : 0;
                        const parts = [h ? `Height: ${h} cm` : "", w ? `Weight: ${w} kg` : "", bmi ? `BMI: ${bmi}` : ""].filter(Boolean);
                        const allergies = pdfText(data.patient.allergies);
                        return [
                            ...(parts.length ? [{ text: parts.join("  |  "), font: "Helvetica-Bold", size: 8, color: BODY, gap: 3 } as Line] : []),
                            ...(allergies ? [{ text: `Allergies: ${allergies}`, font: "Helvetica-Bold", size: 8, color: "#B91C1C", gap: 2 } as Line] : []),
                        ];
                    })(),
                ];
                const doctorLines: Line[] = [
                    { text: "PRESCRIBED BY", font: "Helvetica-Bold", size: 7.5, color: SKY },
                    { text: doctorName, font: "Helvetica-Bold", size: 10, color: INK, gap: 4 },
                    { text: `Qual: ${qual}`, font: "Helvetica", size: 8, color: BODY, gap: 3 },
                    { text: `Dept: ${spec}`, font: "Helvetica", size: 8, color: BODY, gap: 2 },
                    { text: `Reg No: ${reg}`, font: "Helvetica-Bold", size: 8, color: "#1E40AF", gap: 3 },
                ];
                const cardHeight = Math.max(72, Math.ceil(8 + Math.max(stackHeight(patientLines, colWidth), stackHeight(doctorLines, colWidth)) + 10));
                ensureRoom(cardHeight);
                doc.roundedRect(MARGIN, y, CONTENT_WIDTH, cardHeight, 6).fillAndStroke("#F8FAFC", LINE);
                doc.moveTo(MARGIN + half, y + 6).lineTo(MARGIN + half, y + cardHeight - 6).strokeColor(LINE).lineWidth(1).stroke();
                drawStack(patientLines, MARGIN + 12, y + 8, colWidth);
                drawStack(doctorLines, MARGIN + half + 14, y + 8, colWidth);
                y += cardHeight + 14;

                // ── The plan ──
                doc.font("Helvetica-Bold").fontSize(13);
                ensureRoom(doc.heightOfString(planName, { width: CONTENT_WIDTH }) + 40);
                doc.fillColor(NAVY).text(planName, MARGIN, y, { width: CONTENT_WIDTH });
                y = doc.y + 3;
                const totalDays = Math.max(1, Math.trunc(data.plan.totalDays) || 1);
                const facts = [
                    pdfText(data.plan.condition) ? `Goal / condition: ${pdfText(data.plan.condition)}` : "",
                    `Diet type: ${pdfText(data.plan.dietType) || "Veg"}${/^jain$/i.test(pdfText(data.plan.dietType)) ? " (no onion, garlic, potato or other root vegetables)" : ""}`,
                    totalDays > 1 ? `${totalDays}-day menu that repeats` : "Same menu every day",
                ].filter(Boolean);
                doc.font("Helvetica").fontSize(8.5).fillColor(BODY).text(facts.join("   |   "), MARGIN, y, { width: CONTENT_WIDTH });
                y = doc.y + 2;
                const description = pdfText(data.plan.description);
                if (description) {
                    doc.fontSize(8.5).fillColor(MUTED).text(description, MARGIN, y + 2, { width: CONTENT_WIDTH });
                    y = doc.y + 2;
                }

                // ── Daily targets ──
                const t = data.plan.targets;
                const tiles = [
                    { label: "CALORIES", value: hasValue(t.calories) ? `${num(Math.round(t.calories!))} kcal` : "" },
                    { label: "PROTEIN", value: hasValue(t.proteinG) ? `${num(t.proteinG!)} g` : "" },
                    { label: "CARBS", value: hasValue(t.carbsG) ? `${num(t.carbsG!)} g` : "" },
                    { label: "FAT", value: hasValue(t.fatG) ? `${num(t.fatG!)} g` : "" },
                ].filter((tile) => tile.value);
                if (tiles.length) {
                    y += 8;
                    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(MUTED).text("DAILY TARGETS", MARGIN, y, { lineBreak: false });
                    y += 11;
                    const tileWidth = (CONTENT_WIDTH - 3 * 8) / 4;
                    tiles.forEach((tile, i) => {
                        const x = MARGIN + i * (tileWidth + 8);
                        doc.roundedRect(x, y, tileWidth, 34, 5).fillAndStroke("#F8FAFC", LINE);
                        doc.font("Helvetica-Bold").fontSize(7).fillColor(MUTED).text(tile.label, x + 10, y + 7, { lineBreak: false });
                        doc.fontSize(11.5).fillColor(INK).text(tile.value, x + 10, y + 17, { width: tileWidth - 20, lineBreak: false });
                    });
                    y += 34;
                }

                // ── Menu ──
                y += 16;
                ensureRoom(90);
                doc.font("Helvetica-Bold").fontSize(10.5).fillColor(NAVY).text("MEAL PLAN", MARGIN, y, { lineBreak: false });
                doc.rect(MARGIN, y + 14, 64, 1.5).fill(NAVY);
                y += 20;
                const anyEstimated = data.plan.meals.some((m) => m.estimated && m.calories > 0);
                doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(
                    (totalDays > 1
                        ? `Each column is one day. Follow Day 1 to Day ${totalDays} in order, then start again from Day 1.`
                        : "Follow these meals every day.")
                        + (anyEstimated ? "  ~ marks calories worked out from the food's protein, carbs and fat." : ""),
                    MARGIN, y, { width: CONTENT_WIDTH },
                );
                y = doc.y + 8;

                // The same-menu-every-day table: its columns share the landscape width in the same proportions.
                const scale = CONTENT_WIDTH / 523.28;
                const w = (pt: number) => Math.round(pt * scale);
                const cols = [
                    // Number columns are wide enough for a day's totals in the thousands ("1,107.9 g").
                    { key: "meal", title: "MEAL / TIME", width: w(88) },
                    { key: "food", title: "FOOD", width: w(160) },
                    { key: "portion", title: "PORTION", width: w(87) },
                    { key: "kcal", title: "KCAL", width: w(46), align: "right" as const },
                    { key: "p", title: "PROTEIN", width: w(48), align: "right" as const },
                    { key: "c", title: "CARBS", width: w(48), align: "right" as const },
                    { key: "f", title: "FAT", width: CONTENT_WIDTH - (w(88) + w(160) + w(87) + w(46) + w(48) + w(48)), align: "right" as const },
                ];
                const colX: Record<string, number> = {};
                cols.reduce((x, col) => {
                    colX[col.key] = x;
                    return x + col.width;
                }, MARGIN);
                const widthOf = (key: string) => cols.find((c) => c.key === key)!.width;

                const tableHeader = () => {
                    doc.roundedRect(MARGIN, y, CONTENT_WIDTH, 18, 4).fill(NAVY);
                    doc.font("Helvetica-Bold").fontSize(7).fillColor("#FFFFFF");
                    cols.forEach((col) => {
                        // Lined up with the cells below: left text starts 6pt in, right-aligned numbers end 6pt in.
                        doc.text(col.title, colX[col.key] + (col.align ? 2 : 6), y + 6, { width: col.width - (col.align ? 8 : 12), align: col.align ?? "left", lineBreak: false });
                    });
                    y += 18;
                };
                // Day totals; with OR choices each is a range (lowest to highest option)
                const totalsText = (items: DietPlanPdfMeal[]) => {
                    const sum = (pick: (m: DietPlanPdfMeal) => number | undefined) => sumRange(items, (m) => pick(m) ?? 0, groupKey);
                    return { kcal: sum((m) => m.calories), p: sum((m) => m.proteinG), c: sum((m) => m.carbsG), f: sum((m) => m.fatG) };
                };

                // A plan with several days is drawn as a weekly grid (below); this table is for the same menu every day.
                const tableDays = totalDays > 1 ? 0 : totalDays;
                for (let day = 1; day <= tableDays; day++) {
                    const slots = slotsOfDay(data.plan.meals, day);
                    const dayItems = slots.flatMap((s) => s.items);
                    const dayLabel = totalDays > 1 ? `DAY ${day}` : "EVERY DAY";
                    ensureRoom(22 + 18 + 30);
                    doc.roundedRect(MARGIN, y, CONTENT_WIDTH, 20, 4).fillAndStroke("#F0F9FF", "#E0F2FE");
                    doc.font("Helvetica-Bold").fontSize(9).fillColor(NAVY).text(dayLabel, MARGIN + 10, y + 6, { lineBreak: false });
                    if (dayItems.length) {
                        const sums = totalsText(dayItems);
                        doc.font("Helvetica").fontSize(8).fillColor(BODY).text(
                            `${numRange(sums.kcal)} kcal  |  Protein ${gramsRange(sums.p)}  |  Carbs ${gramsRange(sums.c)}  |  Fat ${gramsRange(sums.f)}`,
                            MARGIN + 120, y + 6, { width: CONTENT_WIDTH - 130, align: "right", lineBreak: false },
                        );
                    }
                    y += 22;

                    if (!dayItems.length) {
                        doc.font("Helvetica-Oblique").fontSize(8).fillColor(MUTED).text("No meals planned for this day.", MARGIN + 10, y + 4, { lineBreak: false });
                        y += 22;
                        continue;
                    }

                    tableHeader();
                    slots.forEach((slot, slotIndex) => {
                        let slotLabelShown = false;
                        slot.items.forEach((item, itemIndex) => {
                            const food = `${item.orOption ? "OR  " : ""}${keepUnits(pdfText(item.food))}`;
                            const notes = keepUnits(pdfText(item.notes));
                            const portion = keepUnits(pdfText(item.portion) || "-");
                            doc.font("Helvetica-Bold").fontSize(8.5);
                            const foodHeight = doc.heightOfString(food, { width: widthOf("food") - 12 });
                            doc.font("Helvetica-Oblique").fontSize(7.5);
                            const notesHeight = notes ? doc.heightOfString(notes, { width: widthOf("food") - 12 }) + 2 : 0;
                            doc.font("Helvetica").fontSize(8);
                            const portionHeight = doc.heightOfString(portion, { width: widthOf("portion") - 12 });
                            const slotLines: Line[] = [
                                { text: slot.name, font: "Helvetica-Bold", size: 8.5, color: INK },
                                ...(slot.time ? [{ text: slot.time, font: "Helvetica", size: 7.5, color: MUTED, gap: 1 }] : []),
                            ];
                            const rowHeightFor = (withSlot: boolean) =>
                                Math.ceil(Math.max(22, foodHeight + notesHeight + 12, portionHeight + 12, withSlot ? stackHeight(slotLines, widthOf("meal") - 12) + 12 : 0));
                            let rowHeight = rowHeightFor(!slotLabelShown);

                            if (y + rowHeight > FLOW_BOTTOM) {
                                newPage();
                                // The meal's name is shown again at the top of the new page.
                                doc.font("Helvetica-Bold").fontSize(8).fillColor(MUTED).text(`${totalDays > 1 ? `Day ${day}` : "Every day"} (continued)`, MARGIN, y, { lineBreak: false });
                                y += 13;
                                tableHeader();
                                slotLabelShown = false;
                                rowHeight = rowHeightFor(true);
                            }

                            doc.rect(MARGIN, y, CONTENT_WIDTH, rowHeight).fill(slotIndex % 2 === 0 ? "#FFFFFF" : "#F8FAFC");
                            const lastInSlot = itemIndex === slot.items.length - 1;
                            doc.moveTo(lastInSlot ? MARGIN : colX.food, y + rowHeight).lineTo(MARGIN + CONTENT_WIDTH, y + rowHeight)
                                .strokeColor(lastInSlot ? "#CBD5E1" : LINE).lineWidth(lastInSlot ? 0.75 : 0.5).stroke();

                            if (!slotLabelShown) {
                                drawStack(slotLines, colX.meal + 6, y + 6, widthOf("meal") - 12);
                                slotLabelShown = true;
                            }

                            doc.font("Helvetica-Bold").fontSize(8.5).fillColor(INK).text(food, colX.food + 6, y + 6, { width: widthOf("food") - 12 });
                            if (notes) {
                                doc.font("Helvetica-Oblique").fontSize(7.5).fillColor(MUTED).text(notes, colX.food + 6, y + 8 + foodHeight, { width: widthOf("food") - 12 });
                            }
                            doc.font("Helvetica").fontSize(8).fillColor(BODY).text(portion, colX.portion + 6, y + 6, { width: widthOf("portion") - 12 });
                            const kcal = item.calories > 0 ? `${item.estimated ? "~" : ""}${num(Math.round(item.calories))}` : "-";
                            doc.font("Helvetica-Bold").fillColor(INK).text(kcal, colX.kcal + 4, y + 6, { width: widthOf("kcal") - 10, align: "right", lineBreak: false });
                            doc.font("Helvetica").fillColor(BODY);
                            doc.text(grams(item.proteinG), colX.p + 2, y + 6, { width: widthOf("p") - 8, align: "right", lineBreak: false });
                            doc.text(grams(item.carbsG), colX.c + 2, y + 6, { width: widthOf("c") - 8, align: "right", lineBreak: false });
                            doc.text(grams(item.fatG), colX.f + 2, y + 6, { width: widthOf("f") - 8, align: "right", lineBreak: false });
                            y += rowHeight;
                        });
                    });

                    // Day total
                    if (y + 20 > FLOW_BOTTOM) newPage();
                    const sums = totalsText(dayItems);
                    doc.rect(MARGIN, y, CONTENT_WIDTH, 20).fill("#F1F5F9");
                    doc.font("Helvetica-Bold").fontSize(8).fillColor(INK).text(totalDays > 1 ? `Day ${day} total` : "Daily total", colX.meal + 6, y + 6, { lineBreak: false });
                    if (hasValue(t.calories)) {
                        doc.font("Helvetica").fillColor(MUTED).text(`Target ${num(Math.round(t.calories!))} kcal`, colX.portion + 6, y + 6, { width: widthOf("portion") - 8, lineBreak: false });
                    }
                    doc.font("Helvetica-Bold").fillColor(INK).text(numRange(sums.kcal), colX.kcal + 4, y + 6, { width: widthOf("kcal") - 10, align: "right", lineBreak: false });
                    doc.text(gramsRange(sums.p), colX.p + 2, y + 6, { width: widthOf("p") - 8, align: "right", lineBreak: false });
                    doc.text(gramsRange(sums.c), colX.c + 2, y + 6, { width: widthOf("c") - 8, align: "right", lineBreak: false });
                    doc.text(gramsRange(sums.f), colX.f + 2, y + 6, { width: widthOf("f") - 8, align: "right", lineBreak: false });
                    y += 20 + 12;
                }

                // ── Weekly grid: one column per day (seven at most), one row per meal ──
                // Every cell lists its foods in full (portion and kcal under each). Rows grow to fit their
                // tallest cell; a row that doesn't fit the page moves to the next one, and a row taller than a
                // whole page carries on there, with the day headings drawn again, so nothing is cut or overlaps.
                if (totalDays > 1) {
                    const LABEL_W = 96;
                    const PAD = 5;
                    const HEAD_H = 30;
                    type Cell = { food: string; detail: string; notes: string; height: number };
                    for (let first = 1; first <= totalDays; first += 7) {
                        const days = Array.from({ length: Math.min(7, totalDays - first + 1) }, (_, i) => first + i);
                        const colW = (CONTENT_WIDTH - LABEL_W) / days.length;
                        const textW = colW - PAD * 2;
                        const colX = (i: number) => MARGIN + LABEL_W + i * colW;
                        const weekTitle = totalDays > 7 ? `WEEK ${Math.ceil(first / 7)}  ·  DAY ${days[0]} TO DAY ${days[days.length - 1]}` : "";

                        // The meals of these days, in the order of their usual time
                        const rowMap = new Map<string, { name: string; times: string[]; byDay: Map<number, Slot> }>();
                        for (const d of days) {
                            for (const slot of slotsOfDay(data.plan.meals, d)) {
                                const key = slot.name.toLowerCase();
                                const row = rowMap.get(key) ?? { name: slot.name, times: [], byDay: new Map<number, Slot>() };
                                if (slot.time) row.times.push(slot.time);
                                row.byDay.set(d, slot);
                                rowMap.set(key, row);
                            }
                        }
                        const usual = (times: string[]) => {
                            const count = new Map<string, number>();
                            for (const t of times) count.set(t, (count.get(t) ?? 0) + 1);
                            return [...count.entries()].sort((a, b) => b[1] - a[1] || minutesOf(a[0]) - minutesOf(b[0]))[0]?.[0] ?? "";
                        };
                        const rows = [...rowMap.values()].map((r) => ({ ...r, time: usual(r.times) })).sort((a, b) => minutesOf(a.time) - minutesOf(b.time));
                        const dayTotals = days.map((d) => totalsText(data.plan.meals.filter((m) => m.dayNumber === d)));

                        const measure = (item: SlotItem): Cell => {
                            const food = `${item.orOption ? "OR  " : ""}${keepUnits(pdfText(item.food))}`;
                            const kcal = item.calories > 0 ? `${item.estimated ? "~" : ""}${num(Math.round(item.calories))} kcal` : "";
                            const detail = [keepUnits(pdfText(item.portion)), kcal].filter(Boolean).join("  ·  ");
                            const notes = keepUnits(pdfText(item.notes));
                            doc.font("Helvetica-Bold").fontSize(7.5);
                            let height = doc.heightOfString(food || " ", { width: textW });
                            if (detail) { doc.font("Helvetica").fontSize(6.8); height += 1 + doc.heightOfString(detail, { width: textW }); }
                            if (notes) { doc.font("Helvetica-Oblique").fontSize(6.5); height += 1 + doc.heightOfString(notes, { width: textW }); }
                            return { food, detail, notes, height: height + 5 };
                        };
                        const timeNoteHeight = () => { doc.font("Helvetica-Bold").fontSize(6.8); return doc.heightOfString("00:00 AM", { width: textW }) + 2; };
                        const labelLines = (row: { name: string; time: string }, continued: boolean): Line[] => [
                            { text: row.name, font: "Helvetica-Bold", size: 8, color: INK },
                            ...(row.time ? [{ text: row.time, font: "Helvetica", size: 7, color: MUTED, gap: 1 }] : []),
                            ...(continued ? [{ text: "(continued)", font: "Helvetica-Oblique", size: 6.5, color: FAINT, gap: 1 }] : []),
                        ];
                        const totalsLines = (i: number) => {
                            const s = dayTotals[i];
                            const dayMeals = data.plan.meals.filter((m) => m.dayNumber === days[i]);
                            if (!dayMeals.length) return { kcal: "No meals", macros: "" };
                            // Protein, carbs and fat only when the foods have them
                            const macros = s.p.max > 0 || s.c.max > 0 || s.f.max > 0 ? `P ${gramsRange(s.p)}  ·  C ${gramsRange(s.c)}  ·  F ${gramsRange(s.f)}` : "";
                            return { kcal: `${numRange(s.kcal)} kcal`, macros };
                        };
                        const totalsHeight = () => {
                            doc.font("Helvetica").fontSize(6.5);
                            const macros = Math.max(0, ...days.map((_, i) => doc.heightOfString(totalsLines(i).macros || " ", { width: textW })));
                            return Math.ceil(PAD + 11 + macros + PAD);
                        };

                        const gridHeader = (continued: boolean) => {
                            doc.rect(MARGIN, y, CONTENT_WIDTH, HEAD_H).fill(NAVY);
                            doc.font("Helvetica-Bold").fontSize(7).fillColor("#FFFFFF")
                                .text(continued ? `${weekTitle ? weekTitle.split("  ·  ")[0] : "MEAL PLAN"} (continued)` : "MEAL / TIME", MARGIN + PAD + 2, y + 11, { width: LABEL_W - PAD * 2 - 2, lineBreak: false });
                            days.forEach((d, i) => {
                                const t = totalsLines(i);
                                doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#FFFFFF").text(`DAY ${d}`, colX(i) + PAD, y + 6, { width: textW, align: "center", lineBreak: false });
                                doc.font("Helvetica").fontSize(6.8).fillColor("#BFDBFE").text(t.kcal, colX(i) + PAD, y + 18, { width: textW, align: "center", lineBreak: false });
                                if (i > 0) doc.moveTo(colX(i), y + 5).lineTo(colX(i), y + HEAD_H - 5).strokeColor("#3B5BA9").lineWidth(0.75).stroke();
                            });
                            y += HEAD_H;
                        };

                        // Height of a row of cells from their remaining foods, and how many of each fit in [room]
                        const fit = (queues: Cell[][], notes: string[], room: number, forceOne: boolean) => {
                            const take = queues.map((q, i) => {
                                let used = PAD + (notes[i] ? timeNoteHeight() : 0);
                                let n = 0;
                                while (n < q.length && (used + q[n].height + PAD <= room || (forceOne && n === 0))) { used += q[n].height; n++; }
                                return { n, used: used + PAD };
                            });
                            return take;
                        };
                        const drawRow = (row: { name: string; time: string }, queues: Cell[][], notes: string[], take: { n: number; used: number }[], continued: boolean, shade: boolean) => {
                            const lines = labelLines(row, continued);
                            const height = Math.ceil(Math.max(stackHeight(lines, LABEL_W - PAD * 2 - 2) + PAD * 2, ...take.map((t) => t.used), 22));
                            doc.rect(MARGIN, y, CONTENT_WIDTH, height).fill(shade ? "#F8FAFC" : "#FFFFFF");
                            drawStack(lines, MARGIN + PAD + 2, y + PAD, LABEL_W - PAD * 2 - 2);
                            take.forEach((t, i) => {
                                let cy = y + PAD;
                                if (notes[i]) {
                                    doc.font("Helvetica-Bold").fontSize(6.8).fillColor(SKY).text(notes[i], colX(i) + PAD, cy, { width: textW });
                                    cy += timeNoteHeight();
                                }
                                for (const cell of queues[i].slice(0, t.n)) {
                                    doc.font("Helvetica-Bold").fontSize(7.5).fillColor(INK).text(cell.food, colX(i) + PAD, cy, { width: textW });
                                    cy = doc.y;
                                    if (cell.detail) { doc.font("Helvetica").fontSize(6.8).fillColor(BODY).text(cell.detail, colX(i) + PAD, cy + 1, { width: textW }); cy = doc.y; }
                                    if (cell.notes) { doc.font("Helvetica-Oblique").fontSize(6.5).fillColor(MUTED).text(cell.notes, colX(i) + PAD, cy + 1, { width: textW }); cy = doc.y; }
                                    cy += 5;
                                }
                            });
                            // Grid lines
                            doc.moveTo(MARGIN, y + height).lineTo(MARGIN + CONTENT_WIDTH, y + height).strokeColor("#CBD5E1").lineWidth(0.75).stroke();
                            for (let i = 0; i < days.length; i++) doc.moveTo(colX(i), y).lineTo(colX(i), y + height).strokeColor(LINE).lineWidth(0.5).stroke();
                            y += height;
                        };

                        // Keep the week on one page when it fits on a fresh one
                        const naturalRows = rows.map((row) => {
                            const queues = days.map((d) => (row.byDay.get(d)?.items ?? []).map(measure));
                            const notes = days.map((d) => { const s = row.byDay.get(d); return s?.time && s.time !== row.time ? s.time : ""; });
                            const take = fit(queues, notes, Number.MAX_SAFE_INTEGER, true);
                            const height = Math.max(stackHeight(labelLines(row, false), LABEL_W - PAD * 2 - 2) + PAD * 2, ...take.map((t) => t.used), 22);
                            return { row, queues, notes, height };
                        });
                        const titleH = weekTitle ? 16 : 0;
                        const footH = totalsHeight();
                        const weekHeight = titleH + HEAD_H + naturalRows.reduce((h, r) => h + r.height, 0) + footH;
                        // Start the week on a new page when it doesn't fit here but would on a fresh page, or when
                        // fewer than two of its meals fit here (a lone row at the foot of a page is hard to follow).
                        const firstRows = titleH + HEAD_H + naturalRows.slice(0, 2).reduce((h, r) => h + r.height, 0) + (naturalRows.length <= 2 ? footH : 0);
                        if (y + weekHeight > FLOW_BOTTOM && (weekHeight <= FLOW_BOTTOM - PAGE_TOP || y + firstRows > FLOW_BOTTOM)) newPage();

                        if (weekTitle) {
                            doc.font("Helvetica-Bold").fontSize(9).fillColor(NAVY).text(weekTitle, MARGIN, y, { lineBreak: false });
                            y += titleH;
                        }
                        gridHeader(false);

                        naturalRows.forEach(({ row, queues, notes }, index) => {
                            let continued = false;
                            let remaining = queues.map((q) => [...q]);
                            let rowNotes = notes;
                            while (true) {
                                const whole = fit(remaining, rowNotes, Number.MAX_SAFE_INTEGER, true);
                                const wholeHeight = Math.max(stackHeight(labelLines(row, continued), LABEL_W - PAD * 2 - 2) + PAD * 2, ...whole.map((t) => t.used), 22);
                                const freshRoom = FLOW_BOTTOM - (PAGE_TOP + HEAD_H);
                                // The last meal keeps the day totals under it when they fit together on a page
                                const isLast = index === naturalRows.length - 1;
                                const withTotals = isLast && wholeHeight + footH <= freshRoom ? wholeHeight + footH : wholeHeight;
                                if (y + withTotals > FLOW_BOTTOM) {
                                    // Move the row to a new page, unless it is taller than a page (then it carries on)
                                    const room = FLOW_BOTTOM - y;
                                    if (withTotals <= freshRoom || room < 60) {
                                        newPage();
                                        gridHeader(true);
                                    }
                                }
                                const room = FLOW_BOTTOM - y;
                                const take = fit(remaining, rowNotes, room, true);
                                drawRow(row, remaining, rowNotes, take, continued, index % 2 === 1);
                                remaining = remaining.map((q, i) => q.slice(take[i].n));
                                if (remaining.every((q) => q.length === 0)) break;
                                newPage();
                                gridHeader(true);
                                continued = true;
                                rowNotes = rowNotes.map(() => "");
                            }
                        });

                        // Each day's totals
                        if (y + footH > FLOW_BOTTOM) { newPage(); gridHeader(true); }
                        doc.rect(MARGIN, y, CONTENT_WIDTH, footH).fill("#F1F5F9");
                        doc.font("Helvetica-Bold").fontSize(7.5).fillColor(INK).text("Day total", MARGIN + PAD + 2, y + PAD, { width: LABEL_W - PAD * 2 - 2 });
                        if (hasValue(t.calories)) doc.font("Helvetica").fontSize(6.8).fillColor(MUTED).text(`Target ${num(Math.round(t.calories!))} kcal`, MARGIN + PAD + 2, doc.y + 1, { width: LABEL_W - PAD * 2 - 2 });
                        days.forEach((_, i) => {
                            const lines = totalsLines(i);
                            doc.font("Helvetica-Bold").fontSize(8).fillColor(lines.kcal === "No meals" ? MUTED : INK).text(lines.kcal, colX(i) + PAD, y + PAD, { width: textW, align: "center" });
                            if (lines.macros) doc.font("Helvetica").fontSize(6.5).fillColor(BODY).text(lines.macros, colX(i) + PAD, y + PAD + 11, { width: textW, align: "center" });
                            doc.moveTo(colX(i), y).lineTo(colX(i), y + footH).strokeColor("#CBD5E1").lineWidth(0.5).stroke();
                        });
                        y += footH + 14;
                    }
                }

                /**
                 * A titled box of paragraphs that grows to fit them and carries on to the next page
                 * when it doesn't fit, so nothing is ever cut.
                 */
                const flowBox = (title: string, paragraphs: string[], style: { fill: string; stroke: string; title: string; text: string; accent?: string }) => {
                    const width = CONTENT_WIDTH - 24;
                    doc.font("Helvetica").fontSize(8.5);
                    const heights = paragraphs.map((p) => doc.heightOfString(p, { width }) + 3);
                    let i = 0;
                    let first = true;
                    while (i < paragraphs.length) {
                        ensureRoom(21 + heights[i] + 8);
                        const top = y;
                        let h = 21;
                        let j = i;
                        while (j < paragraphs.length && (j === i || top + h + heights[j] + 5 <= FLOW_BOTTOM)) {
                            h += heights[j];
                            j++;
                        }
                        const boxHeight = Math.ceil(h + 5);
                        doc.roundedRect(MARGIN, top, CONTENT_WIDTH, boxHeight, 5).fillAndStroke(style.fill, style.stroke);
                        if (style.accent) doc.roundedRect(MARGIN, top, 4, boxHeight, 2).fill(style.accent);
                        doc.font("Helvetica-Bold").fontSize(8).fillColor(style.title).text(first ? title : `${title} (continued)`, MARGIN + 12, top + 8, { width });
                        let lineY = top + 21;
                        doc.font("Helvetica").fontSize(8.5).fillColor(style.text);
                        for (let k = i; k < j; k++) {
                            doc.text(paragraphs[k], MARGIN + 12, lineY, { width });
                            lineY += heights[k];
                        }
                        y = top + boxHeight + 12;
                        i = j;
                        first = false;
                    }
                };

                // ── Foods to prefer and avoid ──
                const prefer = data.plan.foodsToPrefer.map(pdfText).filter(Boolean);
                const avoid = data.plan.foodsToAvoid.map(pdfText).filter(Boolean);
                const lists = [
                    { title: "FOODS TO PREFER", items: prefer, fill: "#F0FDF4", stroke: "#BBF7D0", ink: "#166534" },
                    { title: "FOODS TO AVOID", items: avoid, fill: "#FEF2F2", stroke: "#FECACA", ink: "#991B1B" },
                ].filter((list) => list.items.length);
                if (lists.length) {
                    y += 6;
                    const boxWidth = lists.length === 2 ? (CONTENT_WIDTH - 10) / 2 : CONTENT_WIDTH;
                    const textOf = (items: string[]) => items.join("   \u2022   ");
                    doc.font("Helvetica").fontSize(8.5);
                    const boxHeight = Math.ceil(Math.max(...lists.map((list) => doc.heightOfString(textOf(list.items), { width: boxWidth - 24 }))) + 30);
                    if (boxHeight <= (FLOW_BOTTOM - PAGE_TOP) / 2) {
                        // Short lists sit side by side.
                        ensureRoom(boxHeight);
                        lists.forEach((list, i) => {
                            const x = MARGIN + i * (boxWidth + 10);
                            doc.roundedRect(x, y, boxWidth, boxHeight, 5).fillAndStroke(list.fill, list.stroke);
                            doc.font("Helvetica-Bold").fontSize(8).fillColor(list.ink).text(list.title, x + 12, y + 8, { width: boxWidth - 24 });
                            doc.font("Helvetica").fontSize(8.5).fillColor(BODY).text(textOf(list.items), x + 12, y + 21, { width: boxWidth - 24 });
                        });
                        y += boxHeight + 12;
                    } else {
                        // Long lists get the full width, one item per line, and may carry on to the next page.
                        for (const list of lists) {
                            flowBox(list.title, list.items.map((item) => `\u2022  ${item}`), { fill: list.fill, stroke: list.stroke, title: list.ink, text: BODY });
                        }
                    }
                }

                // ── Doctor's notes ──
                const advice = adviceLines(data.plan.doctorNotes);
                if (advice.length) {
                    y += 2;
                    flowBox("DOCTOR'S NOTES & ADVICE", advice, { fill: "#FFFBEB", stroke: "#FDE68A", title: "#92400E", text: "#78350F", accent: "#D97706" });
                }

                // ── Signature, at the foot of the last page ──
                const sigWidth = 160;
                const sigX = PAGE_WIDTH - MARGIN - sigWidth;
                const sigLines: Line[] = [
                    { text: "PRESCRIBED BY", font: "Helvetica-Bold", size: 7.5, color: "#166534", align: "center" },
                    { text: doctorName, font: "Helvetica-Bold", size: 9, color: INK, gap: 3, align: "center" },
                    { text: `Reg No: ${reg}`, font: "Helvetica", size: 7, color: "#166534", gap: 2, align: "center" },
                    { text: `Issued: ${pdfDate(data.plan.prescribedOn) || ""}`.trim(), font: "Helvetica-Oblique", size: 6.5, color: MUTED, gap: 2, align: "center" },
                ];
                const sigHeight = Math.max(56, Math.ceil(stackHeight(sigLines, sigWidth - 12) + 14));
                if (y + sigHeight + 10 > FLOW_BOTTOM) newPage();
                const footerY = FLOW_BOTTOM - sigHeight;
                doc.rect(MARGIN, footerY - 8, CONTENT_WIDTH, 0.75).fill("#CBD5E1");
                doc.font("Helvetica-Oblique").fontSize(7.5).fillColor(MUTED).text(
                    "Follow this plan as advised by your doctor. Check with them before changing it, and tell them about any food allergies or if you feel unwell.",
                    MARGIN, footerY + 12, { width: CONTENT_WIDTH - 190, lineGap: 3 },
                );
                doc.roundedRect(sigX, footerY, sigWidth, sigHeight, 5).fillAndStroke("#F0FDF4", "#BBF7D0");
                drawStack(sigLines, sigX + 6, footerY + 7, sigWidth - 12);

                // ── Page numbers ──
                const { start: first, count } = doc.bufferedPageRange();
                for (let i = 0; i < count; i++) {
                    doc.switchToPage(first + i);
                    const pageLine = `Page ${i + 1} of ${count}  |  Diet plan for ${patientName}  |  Official Electronic Health Record`;
                    doc.font("Helvetica").fontSize(7).fillColor(FAINT);
                    const pageLineY = Math.min(PAGE_HEIGHT - 48, PAGE_BOTTOM - 2 - doc.heightOfString(pageLine, { width: CONTENT_WIDTH }));
                    doc.text(pageLine, MARGIN, pageLineY, { width: CONTENT_WIDTH, align: "center" });
                }
                doc.end();
            } catch (error) {
                console.error("[DietPlanPdf] Could not build the PDF:", error);
                reject(error);
            }
        });
    }
}

export const dietPlanPdfService = new DietPlanPdfService();
