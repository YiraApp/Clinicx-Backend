import PDFDocument from "pdfkit";
import fs from "fs";
import path from "path";
import axios from "axios";
import { keepUnits, printableCopy } from "../../utils/pdf-text.js";

export interface PrescriptionPdfInput {
    /**
     * "medicalRecord": the PDF of a medical record saved without a prescription. Same layout, with a
     * MEDICAL RECORD badge, no medicines or investigations, and the record's treatment and follow-up.
     */
    kind?: "prescription" | "medicalRecord";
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
        department?: string;
        registrationNumber?: string;
    };
    patient: {
        name?: string;
        patientId?: string;
        uhid?: string;
        age?: string | number;
        gender?: string;
        phoneNumber?: string;
        bloodGroup?: string;
    };
    prescription: {
        id?: string;
        prescriptionNumber?: number | string;
        date?: Date | string;
        appointmentId?: string;
        /** "In-Clinic" or "Online Consultation", from the visit; left out when there is no visit. */
        consultationMode?: string;
        /** Set once the prescription has been edited: printed as "Reviewed and Revised" with when and by whom. */
        revision?: { number: number; revisedAt: Date | string; revisedBy?: string | null } | null;
        diagnoses?: string[];
        medications: Array<{
            name: string;
            dosage?: string;
            frequency?: string;
            duration?: string;
            route?: string;
            instructions?: string;
            note?: string;
        }>;
        labTests?: Array<{
            name: string;
            code?: string | null;
            category?: string | null;
            sampleType?: string | null;
            preparation?: string | null;
            priority?: string;
            instructions?: string | null;
        }>;
        notes?: string;
    };
    /** The visit's medical record, printed above the medicines when there is one. */
    clinicalRecord?: {
        allergies?: string | null;
        familyHistory?: string | null;
        chiefComplaint?: string | null;
        symptoms?: string | null;
        historyOfPresentIllness?: string | null;
        pastHistory?: string | null;
        currentMedications?: string | null;
        vitals?: {
            temperature?: string | null;
            pulse?: string | null;
            bloodPressure?: string | null;
            respiratoryRate?: string | null;
            spo2?: string | null;
            weight?: string | null;
            height?: string | null;
        };
        generalExamination?: string | null;
        cvs?: string | null;
        rs?: string | null;
        abdomen?: string | null;
        cns?: string | null;
        diagnosis?: string | null;
        diagnosisType?: string | null;
        treatment?: string | null;
        followUpDate?: Date | string | null;
    } | null;
}

const filled = (value?: string | null) => (value ?? "").trim();
/** A vital with its unit when only the number was typed ("80" pulse is "80 /min"). */
function vitalText(value: string | null | undefined, unit: string): string {
    const v = filled(value);
    if (!v) return "";
    if (unit === "temp") {
        if (!/^\d+(\.\d+)?$/.test(v)) return v;
        return Number(v) >= 50 ? `${v} \u00b0F` : `${v} \u00b0C`;
    }
    if (unit === "mmHg") return /^\d{2,3}\s*\/\s*\d{2,3}$/.test(v) ? `${v.replace(/\s+/g, "")} mmHg` : v;
    return /^\d+(\.\d+)?$/.test(v) ? `${v} ${unit}` : v;
}

function isValidImageBuffer(buf: Buffer): boolean {
    if (!buf || buf.length < 4) return false;
    // PNG signature: 89 50 4E 47
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    // JPEG signature: FF D8 FF
    const isJpg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    return isPng || isJpg;
}

// One clean instruction per line: tidies the separators doctors type between lines, keeps every word.
function formatAdviceLines(notes?: string | null): string[] {
    const text = (notes || "").trim();
    if (!text || text.toLowerCase() === "null" || text.toLowerCase() === "undefined") return [];
    return text
        .split(/\r?\n/)
        .map(line => line
            .replace(/\s+/g, " ")
            .replace(/,\s*&/g, " &")
            .replace(/^[\s,;.\u2022\u2026]+|[\s,;.\u2022\u2026]+$/g, ""))
        .filter(line => line.length > 0);
}

