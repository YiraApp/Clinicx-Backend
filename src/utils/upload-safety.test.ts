import { test } from "node:test";
import assert from "node:assert/strict";
import { checkUploadedFile, detectKind, safeFileName, safeStoredContentType, UPLOAD_PROFILES, UploadRejected } from "./upload-safety.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WEBPVP8 ")]);
const HTML = Buffer.from("<!doctype html><html><body><script>alert(document.domain)</script></body></html>");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>');

const file = (originalname: string, mimetype: string, buffer: Buffer) => ({ originalname, mimetype, buffer });

test("signatures are read from the bytes, not the name", () => {
    assert.equal(detectKind(PNG), "png");
    assert.equal(detectKind(JPEG), "jpeg");
    assert.equal(detectKind(PDF), "pdf");
    assert.equal(detectKind(WEBP), "webp");
    assert.equal(detectKind(HTML), null);
    assert.equal(detectKind(SVG), null);
});

test("the logo upload refuses HTML, SVG and PDF, as Entersoft tried (WASA 8 Dec 2026, finding 6)", () => {
    const image = UPLOAD_PROFILES.image;
    assert.throws(() => checkUploadedFile(file("logo.html", "text/html", HTML), image), UploadRejected);
    assert.throws(() => checkUploadedFile(file("logo.svg", "image/svg+xml", SVG), image), UploadRejected);
    assert.throws(() => checkUploadedFile(file("logo.pdf", "application/pdf", PDF), image), UploadRejected);
    // HTML renamed to .png, with a matching declared type: the signature gives it away
    assert.throws(() => checkUploadedFile(file("logo.png", "image/png", HTML), image), /contents are not/);
});

test("a real logo passes and is stored with the type its bytes show and a safe name", () => {
    const f = file("../../My Logo<x>.PNG", "image/png", PNG);
    assert.equal(checkUploadedFile(f, UPLOAD_PROFILES.image), "png");
    assert.equal(f.mimetype, "image/png");
    assert.equal(f.originalname, "My Logo_x_.PNG".replace(".PNG", ".png"));
});

test("a phone's generic declared type is fine when name and bytes agree; a contradicting one is not", () => {
    checkUploadedFile(file("photo.jpg", "application/octet-stream", JPEG), UPLOAD_PROFILES.photo);
    assert.throws(() => checkUploadedFile(file("photo.jpg", "text/html", JPEG), UPLOAD_PROFILES.photo), /does not match/);
    assert.throws(() => checkUploadedFile(file("scan.png", "image/png", JPEG), UPLOAD_PROFILES.document), /file name says/);
});

test("documents take PDFs and photos; CSVs must be plain text", () => {
    assert.equal(checkUploadedFile(file("report.pdf", "application/pdf", PDF), UPLOAD_PROFILES.document), "pdf");
    assert.throws(() => checkUploadedFile(file("report.html", "text/html", HTML), UPLOAD_PROFILES.document), UploadRejected);
    assert.equal(checkUploadedFile(file("pincodes.csv", "text/csv", Buffer.from("officename,pincode\nA,500001\n")), UPLOAD_PROFILES.csv), "csv");
    assert.throws(() => checkUploadedFile(file("pincodes.csv", "text/csv", HTML), UPLOAD_PROFILES.csv), UploadRejected);
    assert.throws(() => checkUploadedFile(file("empty.pdf", "application/pdf", Buffer.alloc(0)), UPLOAD_PROFILES.document), /empty/);
});

test("stored content types never let a browser run the file", () => {
    assert.equal(safeStoredContentType("text/html"), "application/octet-stream");
    assert.equal(safeStoredContentType("image/svg+xml"), "application/octet-stream");
    assert.equal(safeStoredContentType("application/xhtml+xml; charset=utf-8"), "application/octet-stream");
    assert.equal(safeStoredContentType(false), "application/octet-stream");
    assert.equal(safeStoredContentType("image/png"), "image/png");
    assert.equal(safeStoredContentType("application/pdf"), "application/pdf");
});

test("safe names keep no folders and carry the right extension", () => {
    assert.equal(safeFileName("..\\..\\evil.png", "png"), "evil.png");
    assert.equal(safeFileName("report", "pdf"), "report.pdf");
    assert.equal(safeFileName("....", "jpeg"), "file.jpg");
});
