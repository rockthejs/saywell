import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { docxText, splitFiles } from "../public/js/files.js";

test("Word files are read in the browser without a library", async () => {
  const bytes = Buffer.from(readFileSync(new URL("./fixtures/cv.docx.b64", import.meta.url), "utf8"), "base64");
  const text = await docxText(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  assert.equal(text, "John Dang\nAI Solutions Architect & consultant\t2024");
});

test("files split into text docs and PDFs for the server", () => {
  const out = splitFiles([{ name: "cv.docx", kind: "text", text: "hi" }, { name: "ad.pdf", kind: "pdf", data: "QUJD" }]);
  assert.deepEqual(out, { docs: [{ name: "cv.docx", text: "hi" }], pdfs: [{ name: "ad.pdf", data: "QUJD" }], images: [] });
});