export class PrescriptionPdfService {
    /**
     * Generates a clean, professional digital prescription PDF Buffer using ONLY real database data.
     * No dummy placeholders, no fake IDs, no fake taglines, and no fake accreditation.
     */
    async generatePrescriptionPdf(input: PrescriptionPdfInput): Promise<Buffer> {
        // Characters the PDF fonts can't print (Telugu or Hindi script, emoji) would come out as junk.
        const data = printableCopy(input);
        return new Promise<Buffer>(async (resolve, reject) => {
            try {
                // A4 dimensions: 595.28 x 841.89 points
                const doc = new PDFDocument({
                    size: "A4",
                    margins: { top: 30, bottom: 30, left: 36, right: 36 },
                    autoFirstPage: true,
                    bufferPages: true,
                    info: {
                        Title: `Prescription - ${data.patient.name || "Patient"}`,
                        Author: data.doctor.name || "Doctor",
                        Subject: `Prescription ${data.prescription.id || "NA"}`,
                        Creator: "ClinX Health Systems"
                    }
                });

                const chunks: Buffer[] = [];
                doc.on("data", (chunk: Buffer) => chunks.push(chunk));
                doc.on("end", () => resolve(Buffer.concat(chunks)));
                doc.on("error", (err: Error) => reject(err));

                // ── Load Hospital Logo Buffer (real image or official fallback) ──
                let logoBuffer: Buffer | null = null;
                if (data.hospital.logoUrl && data.hospital.logoUrl.startsWith("http")) {
                    try {
                        const resp = await axios.get(data.hospital.logoUrl, {
                            responseType: "arraybuffer",
                            timeout: 4000
                        });
                        if (resp.data) {
                            const candidate = Buffer.from(resp.data);
                            if (isValidImageBuffer(candidate)) {
                                logoBuffer = candidate;
                            }
                        }
                    } catch (_) {
                        // ignore network failure
                    }
                }

                if (!logoBuffer) {
                    const fallbackPath = path.resolve(process.cwd(), "public/images/hospital_logo.png");
                    if (fs.existsSync(fallbackPath)) {
                        const localBuf = fs.readFileSync(fallbackPath);
                        if (isValidImageBuffer(localBuf)) {
                            logoBuffer = localBuf;
                        }
                    }
                }



                const pageWidth = 595.28;
                const margin = 36;
                const contentWidth = pageWidth - (margin * 2); // 523.28
                const footerY = 720;

                // ── Top Header Brand Accent Stripe ──
                doc.rect(0, 0, pageWidth, 5).fill("#1E3A8A");

                // ── Hospital Header Section ──
                let cursorY = 22;

                // Start a new page when the next block would run into the footer.
                const ensureRoom = (needed: number) => {
                    if (cursorY + needed > footerY - 14) {
                        doc.addPage();
                        cursorY = 36;
                    }
                };

                // Text is never cut short: blocks wrap, and boxes grow to fit what is in them.
                type Line = { text: string; font: string; size: number; color: string; gap?: number; align?: "left" | "center" | "right" };
                const stackHeight = (lines: Line[], width: number) =>
                    lines.reduce((h, l) => {
                        doc.font(l.font).fontSize(l.size);
                        return h + (l.gap ?? 0) + doc.heightOfString(l.text, { width });
                    }, 0);
                const drawStack = (lines: Line[], x: number, top: number, width: number) => {
                    let y = top;
                    for (const l of lines) {
                        y += l.gap ?? 0;
                        doc.font(l.font).fontSize(l.size).fillColor(l.color).text(l.text, x, y, { width, align: l.align ?? "left" });
                        y = doc.y;
                    }
                    return y;
                };

                // A titled panel of label / value rows (the clinical note). It grows to fit, and its rows
                // carry on to the next page under the repeated title when it doesn't fit.
                type Row = { label: string; value: string };
                const ROW_TEXT_WIDTH = contentWidth - 24;
                const ROW_LABEL_GAP = 3;
                const BAND_TOP = 3;
                const BAND_PAD = 3.5;
                const rowHeight = (row: Row) => {
                    doc.font("Helvetica-Bold").fontSize(8.5);
                    const labelHeight = doc.heightOfString(row.label.toUpperCase(), { width: ROW_TEXT_WIDTH });
                    doc.font("Helvetica").fontSize(8.5);
                    const valueHeight = (row.value && row.value.trim()) ? doc.heightOfString(row.value, { width: ROW_TEXT_WIDTH }) : 0;
                    const bandH = labelHeight + BAND_PAD * 2;
                    return Math.ceil(BAND_TOP + bandH + (valueHeight ? ROW_LABEL_GAP + valueHeight : 0) + 6);
                };
                const panelTitle = (title: string, tag: string, continued: boolean) => {
                    doc.roundedRect(margin, cursorY, contentWidth, 20, 4).fill("#EEF2FF");
                    doc.rect(margin, cursorY, 3, 20).fill("#1E3A8A");
                    doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#1E3A8A")
                       .text(continued ? `${title} (continued)` : title, margin + 12, cursorY + 6, { width: contentWidth - 130 });
                    if (tag) {
                        doc.font("Helvetica-Oblique").fontSize(7.5).fillColor("#64748B")
                           .text(tag, margin + contentWidth - 118, cursorY + 6.5, { width: 108, align: "right" });
                    }
                    cursorY += 20;
                };
                const drawPanel = (title: string, tag: string, rows: Row[], strip?: { height: number; draw: () => void }) => {
                    if (!rows.length && !strip) return;
                    ensureRoom(20 + (strip?.height ?? 0) + (rows.length ? rowHeight(rows[0]) : 0) + 4);
                    panelTitle(title, tag, false);
                    strip?.draw();
                    rows.forEach((row, index) => {
                        const height = rowHeight(row);
                        if (cursorY + height > footerY - 14) {
                            doc.addPage();
                            cursorY = 36;
                            panelTitle(title, tag, true);
                        }
                        if (index % 2 === 1) doc.rect(margin, cursorY, contentWidth, height).fill("#F8FAFC");
                        doc.moveTo(margin, cursorY + height).lineTo(margin + contentWidth, cursorY + height).strokeColor("#E2E8F0").lineWidth(0.5).stroke();
                        const labelText = row.label.toUpperCase();
                        doc.font("Helvetica-Bold").fontSize(8.5);
                        const labelH = doc.heightOfString(labelText, { width: ROW_TEXT_WIDTH });
                        const bandH = labelH + BAND_PAD * 2;
                        doc.roundedRect(margin, cursorY + BAND_TOP, contentWidth, bandH, 3).fill("#EEF2FF");
                        doc.rect(margin, cursorY + BAND_TOP, 2.5, bandH).fill("#1E3A8A");
                        doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#1E3A8A").text(labelText, margin + 12, cursorY + BAND_TOP + BAND_PAD, { width: ROW_TEXT_WIDTH });
                        if (row.value && row.value.trim()) {
                            doc.font("Helvetica").fontSize(8.5).fillColor("#0F172A").text(row.value, margin + 12, cursorY + BAND_TOP + bandH + ROW_LABEL_GAP, { width: ROW_TEXT_WIDTH });
                        }
                        cursorY += height;
                    });
                    cursorY += 12;
                };

                // Hospital Logo (Real Logo). A square logo fits a 56 pt box; a wide wordmark gets up to
                // 150 x 40 pt so its lettering stays readable, and the hospital's details move right of it.
                let logoSlot = 56;
                if (logoBuffer) {
                    try {
                        const image = (doc as any).openImage(logoBuffer);
                        const ratio = image.width / image.height;
                        const box: [number, number] = ratio > 1.6 ? [150, 40] : [56, 56];
                        logoSlot = Math.max(56, Math.min(box[0], box[1] * ratio));
                        doc.image(image, margin, cursorY + 2, { fit: box });
                    } catch (imgErr) {
                        console.warn("[PrescriptionPdfService] Failed to draw logo image:", imgErr);
                    }
                }

                const headerTextX = margin + logoSlot + 10;
                const badgeWidth = 120;
                const showTopBadge = data.kind === "medicalRecord";
                const headerTextWidth = contentWidth - logoSlot - 10 - (showTopBadge ? badgeWidth + 8 : 0);

                // Hospital Name (Real Only, blank if not available: nothing missing is printed as "NA")
                const hospName = (data.hospital.name && data.hospital.name.trim()) ? data.hospital.name.trim() : "";
                doc.fontSize(15)
                   .fillColor("#1E3A8A")
                   .font("Helvetica-Bold")
                   .text(hospName, headerTextX, cursorY + 2, { width: headerTextWidth });

                // Address (Real Only)
                const addressParts = [
                    data.hospital.address,
                    data.hospital.city,
                    data.hospital.state ? `${data.hospital.state} - ${data.hospital.pincode || ""}` : data.hospital.pincode
                ].filter(Boolean).map(s => String(s).trim()).filter(s => s.length > 0);

                const fullAddress = addressParts.length > 0 ? addressParts.join(", ") : "";

                doc.fontSize(8)
                   .fillColor("#475569")
                   .font("Helvetica")
                   .text(fullAddress, headerTextX, doc.y + 4, { width: headerTextWidth });

                // Contacts (Real Only: a missing one is left out, never printed as "NA")
                const phoneText = (data.hospital.helpline && data.hospital.helpline.trim()) ? `Ph: ${data.hospital.helpline.trim()}` : "";
                const emailText = (data.hospital.email && data.hospital.email.trim()) ? `Email: ${data.hospital.email.trim()}` : "";
                const webText = (data.hospital.website && data.hospital.website.trim()) ? `Web: ${data.hospital.website.trim()}` : "";
                const contactLine = [phoneText, emailText, webText].filter(Boolean).join("  |  ");

                doc.fontSize(7.5)
                   .fillColor("#64748B")
                   .font("Helvetica")
                   .text(contactLine, headerTextX, doc.y + 3, { width: headerTextWidth });
                const headerBottom = doc.y;

                // Top Right Badge: shown only for Medical Records (DIGITAL PRESCRIPTION badge removed)
                if (showTopBadge) {
                    const badgeX = pageWidth - margin - badgeWidth;
                    const badgeY = cursorY + 8;

                    doc.roundedRect(badgeX, badgeY, badgeWidth, 22, 4)
                       .fillAndStroke("#EFF6FF", "#BFDBFE");
                    doc.fontSize(8)
                       .fillColor("#1E40AF")
                       .font("Helvetica-Bold")
                       .text("MEDICAL RECORD", badgeX, badgeY + 7, { width: badgeWidth, align: "center" });
                }

                // Divider line below the logo, or below the hospital's details when they run longer
                cursorY = Math.max(86, Math.ceil(headerBottom) + 8);
                doc.rect(margin, cursorY, contentWidth, 1.5).fill("#0284C7");
                doc.rect(margin, cursorY + 1.5, contentWidth, 0.5).fill("#E2E8F0");

                // ── Reference Bar (Prescription ID, Issued Date, Appointment ID) ──
                cursorY += 8;
                doc.roundedRect(margin, cursorY, contentWidth, 22, 4).fillAndStroke("#F0F9FF", "#E0F2FE");

                const formattedDate = data.prescription.date
                    ? new Date(data.prescription.date).toLocaleString("en-IN", {
                        timeZone: "Asia/Kolkata",
                        day: "2-digit",
                        month: "short",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                        hour12: true
                    })
                    : "NA";

                // Real Prescription ID (Numeric ID)
                const displayPrescriptionNumber = (data.prescription.prescriptionNumber !== undefined && data.prescription.prescriptionNumber !== null && String(data.prescription.prescriptionNumber).trim() !== "")
                    ? String(data.prescription.prescriptionNumber).trim()
                    : "";

                // Never a slice of the internal id: patients can't use it, and it reads as noise
                doc.fontSize(8.5)
                   .font("Helvetica-Bold")
                   .fillColor("#1E3A8A")
                   .text(
                       data.kind === "medicalRecord"
                           ? "Medical record"
                           : displayPrescriptionNumber ? `Prescription No: ${displayPrescriptionNumber}` : "Prescription",
                       margin + 10, cursorY + 6);

                doc.fontSize(8)
                   .font("Helvetica")
                   .fillColor("#334155")
                   .text(formattedDate === "NA" ? "Issued:" : `Issued: ${formattedDate} IST`, margin + 195, cursorY + 6);

                const rawApptId = data.prescription.appointmentId && data.prescription.appointmentId.trim() !== "0" && data.prescription.appointmentId.trim() !== ""
                    ? data.prescription.appointmentId.trim()
                    : "";

                if (rawApptId) {
                    doc.fontSize(8)
                       .font("Helvetica-Bold")
                       .fillColor("#0284C7")
                       .text(`Appt ID: #${rawApptId}`, margin + 370, cursorY + 6, {
                           width: contentWidth - 380,
                           align: "right"
                       });
                }

                cursorY += 28;

                // ── Reviewed and Revised: when the prescription was edited after it was issued ──
                // ("Issued" above stays the original date; this is the latest revision's.)
                const revision = data.kind !== "medicalRecord" ? data.prescription.revision : null;
                const revisedText = revision?.revisedAt
                    ? new Date(revision.revisedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true })
                    : "";
                if (revision && revisedText) {
                    const by = filled(revision.revisedBy);
                    const detail = [`Revision ${revision.number}`, `Revised: ${revisedText} IST`, by ? `by ${by}` : ""].filter(Boolean).join("   |   ");
                    doc.font("Helvetica-Bold").fontSize(8);
                    const labelWidth = doc.widthOfString("REVIEWED AND REVISED");
                    doc.font("Helvetica").fontSize(8);
                    const bannerHeight = Math.max(20, Math.ceil(doc.heightOfString(detail, { width: contentWidth - labelWidth - 40 })) + 12);
                    doc.roundedRect(margin, cursorY - 2, contentWidth, bannerHeight, 4).fillAndStroke("#FFFBEB", "#FCD34D");
                    doc.font("Helvetica-Bold").fontSize(8).fillColor("#92400E").text("REVIEWED AND REVISED", margin + 10, cursorY + 4);
                    doc.font("Helvetica").fontSize(8).fillColor("#78350F")
                       .text(detail, margin + 10 + labelWidth + 14, cursorY + 4, { width: contentWidth - labelWidth - 40 });
                    cursorY += bannerHeight + 4;
                }

                // ── Two-Column Patient & Doctor Identity Card ──
                // Both columns are measured first so the card is tall enough to show everything in full.
                const halfWidth = contentWidth / 2;
                const docColWidth = halfWidth - 24;
                // A detail that isn't recorded is left blank (the doctor can write it in), never printed as "NA".
                const docQual = (data.doctor.qualification && data.doctor.qualification.trim()) ? data.doctor.qualification.trim() : "";
                const docSpec = (data.doctor.specialty && data.doctor.specialty.trim())
                    ? data.doctor.specialty.trim()
                    : ((data.doctor.department && data.doctor.department.trim()) ? data.doctor.department.trim() : "");
                const docReg = (data.doctor.registrationNumber && data.doctor.registrationNumber.trim())
                    ? data.doctor.registrationNumber.trim()
                    : "";
                const patientDisplayName = (data.patient.name && data.patient.name.trim()) ? data.patient.name.trim() : "";
                const ageText = (data.patient.age !== undefined && data.patient.age !== null && String(data.patient.age).trim() !== "")
                    ? `Age: ${data.patient.age} Yrs`
                    : "Age: NA";
                const genderText = (data.patient.gender && data.patient.gender.trim())
                    ? `Gender: ${data.patient.gender.trim()}`
                    : "Gender: NA";
                const bloodText = (data.patient.bloodGroup && data.patient.bloodGroup.trim())
                    ? `Blood: ${data.patient.bloodGroup.trim()}`
                    : "Blood: NA";
                const rawPatId = (data.patient.patientId && data.patient.patientId.trim()) ? data.patient.patientId.trim() : "";
                const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawPatId);
                const realPatientId = (!rawPatId || isUuid || rawPatId.toUpperCase() === "NA") ? "NA" : rawPatId;
                const realPhone = (data.patient.phoneNumber && data.patient.phoneNumber.trim())
                    ? data.patient.phoneNumber.trim()
                    : "NA";
                const docRawName = (data.doctor.name && data.doctor.name.trim()) ? data.doctor.name.trim() : "";
                const docPrefix = (docRawName && !docRawName.toLowerCase().startsWith("dr")) ? "Dr. " : "";

                const patientLines: Line[] = [
                    { text: "PATIENT INFORMATION", font: "Helvetica-Bold", size: 7.5, color: "#0284C7" },
                    { text: patientDisplayName, font: "Helvetica-Bold", size: 10, color: "#0F172A", gap: 4 },
                    { text: [ageText, genderText, bloodText].filter(t => !t.endsWith(": NA")).join("  |  ") || "Age, gender and blood group not recorded", font: "Helvetica", size: 8, color: "#334155", gap: 3 },
                    // Only what the patient can use: the hospital's patient ID (UHID) and phone, no "NA" placeholders
                    ...(() => {
                        const parts = [realPatientId !== "NA" ? `Patient ID: ${realPatientId}` : "", realPhone !== "NA" ? `Ph: ${realPhone}` : ""].filter(Boolean);
                        return parts.length ? [{ text: parts.join("  |  "), font: "Helvetica", size: 8, color: "#64748B", gap: 2 } as Line] : [];
                    })(),
                ];
                // Qualification, department and registration each on their own line, wrapping when long.
                const doctorLines: Line[] = [
                    { text: "CONSULTING DOCTOR", font: "Helvetica-Bold", size: 7.5, color: "#0284C7" },
                    { text: `${docPrefix}${docRawName}`, font: "Helvetica-Bold", size: 10, color: "#0F172A", gap: 4 },
                    { text: `Qual: ${docQual}`, font: "Helvetica", size: 8, color: "#334155", gap: 3 },
                    { text: `Dept: ${docSpec}`, font: "Helvetica", size: 8, color: "#334155", gap: 2 },
                    { text: `Reg No: ${docReg}`, font: "Helvetica-Bold", size: 8, color: "#1E40AF", gap: 3 },
                    // How the patient was seen: only "In-Clinic" or "Online Consultation"
                    ...(data.kind !== "medicalRecord" && filled(data.prescription.consultationMode)
                        ? [{ text: `Consultation Type: ${filled(data.prescription.consultationMode)}`, font: "Helvetica-Bold", size: 8, color: "#0284C7", gap: 3 } as Line]
                        : []),
                ];
                const cardHeight = Math.max(84, Math.ceil(8 + Math.max(stackHeight(patientLines, docColWidth), stackHeight(doctorLines, docColWidth)) + 10));
                doc.roundedRect(margin, cursorY, contentWidth, cardHeight, 6).fillAndStroke("#F8FAFC", "#E2E8F0");

                // Vertical Separator
                doc.moveTo(margin + halfWidth, cursorY + 6)
                   .lineTo(margin + halfWidth, cursorY + cardHeight - 6)
                   .strokeColor("#E2E8F0")
                   .lineWidth(1)
                   .stroke();

                drawStack(patientLines, margin + 12, cursorY + 8, docColWidth);
                drawStack(doctorLines, margin + halfWidth + 14, cursorY + 8, docColWidth);

                cursorY += cardHeight + 10;

                // ── The visit's medical record: allergies first, then examination and vitals, then history ──
                // (The record's own diagnosis and plan are not printed; the prescription's diagnosis is.)
                const record = data.clinicalRecord;
                if (record) {
                    const allergies = filled(record.allergies);
                    if (allergies) {
                        const width = contentWidth - 24;
                        doc.font("Helvetica-Bold").fontSize(9);
                        const height = Math.ceil(doc.heightOfString(allergies, { width }) + 30);
                        ensureRoom(height);
                        doc.roundedRect(margin, cursorY, contentWidth, height, 5).fillAndStroke("#FEF2F2", "#FECACA");
                        doc.rect(margin, cursorY, 3, height).fill("#B91C1C");
                        doc.font("Helvetica-Bold").fontSize(8).fillColor("#991B1B").text("ALLERGIES", margin + 12, cursorY + 8, { width });
                        doc.font("Helvetica-Bold").fontSize(9).fillColor("#7F1D1D").text(allergies, margin + 12, cursorY + 20, { width });
                        cursorY += height + 12;
                    }

                    const v = record.vitals || {};
                    const vitals = [
                        { label: "TEMP", value: vitalText(v.temperature, "temp") },
                        { label: "PULSE", value: vitalText(v.pulse, "/min") },
                        { label: "BP", value: vitalText(v.bloodPressure, "mmHg") },
                        { label: "RR", value: vitalText(v.respiratoryRate, "/min") },
                        { label: "SPO2", value: vitalText(v.spo2, "%") },
                        { label: "WEIGHT", value: vitalText(v.weight, "kg") },
                        { label: "HEIGHT", value: vitalText(v.height, "cm") },
                    ].filter(t => t.value);
                    let strip: { height: number; draw: () => void } | undefined;
                    if (vitals.length) {
                        const gap = 6;
                        const tileWidth = (contentWidth - 20 - gap * (vitals.length - 1)) / vitals.length;
                        doc.font("Helvetica-Bold").fontSize(9.5);
                        const valueHeight = Math.max(...vitals.map(t => doc.heightOfString(keepUnits(t.value), { width: tileWidth - 12 })));
                        const tileHeight = Math.ceil(7 + 9 + 2 + valueHeight + 6);
                        strip = {
                            height: tileHeight + 14,
                            draw: () => {
                                const top = cursorY + 7;
                                vitals.forEach((t, i) => {
                                    const x = margin + 10 + i * (tileWidth + gap);
                                    doc.roundedRect(x, top, tileWidth, tileHeight, 4).fillAndStroke("#F8FAFC", "#E2E8F0");
                                    doc.font("Helvetica-Bold").fontSize(7).fillColor("#64748B").text(t.label, x + 6, top + 6, { width: tileWidth - 12 });
                                    doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#0F172A").text(keepUnits(t.value), x + 6, top + 17, { width: tileWidth - 12 });
                                });
                                cursorY = top + tileHeight + 7;
                            },
                        };
                    }
                    const systemic = [
                        ["CVS", record.cvs], ["RS", record.rs], ["P/A", record.abdomen], ["CNS", record.cns],
                    ].filter(([, value]) => filled(value as string)).map(([name, value]) => `${name}: ${filled(value as string)}`);
                    const examination: Row[] = [
                        { label: "General Examination", value: filled(record.generalExamination) },
                        { label: "Systemic Examination", value: systemic.join("\n") },
                    ].filter(r => r.value);
                    drawPanel("CLINICAL EXAMINATION & VITALS", "", examination, strip);

                    const complaint = filled(record.chiefComplaint);
                    const symptoms = filled(record.symptoms);
                    const history: Row[] = [
                        { label: "Chief Complaints (C/O)", value: complaint },
                        { label: "Symptoms", value: symptoms && symptoms.toLowerCase() !== complaint.toLowerCase() ? symptoms : "" },
                        { label: "History of Present Illness (H/O)", value: filled(record.historyOfPresentIllness) },
                        { label: "Family History", value: filled(record.familyHistory) },
                        { label: "Past / Comorbid History", value: filled(record.pastHistory) },
                        { label: "Current Medications", value: filled(record.currentMedications) },
                    ].filter(r => r.value);
                    drawPanel("CLINICAL HISTORY & PRESENTATION", "", history);

                    // A record printed on its own also shows its plan (on a prescription the medicines are the plan)
                    if (data.kind === "medicalRecord") {
                        const followUp = record.followUpDate ? new Date(record.followUpDate) : null;
                        const plan: Row[] = [
                            { label: "Treatment / Plan", value: filled(record.treatment) },
                            {
                                label: "Follow-up",
                                value: followUp && !isNaN(followUp.getTime())
                                    ? followUp.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })
                                    : "",
                            },
                        ].filter(r => r.value);
                        drawPanel("TREATMENT & FOLLOW-UP", "", plan);
                    }
                }

