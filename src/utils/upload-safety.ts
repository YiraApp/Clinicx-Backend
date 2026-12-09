/**
 * What an uploaded file may be, decided on the server from its contents.
 *
 * WASA (Entersoft, 8 Dec 2026, finding 6): the logo upload took HTML and SVG files, and the returned URL ran their
 * scripts. Every upload now passes three checks against an allow-list: the file name's extension, the type the
 * browser declared, and the file's own signature (its first bytes). HTML, SVG, XML and scripts are never accepted.
 * The stored file then gets a content type from its signature, never from the name the browser sent, and a safe
 * file name.
 */
import path from "node:path";

export type FileKind = "pdf" | "png" | "jpeg" | "gif" | "webp" | "heic" | "doc" | "docx" | "csv";

interface KindInfo {
    /** The extensions a file of this kind may carry (the first is used when a name needs one). */
    extensions: string[];
    /** The content type the file is stored and served with. */
    mime: string;
    /** Types a browser or phone may declare for it, besides the generic ones. */
    declared: string[];
}

const KINDS: Record<FileKind, KindInfo> = {
    pdf: { extensions: [".pdf"], mime: "application/pdf", declared: ["application/pdf", "application/x-pdf"] },
    png: { extensions: [".png"], mime: "image/png", declared: ["image/png"] },
    jpeg: { extensions: [".jpg", ".jpeg", ".jfif"], mime: "image/jpeg", declared: ["image/jpeg", "image/jpg", "image/pjpeg"] },
    gif: { extensions: [".gif"], mime: "image/gif", declared: ["image/gif"] },
    webp: { extensions: [".webp"], mime: "image/webp", declared: ["image/webp"] },
    heic: { extensions: [".heic", ".heif"], mime: "image/heic", declared: ["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"] },
    doc: { extensions: [".doc"], mime: "application/msword", declared: ["application/msword"] },
    docx: {
        extensions: [".docx"],
        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        declared: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/zip", "application/x-zip-compressed"],
    },
    csv: { extensions: [".csv"], mime: "text/csv", declared: ["text/csv", "text/plain", "application/csv", "application/vnd.ms-excel", "text/comma-separated-values"] },
};

/** Types some phones and browsers send for any file; the extension and signature then decide. */
const GENERIC_DECLARED = ["", "application/octet-stream", "binary/octet-stream", "application/unknown"];

export interface UploadProfile {
    name: string;
    kinds: FileKind[];
    maxBytes: number;
}

const MB = 1024 * 1024;

export const UPLOAD_PROFILES = {
    /** Logos, banners, icons and other pictures shown on the site. */
    image: { name: "image", kinds: ["png", "jpeg", "webp", "gif"], maxBytes: 5 * MB },
    /** Photos taken on a phone (profile and meal photos). */
    photo: { name: "photo", kinds: ["png", "jpeg", "webp", "heic"], maxBytes: 10 * MB },
    /** Medical documents, reports, bills, consent templates: PDFs, photos and Word files. */
    document: { name: "document", kinds: ["pdf", "png", "jpeg", "webp", "gif", "heic", "doc", "docx"], maxBytes: 10 * MB },
    /** India Post's national pincode directory. */
    csv: { name: "csv", kinds: ["csv"], maxBytes: 100 * MB },
} satisfies Record<string, UploadProfile>;

export class UploadRejected extends Error {
    constructor(message: string) {
        super(message);
        this.name = "UploadRejected";
    }
}

const startsWith = (buf: Buffer, bytes: number[], offset = 0) =>
    buf.length >= offset + bytes.length && bytes.every((b, i) => buf[offset + i] === b);
const ascii = (buf: Buffer, start: number, end: number) => buf.subarray(start, end).toString("latin1");

const HEIF_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1", "heif"];
/** Markup that a browser could run, looked for in text uploads. */
const MARKUP = /<\s*(script|html|svg|iframe|object|embed|body|!doctype|\?xml)\b|javascript:/i;

/** The kind of file the bytes say it is, or null when it is none of the allowed kinds. */
export const detectKind = (buf: Buffer): FileKind | null => {
    if (!buf || buf.length < 4) return null;
    if (ascii(buf, 0, Math.min(buf.length, 1024)).includes("%PDF-")) return "pdf";
    if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
    if (startsWith(buf, [0xff, 0xd8, 0xff])) return "jpeg";
    if (["GIF87a", "GIF89a"].includes(ascii(buf, 0, 6))) return "gif";
    if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 12) === "WEBP") return "webp";
    if (ascii(buf, 4, 8) === "ftyp" && HEIF_BRANDS.includes(ascii(buf, 8, 12))) return "heic";
    if (startsWith(buf, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "doc";
    if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) && buf.includes("[Content_Types].xml") && buf.includes("word/")) return "docx";
    return null;
};

