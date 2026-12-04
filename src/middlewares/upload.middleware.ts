import multer from "multer";
import { checkedMulter } from "./input-safety.middleware.js";

/**
 * Configure Multer for memory storage (files are kept in RAM before being uploaded to Azure)
 */
const storage = multer.memoryStorage();

// Text fields sent with a file get the same input check as JSON bodies (see input-safety.middleware.ts)
export const upload = checkedMulter(multer({
    storage: storage,
    limits: {
        fileSize: 10 * 1024 * 1024, // 10MB limit
    },
}));