                // ── Diagnoses Section (if present) ──
                if (data.prescription.diagnoses && data.prescription.diagnoses.length > 0) {
                    // Split, trim and de-duplicate so stray separators (",viral pyrexia") don't show.
                    const validDiag: string[] = [];
                    for (const d of data.prescription.diagnoses) {
                        for (const part of String(d ?? "").split(/[,;]/)) {
                            const clean = part.trim();
                            if (clean && !validDiag.some(v => v.toLowerCase() === clean.toLowerCase())) validDiag.push(clean);
                        }
                    }
                    if (validDiag.length > 0) {
                        doc.fontSize(8).font("Helvetica");
                        ensureRoom(doc.heightOfString(`DIAGNOSIS / CLINICAL IMPRESSION: ${validDiag.join(", ")}`, { width: contentWidth }) + 10);
                        doc.fontSize(8)
                           .font("Helvetica-Bold")
                           .fillColor("#475569")
                           .text("DIAGNOSIS / CLINICAL IMPRESSION: ", margin, cursorY, { continued: true, width: contentWidth })
                           .font("Helvetica")
                           .fillColor("#0F172A")
                           .text(validDiag.join(", "));

                        cursorY = doc.y + 10;
                    } else {
                        cursorY += 2;
                    }
                } else {
                    cursorY += 2;
                }