/** Plain text with no markup: the only shape a CSV may take. */
const isPlainText = (buf: Buffer): boolean => {
    const head = buf.subarray(0, Math.min(buf.length, 64 * 1024));
    if (head.includes(0)) return false;
    return !MARKUP.test(head.toString("utf8"));
};

const extensionOf = (name: string) => path.extname(String(name || "")).toLowerCase();

/** Why a file name cannot be accepted for this profile, or null. Checked before the file is read. */
export const extensionProblem = (originalName: string, profile: UploadProfile): string | null => {
    const ext = extensionOf(originalName);
    const allowed = profile.kinds.flatMap((k) => KINDS[k].extensions);
    if (!ext || !allowed.includes(ext)) {
        return `This file type is not allowed. Upload ${describeKinds(profile)}.`;
    }
    return null;
};

/** "PNG, JPG, WEBP or GIF", for messages. */
export const describeKinds = (profile: UploadProfile): string => {
    const names = profile.kinds.map((k) => (k === "jpeg" ? "JPG" : k.toUpperCase()));
    return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0];
};

/** A file name safe to store and show: no folders, no odd characters, and the extension of what the file is. */
export const safeFileName = (originalName: string, kind: FileKind): string => {
    const info = KINDS[kind];
    const ext = extensionOf(originalName);
    const base = path.basename(String(originalName || "file"), path.extname(String(originalName || "")))
        .normalize("NFKD")
        .replace(/[^A-Za-z0-9._ -]/g, "_")
        .replace(/\.{2,}/g, ".")
        .replace(/^[.\s_-]+/, "")
        .trim()
        .slice(0, 80) || "file";
    return `${base}${info.extensions.includes(ext) ? ext : info.extensions[0]}`;
};

export interface UploadedFileLike {
    originalname: string;
    mimetype: string;
    buffer: Buffer;
    size?: number;
}

/**
 * Checks one uploaded file against the profile and, when it passes, gives it the stored content type and a safe
 * name. Throws UploadRejected with a message for the user when it does not.
 */
export const checkUploadedFile = (file: UploadedFileLike, profile: UploadProfile): FileKind => {
    const extProblem = extensionProblem(file.originalname, profile);
    if (extProblem) throw new UploadRejected(extProblem);
    if (!file.buffer || file.buffer.length === 0) throw new UploadRejected("The file is empty.");
    if (file.buffer.length > profile.maxBytes) {
        throw new UploadRejected(`The file is too large. The limit is ${Math.round(profile.maxBytes / MB)} MB.`);
    }

    const ext = extensionOf(file.originalname);
    const kind: FileKind | null = profile.kinds.includes("csv") && ext === ".csv"
        ? (isPlainText(file.buffer) ? "csv" : null)
        : detectKind(file.buffer);
    if (!kind || !profile.kinds.includes(kind)) {
        throw new UploadRejected(`The file's contents are not ${describeKinds(profile)}. Upload a real ${describeKinds(profile)} file.`);
    }
    const info = KINDS[kind];
    if (!info.extensions.includes(ext)) {
        throw new UploadRejected(`The file name says ${ext} but the file is ${info.extensions[0]}. Rename it or upload the right file.`);
    }
    const declared = String(file.mimetype || "").toLowerCase().split(";")[0].trim();
    if (!GENERIC_DECLARED.includes(declared) && !info.declared.includes(declared)) {
        throw new UploadRejected(`The file type (${declared}) does not match its contents.`);
    }

    file.mimetype = info.mime;
    file.originalname = safeFileName(file.originalname, kind);
    return kind;
};

/** Content types a browser could run as a page or script. Never stored as such. */
const ACTIVE_TYPES = new Set([
    "text/html", "application/xhtml+xml", "image/svg+xml", "text/xml", "application/xml",
    "application/javascript", "text/javascript", "application/x-javascript", "application/ecmascript",
]);

/** A content type safe to serve a stored file with: an active type becomes a download. */
export const safeStoredContentType = (contentType: string | false | null | undefined): string => {
    const type = String(contentType || "").toLowerCase().split(";")[0].trim();
    return !type || ACTIVE_TYPES.has(type) ? "application/octet-stream" : type;
};
