// Read files people add as context, in the browser. Text and Word files become text here;
// PDFs are passed on as base64 for the AI to read. Nothing is uploaded until they press the button.

const MAX_BYTES = 8 * 1024 * 1024;
export const ACCEPT = ".pdf,.docx,.txt,.md,.csv,.html,.htm,.rtf,.png,.jpg,.jpeg,.webp,application/pdf,text/plain,image/png,image/jpeg,image/webp";

export async function readContextFile(file) {
  if (file.size > MAX_BYTES) throw new Error(`${file.name} is over 8 MB.`);
  const name = file.name || "file";
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (ext === "pdf" || file.type === "application/pdf") {
    return { name, kind: "pdf", data: await toBase64(file), size: file.size };
  }
  if (/^image\/(png|jpeg|webp|gif)$/.test(file.type) || ["png", "jpg", "jpeg", "webp"].includes(ext)) {
    return { name, kind: "image", ...(await shrinkImage(file)), size: file.size };
  }
  if (ext === "heic" || file.type === "image/heic") throw new Error(`${name}: take the screenshot as PNG or JPEG.`);
    if (ext === "docx") return { name, kind: "text", text: await docxText(await file.arrayBuffer()), size: file.size };
  if (ext === "doc" || ext === "pages") throw new Error(`${name}: save it as .docx or PDF first.`);
  let text = await file.text();
  if (ext === "html" || ext === "htm") text = new DOMParser().parseFromString(text, "text/html").body.innerText;
  if (ext === "rtf") text = text.replace(/\\par[d]?/g, "\n").replace(/\{\\[^{}]*\}|\\[a-z]+-?\d* ?|[{}]/g, "");
  return { name, kind: "text", text: text.trim(), size: file.size };
}

/** Screenshots can be huge; scale them to a readable size as JPEG to keep uploads and AI costs down. */
async function shrinkImage(file, max = 1600) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext("2d").drawImage(bmp, 0, 0, w, h);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
    return { type: "image/jpeg", data: await toBase64(blob) };
  } catch {
    return { type: file.type || "image/png", data: await toBase64(file) };
  }
}

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(new Error(`Couldn't read ${file.name || "that file"}.`));
    r.readAsDataURL(file);
  });
}

/** Pull the text out of a Word .docx (a zip file) without any library. */
export async function docxText(buf) {
  const xml = await unzipEntry(new Uint8Array(buf), "word/document.xml");
  if (!xml) throw new Error("That Word file looks empty or damaged.");
  return xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function unzipEntry(bytes, wanted) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Find the end-of-central-directory record.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("That file isn't a valid .docx.");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nlen));
    if (name === wanted) {
      const lnlen = dv.getUint16(local + 26, true), lxlen = dv.getUint16(local + 28, true);
      const start = local + 30 + lnlen + lxlen;
      const data = bytes.subarray(start, start + csize);
      if (method === 0) return dec.decode(data);
      if (method !== 8) throw new Error("That Word file uses a format Saywell can't read.");
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return await new Response(stream).text();
    }
    p += 46 + nlen + xlen + clen;
  }
  return null;
}

/** Split read files into what the server expects: text docs and PDFs. */
export function splitFiles(files) {
  return {
    docs: files.filter((f) => f.kind === "text").map((f) => ({ name: f.name, text: f.text })),
    pdfs: files.filter((f) => f.kind === "pdf").map((f) => ({ name: f.name, data: f.data })),
    images: files.filter((f) => f.kind === "image").map((f) => ({ name: f.name, type: f.type, data: f.data }))
  };
}