                // A medical record has no medicines or investigations section
                if (data.kind !== "medicalRecord") {
                // ── Rx Classical Prescription Section Header ──
                ensureRoom(26 + 20 + 30);
                doc.roundedRect(margin, cursorY, 26, 20, 4).fill("#1E3A8A");
                doc.fontSize(11)
                   .font("Helvetica-Bold")
                   .fillColor("#FFFFFF")
                   .text("Rx", margin, cursorY + 4, { width: 26, align: "center" });

                doc.fontSize(10.5)
                   .font("Helvetica-Bold")
                   .fillColor("#1E3A8A")
                   .text("PRESCRIBED MEDICATIONS & SCHEDULE", margin + 34, cursorY + 5);

                cursorY += 26;

                // ── Medications Table ──
                const colSnoWidth = 24;
                const colMedWidth = 145;
                const colDosageWidth = 75;
                const colFreqWidth = 105;
                const colDurWidth = 65;
                const colNoteWidth = contentWidth - (colSnoWidth + colMedWidth + colDosageWidth + colFreqWidth + colDurWidth); // ~109.28

                const colX = {
                    sno: margin,
                    med: margin + colSnoWidth,
                    dosage: margin + colSnoWidth + colMedWidth,
                    freq: margin + colSnoWidth + colMedWidth + colDosageWidth,
                    dur: margin + colSnoWidth + colMedWidth + colDosageWidth + colFreqWidth,
                    note: margin + colSnoWidth + colMedWidth + colDosageWidth + colFreqWidth + colDurWidth
                };

                // Table Header Row (drawn again at the top of each new page the table runs onto)
                const tableHeaderHeight = 20;
                const drawTableHeader = () => {
                    doc.roundedRect(margin, cursorY, contentWidth, tableHeaderHeight, 4).fill("#1E3A8A");
                    doc.fontSize(7.5)
                       .font("Helvetica-Bold")
                       .fillColor("#FFFFFF");
                    doc.text("#", colX.sno, cursorY + 6, { width: colSnoWidth, align: "center" });
                    doc.text("MEDICINE & FORM", colX.med + 5, cursorY + 6, { width: colMedWidth - 5 });
                    doc.text("DOSAGE / ROUTE", colX.dosage + 4, cursorY + 6, { width: colDosageWidth - 4 });
                    doc.text("FREQUENCY & TIMING", colX.freq + 4, cursorY + 6, { width: colFreqWidth - 4 });
                    doc.text("DURATION", colX.dur + 2, cursorY + 6, { width: colDurWidth - 4, align: "center" });
                    doc.text("NOTE", colX.note + 4, cursorY + 6, { width: colNoteWidth - 6 });
                    cursorY += tableHeaderHeight;
                };
                drawTableHeader();

                // Table Body Rows (Real data, NA if not specified)
                const meds = data.prescription.medications && data.prescription.medications.length > 0
                    ? data.prescription.medications
                    : [];

                if (meds.length === 0) {
                    doc.rect(margin, cursorY, contentWidth, 26).fill("#FFFFFF");
                    doc.fontSize(8)
                       .font("Helvetica")
                       .fillColor("#64748B")
                       .text(
                           data.prescription.labTests?.length ? "No medicines prescribed. See the investigations below." : "No medications recorded.",
                           margin + 10,
                           cursorY + 9
                       );
                    cursorY += 26;
                } else {
                    for (let i = 0; i < meds.length; i++) {
                        const med = meds[i];
                        // Anything not filled in stays blank for the doctor to write, never "NA"
                        const medName = keepUnits((med.name && med.name.trim()) ? med.name.trim() : "");
                        const rawNote = (med.instructions && med.instructions.trim())
                            ? med.instructions.trim()
                            : ((med.note && med.note.trim()) ? med.note.trim() : "");
                        const noteText = rawNote.length > 0 ? keepUnits(rawNote) : "";
                        const routeText = (med.route && med.route.trim()) ? `Route: ${med.route.trim()}` : "Route:";
                        const dosageText = keepUnits((med.dosage && med.dosage.trim()) ? med.dosage.trim() : "");
                        const freqText = keepUnits((med.frequency && med.frequency.trim()) ? med.frequency.trim() : "");
                        const rawDur = (med.duration && String(med.duration).trim()) ? String(med.duration).trim() : "";
                        let durText = "";
                        if (rawDur.length > 0 && rawDur !== "0" && rawDur !== "0 Days" && rawDur.toLowerCase() !== "days") {
                            durText = keepUnits(/^\d+(\.\d+)?$/.test(rawDur) ? `${rawDur} Days` : rawDur);
                        }

                        // Every cell wraps in full, and the row is as tall as its tallest cell.
                        const nameHeight = doc.fontSize(8.5).font("Helvetica-Bold").heightOfString(medName, { width: colMedWidth - 8 });
                        const routeHeight = doc.fontSize(7).font("Helvetica").heightOfString(routeText, { width: colMedWidth - 8 });
                        const dosageHeight = doc.fontSize(8).font("Helvetica").heightOfString(dosageText, { width: colDosageWidth - 6 });
                        const freqHeight = doc.fontSize(8).font("Helvetica-Bold").heightOfString(freqText, { width: colFreqWidth - 6 });
                        const durHeight = doc.fontSize(8).font("Helvetica").heightOfString(durText, { width: colDurWidth - 4 });
                        const noteHeight = doc.fontSize(7.5).font("Helvetica").heightOfString(noteText, { width: colNoteWidth - 8 });
                        const rowHeight = Math.ceil(Math.max(
                            30,
                            7 + nameHeight + routeHeight + 6,
                            9 + dosageHeight + 6,
                            9 + freqHeight + 6,
                            9 + durHeight + 6,
                            6 + noteHeight + 6
                        ));
                        const isEven = i % 2 === 0;

                        if (cursorY + rowHeight > footerY - 14) {
                            doc.addPage();
                            cursorY = 36;
                            drawTableHeader();
                        }

                        // Row background
                        doc.rect(margin, cursorY, contentWidth, rowHeight)
                           .fill(isEven ? "#FFFFFF" : "#F8FAFC");

                        // Bottom border
                        doc.moveTo(margin, cursorY + rowHeight)
                           .lineTo(margin + contentWidth, cursorY + rowHeight)
                           .strokeColor("#E2E8F0")
                           .lineWidth(0.5)
                           .stroke();

                        // S.No.
                        doc.fontSize(8)
                           .font("Helvetica-Bold")
                           .fillColor("#475569")
                           .text(String(i + 1), colX.sno, cursorY + 9, { width: colSnoWidth, align: "center" });

                        // Medicine Name, with the route under it however many lines the name took
                        doc.fontSize(8.5)
                           .font("Helvetica-Bold")
                           .fillColor("#0F172A")
                           .text(medName, colX.med + 5, cursorY + 5, { width: colMedWidth - 8 });
                        doc.fontSize(7)
                           .font("Helvetica")
                           .fillColor("#64748B")
                           .text(routeText, colX.med + 5, cursorY + 7 + Math.ceil(nameHeight), { width: colMedWidth - 8 });

                        // Dosage
                        doc.fontSize(8)
                           .font("Helvetica")
                           .fillColor("#1E293B")
                           .text(dosageText, colX.dosage + 4, cursorY + 9, { width: colDosageWidth - 6 });

                        // Frequency & Timing, in full
                        doc.fontSize(8)
                           .font("Helvetica-Bold")
                           .fillColor("#0284C7")
                           .text(freqText, colX.freq + 4, cursorY + 9, { width: colFreqWidth - 6 });

                        // Duration (blank if not given)
                        doc.fontSize(8)
                           .font("Helvetica")
                           .fillColor("#334155")
                           .text(durText, colX.dur + 2, cursorY + 9, { width: colDurWidth - 4, align: "center" });

                        // Note / Instructions (blank if not given)
                        doc.fontSize(7.5)
                           .font("Helvetica")
                           .fillColor("#334155")
                           .text(noteText, colX.note + 4, cursorY + 6, { width: colNoteWidth - 8 });

                        cursorY += rowHeight;
                    }
                }

                // ── Lab Tests Section (Only when the doctor ordered tests): the test and its instructions ──
                const labTests = data.prescription.labTests || [];
                if (labTests.length > 0) {
                    cursorY += 16;
                    const labSnoWidth = 24;
                    const labTestWidth = 230;
                    const labNoteWidth = contentWidth - labSnoWidth - labTestWidth;
                    const labX = { sno: margin, test: margin + labSnoWidth, note: margin + labSnoWidth + labTestWidth };
                    const labRows = labTests.map(test => {
                        const name = keepUnits(filled(test.name));
                        // The doctor's instructions, then the hospital's preparation notes for the test.
                        const instructions = keepUnits(filled(test.instructions));
                        const preparation = keepUnits(filled(test.preparation));
                        const nameHeight = doc.font("Helvetica-Bold").fontSize(8.5).heightOfString(name, { width: labTestWidth - 10 });
                        const instructionsHeight = instructions ? doc.font("Helvetica").fontSize(8).heightOfString(instructions, { width: labNoteWidth - 12 }) : 0;
                        const preparationHeight = preparation ? doc.font("Helvetica-Oblique").fontSize(7.5).heightOfString(`Prep: ${preparation}`, { width: labNoteWidth - 12 }) + (instructions ? 2 : 0) : 0;
                        const height = Math.ceil(Math.max(24, 7 + nameHeight + 7, 7 + Math.max(instructionsHeight + preparationHeight, 9) + 7));
                        return { name, instructions, preparation, instructionsHeight, height };
                    });

                    const drawLabHeader = () => {
                        doc.roundedRect(margin, cursorY, contentWidth, 20, 4).fill("#1E3A8A");
                        doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#FFFFFF");
                        doc.text("#", labX.sno, cursorY + 6, { width: labSnoWidth, align: "center" });
                        doc.text("TEST", labX.test + 5, cursorY + 6, { width: labTestWidth - 10 });
                        doc.text("INSTRUCTIONS", labX.note + 6, cursorY + 6, { width: labNoteWidth - 12 });
                        cursorY += 20;
                    };

                    // Heading, table header and the first row stay together.
                    ensureRoom(26 + 20 + labRows[0].height);
                    doc.roundedRect(margin, cursorY, 30, 20, 4).fill("#1E3A8A");
                    doc.font("Helvetica-Bold").fontSize(9).fillColor("#FFFFFF").text("Lab", margin, cursorY + 5.5, { width: 30, align: "center" });
                    doc.font("Helvetica-Bold").fontSize(10.5).fillColor("#1E3A8A").text("INVESTIGATIONS ADVISED", margin + 38, cursorY + 5);
                    cursorY += 26;
                    drawLabHeader();

                    labRows.forEach((row, index) => {
                        if (cursorY + row.height > footerY - 14) {
                            doc.addPage();
                            cursorY = 36;
                            drawLabHeader();
                        }
                        doc.rect(margin, cursorY, contentWidth, row.height).fill(index % 2 === 0 ? "#FFFFFF" : "#F8FAFC");
                        doc.moveTo(margin, cursorY + row.height).lineTo(margin + contentWidth, cursorY + row.height).strokeColor("#E2E8F0").lineWidth(0.5).stroke();
                        doc.font("Helvetica-Bold").fontSize(8).fillColor("#475569").text(String(index + 1), labX.sno, cursorY + 7.5, { width: labSnoWidth, align: "center" });
                        doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#0F172A").text(row.name, labX.test + 5, cursorY + 7, { width: labTestWidth - 10 });
                        let noteY = cursorY + 7;
                        if (row.instructions) {
                            doc.font("Helvetica").fontSize(8).fillColor("#334155").text(row.instructions, labX.note + 6, noteY, { width: labNoteWidth - 12 });
                            noteY += row.instructionsHeight + 2;
                        }
                        if (row.preparation) {
                            doc.font("Helvetica-Oblique").fontSize(7.5).fillColor("#64748B").text(`Prep: ${row.preparation}`, labX.note + 6, noteY, { width: labNoteWidth - 12 });
                        }
                        if (!row.instructions && !row.preparation) {
                            doc.font("Helvetica").fontSize(8).fillColor("#94A3B8").text("-", labX.note + 6, noteY, { width: labNoteWidth - 12 });
                        }
                        cursorY += row.height;
                    });
                }

                }

