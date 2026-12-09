import multer from "multer";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ApiResponse } from "../utils/response.utils.js";
import { checkUploadedFile, extensionProblem, UPLOAD_PROFILES, UploadRejected, type UploadProfile } from "../utils/upload-safety.js";

/**
 * File uploads (kept in memory, then stored in Azure Blob storage).
 *
 * WASA (Entersoft, 8 Dec 2026, finding 6): each upload checks every file's extension, declared type and signature
 * against an allow-list (see utils/upload-safety.ts) and refuses anything else with a 400. HTML, SVG and scripts are
 * never accepted. Use the upload that fits the feature:
 * - `upload`: medical documents, reports, bills, consent templates (PDF, photos, Word)
 * - `imageUpload`: logos, banners and icons (PNG, JPG, WEBP, GIF; 5 MB)
 * - `photoUpload`: photos from a phone (PNG, JPG, WEBP, HEIC)
 * - `csvUpload`: the India Post pincode directory (CSV; 100 MB)
 */

const refuse = (res: Response, err: unknown) => {
    if (res.headersSent) return;
    if (err instanceof UploadRejected) {
        res.status(400).json(ApiResponse.error(err.message));
        return;
    }
    if (err instanceof multer.MulterError) {
        const message = err.code === "LIMIT_FILE_SIZE" ? "The file is too large."
            : err.code === "LIMIT_FILE_COUNT" ? "Too many files in one upload."
            : err.code === "LIMIT_UNEXPECTED_FILE" ? "Unexpected file field."
            : "The upload could not be read.";
        res.status(400).json(ApiResponse.error(message));
        return;
    }
    res.status(400).json(ApiResponse.error("The upload could not be read."));
};

/** Every file multer put on the request, whichever of single/array/fields/any was used. */
const filesOf = (req: Request): Express.Multer.File[] => {
    const out: Express.Multer.File[] = [];
    if (req.file) out.push(req.file);
    if (Array.isArray(req.files)) out.push(...req.files);
    else if (req.files && typeof req.files === "object") {
        for (const list of Object.values(req.files)) out.push(...(list as Express.Multer.File[]));
    }
    return out;
};

const safeUpload = (profile: UploadProfile) => {
    const inner = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: profile.maxBytes, files: 10 },
        // Refuse a wrong extension before the file is read in
        fileFilter: (_req, file, cb) => {
            const problem = extensionProblem(file.originalname, profile);
            if (problem) cb(new UploadRejected(problem));
            else cb(null, true);
        },
    });
    const checked = (handler: RequestHandler): RequestHandler => (req: Request, res: Response, next: NextFunction) => {
        handler(req, res, (err?: unknown) => {
            if (err) return refuse(res, err);
            try {
                for (const file of filesOf(req)) checkUploadedFile(file, profile);
            } catch (e) {
                return refuse(res, e);
            }
            next();
        });
    };
    return {
        single: (field: string) => checked(inner.single(field)),
        array: (field: string, maxCount?: number) => checked(inner.array(field, maxCount)),
        fields: (fields: multer.Field[]) => checked(inner.fields(fields)),
        any: () => checked(inner.any()),
        none: () => checked(inner.none()),
    };
};

export const upload = safeUpload(UPLOAD_PROFILES.document);
export const imageUpload = safeUpload(UPLOAD_PROFILES.image);
export const photoUpload = safeUpload(UPLOAD_PROFILES.photo);
export const csvUpload = safeUpload(UPLOAD_PROFILES.csv);