                // ── Additional Notes / Advice Section (Only if present in DB) ──
                cursorY += 14;
                const adviceLines = formatAdviceLines(data.prescription.notes);
                if (adviceLines.length > 0) {
                    // The box grows with the advice and, when it doesn't fit, carries on to the next page.
                    const adviceTextWidth = contentWidth - 24;
                    doc.fontSize(8.5).font("Helvetica");
                    const lineHeights = adviceLines.map(line => doc.heightOfString(line, { width: adviceTextWidth }) + 3);
                    let next = 0;
                    let firstPart = true;
                    while (next < adviceLines.length) {
                        ensureRoom(20 + lineHeights[next] + 6);
                        const top = cursorY;
                        let height = 20;
                        let last = next;
                        while (last < adviceLines.length && (last === next || top + height + lineHeights[last] + 6 <= footerY - 14)) {
                            height += lineHeights[last];
                            last++;
                        }
                        const adviceBoxHeight = Math.ceil(height + 6);

                        doc.roundedRect(margin, top, contentWidth, adviceBoxHeight, 5)
                           .fillAndStroke("#FFFBEB", "#FDE68A");

                        // Amber left accent bar
                        doc.roundedRect(margin, top, 4, adviceBoxHeight, 2).fill("#D97706");

                        doc.fontSize(8)
                           .font("Helvetica-Bold")
                           .fillColor("#92400E")
                           .text(`DOCTOR'S ADVICE & FOLLOW-UP INSTRUCTIONS${firstPart ? "" : " (continued)"}`, margin + 12, top + 7, { width: adviceTextWidth });

                        doc.fontSize(8.5)
                           .font("Helvetica")
                           .fillColor("#78350F");
                        let adviceY = top + 20;
                        for (let k = next; k < last; k++) {
                            doc.text(adviceLines[k], margin + 12, adviceY, { width: adviceTextWidth });
                            adviceY += lineHeights[k];
                        }

                        cursorY = top + adviceBoxHeight + 14;
                        next = last;
                        firstPart = false;
                    }
                } else {
                    cursorY += 8;
                }

                // ── Footer Section: Positioned safely at bottom ──
                // Separator line above footer
                doc.rect(margin, footerY - 10, contentWidth, 0.75).fill("#CBD5E1");

                // Left: Standard clinical advisory notice
                doc.fontSize(7.5)
                   .font("Helvetica-Oblique")
                   .fillColor("#64748B")
                   .text(
                       "Note: Prescribed medicines must be taken strictly as per the advised schedule.\n" +
                       "For any adverse effects or clarification, contact the hospital immediately.",
                       margin,
                       footerY + 14,
                       { width: contentWidth - 190, lineGap: 3 }
                   );

                // Right: Digital Signature Seal, tall enough for the doctor's full name
                const sigBoxWidth = 160;
                const sigBoxX = pageWidth - margin - sigBoxWidth;
                const signTimestamp = formattedDate !== "NA" ? formattedDate : new Date().toLocaleDateString("en-IN");
                const sigLines: Line[] = [
                    { text: "DIGITALLY SIGNED & VERIFIED", font: "Helvetica-Bold", size: 7.5, color: "#166534", align: "center" },
                    { text: `${docPrefix}${docRawName}`, font: "Helvetica-Bold", size: 9, color: "#0F172A", gap: 3, align: "center" },
                    { text: `Reg No: ${docReg}`, font: "Helvetica", size: 7, color: "#166534", gap: 2, align: "center" },
                    { text: `Signed: ${signTimestamp}`, font: "Helvetica-Oblique", size: 6.5, color: "#64748B", gap: 2, align: "center" },
                    ...(revision && revisedText ? [{ text: `Revised: ${revisedText}`, font: "Helvetica-Oblique", size: 6.5, color: "#92400E", gap: 1, align: "center" } as Line] : []),
                ];
                const sigBoxHeight = Math.max(58, Math.ceil(stackHeight(sigLines, sigBoxWidth - 12) + 12));
                // Normally just under the separator; a very long name grows the box upwards, never past the page number.
                const sigBoxY = Math.min(footerY - 4, 788 - sigBoxHeight);

                doc.roundedRect(sigBoxX, sigBoxY, sigBoxWidth, sigBoxHeight, 5)
                   .fillAndStroke("#F0FDF4", "#BBF7D0");
                drawStack(sigLines, sigBoxX + 6, sigBoxY + 6, sigBoxWidth - 12);

                // Bottom Page Tracker
                const { start: firstPage, count: pageCount } = doc.bufferedPageRange();
                for (let i = 0; i < pageCount; i++) {
                    doc.switchToPage(firstPage + i);
                    doc.fontSize(7)
                       .font("Helvetica")
                       .fillColor("#94A3B8")
                       .text(`Page ${i + 1} of ${pageCount}  |  Official Electronic Health Record`, margin, 794, {
                           width: contentWidth,
                           align: "center"
                       });
                }

                doc.end();
            } catch (err) {
                console.error("[PrescriptionPdfService] Fatal PDF generation error:", err);
                reject(err);
            }
        });
    }
}

export const prescriptionPdfService = new PrescriptionPdfService();
